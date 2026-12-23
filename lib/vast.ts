export interface VastDocument {
  mediaUrl?: string;
  mediaFallbackUrl?: string;
  wrapperUrl?: string;
  duration: number;
  skipAfter: number | null;
  clickThrough?: string;
  impressions: string[];
  errors: string[];
  tracking: Record<string, string[]>;
  clickTracking: string[];
  /** `progress` beacons: `at` is seconds, or a percentage of the played ad when `percent`. */
  progress?: { url: string; at: number; percent: boolean }[];
}

const children = (node: Element | undefined, name: string): Element[] =>
  Array.from(node?.children ?? []).filter((child) => child.localName === name);
const child = (node: Element | undefined, name: string) => children(node, name)[0];
const text = (node: Element | undefined) => node?.textContent?.trim() ?? "";

function httpUrl(value: string, baseUrl: string): string | undefined {
  if (!value.trim()) return;
  try {
    const url = new URL(value.trim(), baseUrl);
    if ((url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password) return url.href;
  } catch { /* Invalid ad URLs are not player or tracking destinations. */ }
}

function clock(value: string): number | null {
  const match = /^(\d{2,}):([0-5]\d):([0-5]\d(?:\.\d+)?)$/.exec(value);
  if (!match) return null;
  const seconds = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  return Number.isFinite(seconds) ? seconds : null;
}

function skipOffset(value: string, duration: number): number | null {
  if (!value || duration <= 0) return null;
  const numeric = /^-?(?:\d+(?:\.\d+)?|\.\d+)$/;
  const percent = value.endsWith("%") ? value.slice(0, -1) : null;
  const seconds = percent !== null && numeric.test(percent)
    ? Number(percent) / 100 * duration
    : numeric.test(value) ? Number(value) : clock(value);
  return seconds !== null && Number.isFinite(seconds) ? Math.min(duration, Math.max(0, seconds)) : null;
}

function urls(node: Element | undefined, name: string, baseUrl: string): string[] {
  return children(node, name).flatMap((element) => {
    const url = httpUrl(text(element), baseUrl);
    return url ? [url] : [];
  });
}

function metadata(body: Element, linear: Element | undefined, baseUrl: string): VastDocument {
  const duration = clock(text(child(linear, "Duration"))) ?? 0;
  const tracking: Record<string, string[]> = Object.create(null);
  const progress: NonNullable<VastDocument["progress"]> = [];
  for (const element of children(child(linear, "TrackingEvents"), "Tracking")) {
    const event = element.getAttribute("event")?.trim();
    const url = httpUrl(text(element), baseUrl);
    if (!event || !url) continue;
    if (event === "progress") {
      // Kept apart from the named events: it fires at its own offset, which a wrapper without a duration can still declare.
      const offset = element.getAttribute("offset")?.trim() ?? "";
      const percent = /^\d+(?:\.\d+)?%$/.test(offset);
      const at = percent ? Number(offset.slice(0, -1)) : clock(offset);
      if (at !== null && Number.isFinite(at) && (!percent || at <= 100)) progress.push({ url, at, percent });
    }
    else if (!["__proto__", "constructor", "prototype"].includes(event)) (tracking[event] ??= []).push(url);
  }
  const clicks = child(linear, "VideoClicks");
  return {
    duration,
    skipAfter: skipOffset(linear?.getAttribute("skipoffset")?.trim() ?? "", duration),
    impressions: urls(body, "Impression", baseUrl), errors: urls(body, "Error", baseUrl), tracking,
    clickThrough: urls(clicks, "ClickThrough", baseUrl)[0],
    clickTracking: urls(clicks, "ClickTracking", baseUrl),
    ...(progress.length ? { progress } : {}),
  };
}

function linears(body: Element): Element[] {
  return children(child(body, "Creatives"), "Creative")
    .filter((creative) => !creative.getAttribute("apiFramework")?.trim())
    .flatMap((creative) => children(creative, "Linear"));
}

function selectMedia(linear: Element, baseUrl: string) {
  const files = new Map<string, number>();
  const video = globalThis.document?.createElement("video");
  for (const file of children(child(linear, "MediaFiles"), "MediaFile")) {
    const mime = file.getAttribute("type")?.trim() ?? "";
    const type = mime.split(";")[0].trim().toLowerCase();
    if (file.getAttribute("apiFramework")?.trim() || (type !== "video/mp4" && type !== "video/webm")) continue;
    const url = httpUrl(text(file), baseUrl);
    if (!url || files.has(url)) continue;
    let score = 0;
    try {
      // Probe the declared codec, preserving any MIME parameters already supplied.
      const codec = file.getAttribute("codec")?.trim();
      const params = mime.includes(";") ? mime.slice(mime.indexOf(";"))
        : codec && /^[a-z0-9._-]+$/i.test(codec) ? `; codecs="${codec}"` : "";
      const support = video?.canPlayType(type + params);
      score = support === "probably" ? 2 : support === "maybe" ? 1 : 0;
    } catch { /* Some players cannot probe. Keep the server's original order on ties. */ }
    files.set(url, score);
  }
  const [[mediaUrl] = [], [mediaFallbackUrl] = []] = [...files].sort((a, b) => b[1] - a[1]);
  return { mediaUrl, mediaFallbackUrl };
}

export type VastChoice = VastDocument & {
  noFillFallback?: VastDocument;
  allowMultipleAds?: boolean;
  followWrappers?: boolean;
};

export type VastRejection = "xml_empty" | "xml_unsafe" | "xml_malformed" | "xml_not_vast"
  | "invalid_wrapper" | "unsupported_creative" | "invalid_duration" | "no_compatible_media";

/** Only a valid, empty VAST is a no-fill. Never report a rejected candidate if a later one works. */
export function parseVastResponse(xml: string, baseUrl: string, parent?: VastChoice): VastChoice | "no_fill" | VastRejection {
  if (!xml.trim()) return "xml_empty";
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) return "xml_unsafe";
  let document: Document;
  try { document = new DOMParser().parseFromString(xml, "application/xml"); } catch { return "xml_malformed"; }
  if (document.getElementsByTagNameNS("*", "parsererror").length) return "xml_malformed";
  if (document.documentElement?.localName !== "VAST") return "xml_not_vast";
  const ads = children(document.documentElement, "Ad");
  if (!ads.length) return "no_fill";
  let first: VastChoice | undefined;
  let rejection: VastRejection = "unsupported_creative";
  for (const ad of ads) {
    if ((first || parent?.allowMultipleAds === false) && ad.hasAttribute("sequence")) continue;
    const wrapper = child(ad, "Wrapper");
    if (wrapper) {
      if (first || parent?.followWrappers === false) continue;
      const wrapperUrl = httpUrl(text(child(wrapper, "VASTAdTagURI")), baseUrl);
      if (!wrapperUrl) { rejection = "invalid_wrapper"; continue; }
      first = { ...metadata(wrapper, linears(wrapper)[0], baseUrl), wrapperUrl,
        allowMultipleAds: /^(true|1)$/.test(wrapper.getAttribute("allowMultipleAds") ?? ""),
        followWrappers: !/^(false|0)$/.test(wrapper.getAttribute("followAdditionalWrappers") ?? "") };
      // VAST 4.3 §3.19: a pod slot needs explicit permission to substitute a stand-alone ad.
      const fallback = wrapper.getAttribute("fallbackOnNoAd") ?? (ad.hasAttribute("sequence") ? "false" : "true");
      if (parent?.allowMultipleAds === false || !/^(true|1)$/.test(fallback)) return first;
      continue;
    }
    const body = child(ad, "InLine");
    if (!body) continue;
    for (const linear of linears(body)) {
      if (linear.getAttribute("apiFramework")?.trim() || linear.getElementsByTagNameNS("*", "InteractiveCreativeFile").length) continue;
      const result = metadata(body, linear, baseUrl);
      if (result.duration <= 0) { rejection = "invalid_duration"; continue; }
      const media = selectMedia(linear, baseUrl);
      if (!media.mediaUrl) { rejection = "no_compatible_media"; continue; }
      const inline = { ...result, ...media };
      return first ? { ...first, noFillFallback: inline } : inline;
    }
  }
  return first ?? rejection;
}

/** Parse one passive video ad; never execute VPAID, SIMID or other ad scripts. */
export function parseVast(xml: string, baseUrl: string): VastDocument | null {
  const result = parseVastResponse(xml, baseUrl);
  return typeof result === "string" ? null : result;
}
