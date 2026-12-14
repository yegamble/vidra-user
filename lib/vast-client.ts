import { parseVastResponse, type VastChoice, type VastDocument } from "./vast";
export type { VastDocument } from "./vast";
export type VastLoadEvent = "no_fill" | "invalid_vast" | "tag_error" | "tag_timeout" | "wrapper_exhausted" | "wrapper_recovered";
type Resolution = { ad: VastDocument; event?: "wrapper_recovered" } | Exclude<VastLoadEvent, "wrapper_recovered">;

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
  if (Number(response.headers.get("Content-Length")) > MAX_XML_BYTES || !response.body) return null;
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
  if (!url) return "tag_error";
  const seen = new Set<string>();
  const wrappers: VastChoice[] = [];
  for (let depth = 0; url && depth <= MAX_WRAPPERS && !signal.aborted; depth++) {
    if (seen.has(url)) return "wrapper_exhausted";
    seen.add(url);
    // Ad servers never receive application cookies, bearer tokens or referrers.
    const response: Response = await fetch(url, { signal, credentials: "omit", referrerPolicy: "no-referrer" });
    if (!response.ok || signal.aborted) return "tag_error";
    const base = httpUrl(response.url || url);
    if (!base || (base !== url && seen.has(base))) return "wrapper_exhausted";
    seen.add(base);
    const xml = response.status === 204 ? "" : await readXml(response, signal);
    if (xml === null || signal.aborted) return "invalid_vast";
    const parent = wrappers.at(-1);
    const document: VastChoice | "no_fill" | null = response.status === 204 ? "no_fill" : parseVastResponse(xml, base, parent);
    if (document === "no_fill") {
      // Only substitute an inline sibling from the same response. The failed
      // wrapper owns no impression, but its ancestors still wrap the ad.
      if (!parent?.noFillFallback) return "no_fill";
      return { ad: merge(wrappers.slice(0, -1), parent.noFillFallback), event: "wrapper_recovered" };
    }
    if (!document) return "invalid_vast";
    if (document.mediaUrl) return { ad: merge(wrappers, document) };
    wrappers.push(document);
    url = document.wrapperUrl ? httpUrl(document.wrapperUrl, base) : null;
  }
  return "wrapper_exhausted";
}

/** One deadline covers fetches, streamed bodies and every wrapper. Ads fail open. */
export async function loadVast(tagUrl: string, signal: AbortSignal, report?: (event: VastLoadEvent) => void): Promise<VastDocument | null> {
  if (signal.aborted) return null;
  const controller = new AbortController();
  let stop!: () => void;
  const stopped = new Promise<null>(resolve => { stop = () => { controller.abort(); resolve(null); }; });
  const timer = setTimeout(stop, DEADLINE_MS);
  signal.addEventListener("abort", stop, { once: true });
  try {
    const result = await Promise.race([resolveTag(tagUrl, controller.signal).catch(() => "tag_error" as const), stopped]);
    if (signal.aborted) return null;
    const event = result === null ? "tag_timeout" : typeof result === "string" ? result : result.event;
    try { if (event) report?.(event); } catch { /* Diagnostics must not affect playback. */ }
    return result && typeof result !== "string" ? result.ad : null;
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
