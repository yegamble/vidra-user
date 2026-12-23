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

function requestClock() {
  try { return performance.now(); } catch { return NaN; }
}

export async function requestAd(placement: Placement, surface: AdSurface, tag: string, signal: AbortSignal) {
  const report = (stage: string) => reportBreak(placement, surface, stage);
  report("request");
  const started = requestClock();
  try {
    const ad = await loadVast(tag, signal, report);
    if (signal.aborted) { report("cancelled"); return null; }
    if (ad) report("playable");
    return ad;
  } catch {
    report(signal.aborted ? "cancelled" : "tag_error");
    return null;
  } finally {
    if (!signal.aborted) {
      const ms = requestClock() - started;
      if (Number.isFinite(ms) && ms >= 0) {
        report(ms < 250 ? "wait_lt_250ms" : ms < 1000 ? "wait_250_999ms" : ms < 3000 ? "wait_1000_2999ms" : "wait_ge_3s");
      }
    }
  }
}
