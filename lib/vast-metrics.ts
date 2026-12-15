import { sendVastMetric } from "./google-analytics";
import { loadVast } from "./vast-client";

type Placement = "pre" | "mid" | "post";
export type AdSurface = "watch" | "embed";

/** No video, URL, creative or viewer identifiers cross this boundary. */
export function reportBreak(placement: Placement, surface: AdSurface, stage: string) {
  try {
    window.dispatchEvent(new CustomEvent("vidra:vast", { detail: { placement, surface, stage } }));
    if (surface === "watch") sendVastMetric(placement, stage);
  } catch { /* Diagnostics must never interrupt playback. */ }
}

/** A host consent manager may cancel before reading cooldown storage or fetching a tag. */
export function allowBreak(placement: Placement, surface: AdSurface) {
  reportBreak(placement, surface, "opportunity");
  const allowed = !document.hidden && window.dispatchEvent(new CustomEvent("vidra:vast-policy", {
    cancelable: true, detail: { placement, surface },
  }));
  if (!allowed) reportBreak(placement, surface, document.hidden ? "hidden" : "policy");
  return allowed;
}

export async function requestAd(placement: Placement, surface: AdSurface, tag: string, signal: AbortSignal) {
  const report = (stage: string) => reportBreak(placement, surface, stage);
  report("request");
  try {
    const ad = await loadVast(tag, signal, report);
    if (signal.aborted) { report("cancelled"); return null; }
    if (ad) report("playable");
    return ad;
  } catch {
    report(signal.aborted ? "cancelled" : "tag_error");
    return null;
  }
}
