import { parseVastResponse, type VastChoice, type VastDocument, type VastRejection } from "./vast";
export type { VastDocument } from "./vast";

type TagFailure = "tag_bad_url" | "tag_fetch_failed" | "tag_http_4xx" | "tag_http_5xx"
  | "tag_http_other" | "tag_body_failed" | "tag_internal";
type InvalidResponse = VastRejection | "xml_oversize";
type Resolution =
  | { ad: VastDocument; event?: "wrapper_recovered" }
  | { event: "tag_error"; detail: TagFailure }
  | { event: "invalid_vast"; detail: InvalidResponse }
  | { event: "no_fill" | "tag_timeout" | "wrapper_exhausted" };
export type VastLoadEvent = NonNullable<Resolution["event"]> | TagFailure | InvalidResponse;

const MAX_XML_BYTES = 1024 * 1024;
const MAX_WRAPPERS = 3;
const DEADLINE_MS = 6000;

function httpUrl(value: string, base?: string): string | null {
  if (!value.trim()) return null;
  try {
    const url = new URL(value, base ?? (typeof location === "undefined" ? undefined : location.href));
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
    url.hash = "";
    return url.href;
  } catch { return null; }
}

async function readXml(response: Response, signal: AbortSignal): Promise<string | null> {
  if (Number(response.headers.get("Content-Length")) > MAX_XML_BYTES) return null;
  if (!response.body) return "";
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  const decoder = new TextDecoder();
  let bytes = 0, text = "";
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) return signal.aborted ? null : text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > MAX_XML_BYTES) { cancel(); return null; }
      text += decoder.decode(value, { stream: true });
    }
    return null;
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

function merge(wrappers: VastDocument[], inline: VastDocument): VastDocument {
  const layers = [...wrappers, inline];
  const tracking: Record<string, string[]> = Object.create(null);
  for (const layer of layers) {
    for (const [event, urls] of Object.entries(layer.tracking)) (tracking[event] ??= []).push(...urls);
  }
  const nearest = [...wrappers].reverse();
  const skip = inline.skipAfter ?? nearest.find(layer => layer.skipAfter !== null)?.skipAfter;
  return {
    ...inline,
    impressions: layers.flatMap(layer => layer.impressions),
    errors: layers.flatMap(layer => layer.errors),
    clickTracking: layers.flatMap(layer => layer.clickTracking),
    tracking,
    progress: layers.flatMap(layer => layer.progress ?? []),
    clickThrough: inline.clickThrough ?? nearest.find(layer => layer.clickThrough)?.clickThrough,
    skipAfter: skip == null ? null : Math.min(inline.duration, Math.max(0, skip)),
  };
}

async function resolveTag(tagUrl: string, signal: AbortSignal): Promise<Resolution> {
  let url = httpUrl(tagUrl);
  if (!url) return { event: "tag_error", detail: "tag_bad_url" };
  const seen = new Set<string>();
  const wrappers: VastChoice[] = [];
  for (let depth = 0; url && depth <= MAX_WRAPPERS && !signal.aborted; depth++) {
    if (seen.has(url)) return { event: "wrapper_exhausted" };
    seen.add(url);
    // Ad servers never receive application cookies, bearer tokens or referrers.
    let response: Response;
    try { response = await fetch(url, { signal, credentials: "omit", referrerPolicy: "no-referrer" }); }
    catch { return { event: "tag_error", detail: "tag_fetch_failed" }; }
    if (!response.ok) {
      const group = Math.floor(response.status / 100);
      return { event: "tag_error", detail: group === 4 ? "tag_http_4xx" : group === 5 ? "tag_http_5xx" : "tag_http_other" };
    }
    if (signal.aborted) return { event: "tag_timeout" };
    const base = httpUrl(response.url || url);
    if (!base || (base !== url && seen.has(base))) return { event: "wrapper_exhausted" };
    seen.add(base);
    let xml: string | null;
    try { xml = response.status === 204 ? "" : await readXml(response, signal); }
    catch { return { event: "tag_error", detail: "tag_body_failed" }; }
    if (signal.aborted) return { event: "tag_timeout" };
    if (xml === null) return { event: "invalid_vast", detail: "xml_oversize" };
    const parent = wrappers.at(-1);
    const document: VastChoice | "no_fill" | VastRejection = response.status === 204 ? "no_fill" : parseVastResponse(xml, base, parent);
    if (document === "no_fill") {
      // Only substitute an inline sibling from the same response. The failed
      // wrapper owns no impression, but its ancestors still wrap the ad.
      if (!parent?.noFillFallback) return { event: "no_fill" };
      return { ad: merge(wrappers.slice(0, -1), parent.noFillFallback), event: "wrapper_recovered" };
    }
    if (typeof document === "string") return { event: "invalid_vast", detail: document };
    if (document.mediaUrl) return { ad: merge(wrappers, document) };
    wrappers.push(document);
    url = document.wrapperUrl ? httpUrl(document.wrapperUrl, base) : null;
  }
  return { event: "wrapper_exhausted" };
}

/** One deadline covers fetches, streamed bodies and every wrapper. Ads fail open. */
export async function loadVast(tagUrl: string, signal: AbortSignal, report?: (event: VastLoadEvent) => void): Promise<VastDocument | null> {
  if (signal.aborted) return null;
  const controller = new AbortController();
  let stop!: () => void;
  const stopped = new Promise<Resolution>(resolve => { stop = () => { resolve({ event: "tag_timeout" }); controller.abort(); }; });
  const timer = setTimeout(stop, DEADLINE_MS);
  signal.addEventListener("abort", stop, { once: true });
  try {
    const pending = resolveTag(tagUrl, controller.signal).catch((): Resolution => ({ event: "tag_error", detail: "tag_internal" }));
    const result = await Promise.race([pending, stopped]);
    if (signal.aborted) return null;
    try {
      if (result.event) report?.(result.event);
      if ("detail" in result) report?.(result.detail);
    } catch { /* Diagnostics must not affect playback. */ }
    return "ad" in result ? result.ad : null;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
    controller.abort();
  }
}

/** Passive, best-effort beacons; blocked tracking must never interrupt playback. */
export function trackVast(urls: string[], errorCode: string | number = 900, onFailure?: () => void): void {
  const failed = () => { try { onFailure?.(); } catch { /* Best effort only. */ } };
  const macros: Record<string, string> = {
    ERRORCODE: String(errorCode), TIMESTAMP: new Date().toISOString(),
    CACHEBUSTING: String(Math.floor(10_000_000 + Math.random() * 90_000_000)),
  };
  macros.CACHEBUSTER = macros.RANDOM = macros.CACHEBUSTING;
  for (const raw of urls) {
    try {
      const expanded = raw.replace(/(?:\[|%5B)(ERRORCODE|TIMESTAMP|CACHEBUSTING|CACHEBUSTER|RANDOM)(?:\]|%5D)/gi,
        (_, name: string) => encodeURIComponent(macros[name.toUpperCase()]));
      const url = httpUrl(expanded);
      if (url) void fetch(url, {
        credentials: "omit", referrerPolicy: "no-referrer", mode: "no-cors", keepalive: true,
      }).catch(failed);
    } catch { failed(); }
  }
}
