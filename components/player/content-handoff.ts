import { reportBreak, type AdSurface } from "@/lib/vast-metrics";

type Handoff = { stop(): void; manual(): void };
const live = new WeakMap<HTMLVideoElement, Handoff>();

export function stopHandoff(el: HTMLVideoElement | null) { if (el) live.get(el)?.stop(); }
export function manualPlay(el: HTMLVideoElement | null) { if (el) live.get(el)?.manual(); }

/** One observation window per content element, including the wait for source attachment. */
export function beginHandoff(el: HTMLVideoElement, placement: "pre" | "mid", surface: AdSurface) {
  stopHandoff(el);
  const report = (stage: string) => reportBreak(placement, surface, stage);
  const controller = new AbortController();
  const { signal } = controller;
  let rendered = false, expired = false;
  let late = false, failed = false, interrupted = false, reloaded = false;
  let retry: "manual" | "auto" | undefined;
  let callback: number | undefined;
  const deadline = window.setTimeout(() => { late = true; report("no_frame_5s"); }, 5000);
  const expiry = window.setTimeout(() => { expired = true; finish("handoff_left"); }, 30_000);
  function finish(reason: "handoff_left" | "handoff_paused" | "frame") {
    if (signal.aborted) return;
    controller.abort();
    live.delete(el);
    window.clearTimeout(deadline);
    window.clearTimeout(expiry);
    if (callback !== undefined) el.cancelVideoFrameCallback?.(callback);
    if (reason === "frame") {
      rendered = true;
      report(late ? "frame_late" : "frame_5s");
      if (retry) report(retry === "auto" ? "recovered_auto" : "recovered_manual");
    } else if (!late) report(reason);
  }

  async function play(automatic = false) {
    // Timing out observation must never consume a still-pending initial play.
    if (signal.aborted && !(expired && !automatic)) return;
    reloaded = false;
    try {
      await el.play();
      if (!automatic && (rendered || !signal.aborted)) report("resume");
    } catch (error) {
      if (signal.aborted) return;
      if (!automatic) {
        failed = true;
        const name = (error as { name?: string } | null)?.name;
        interrupted = name === "AbortError";
        report("resume_error");
        report(interrupted ? "resume_aborted" : name === "NotAllowedError" ? "resume_blocked" : "resume_other");
      }
      el.dispatchEvent(new Event("vidra:resume-rejected"));
      if (el.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) retryIfReady();
    }
  }
  function retryIfReady() {
    // A pause can also reject play() with AbortError. Require a fresh source load.
    if (!interrupted || !reloaded || retry || signal.aborted || !el.paused || el.ended ||
        document.hidden || (!el.currentSrc && !el.getAttribute("src"))) return;
    retry = "auto";
    report("retry_auto");
    void play(true);
  }
  const stop = () => finish("handoff_left");
  live.set(el, { stop, manual() {
    if (!failed || retry === "manual") return;
    retry = "manual";
    report("retry_manual");
  } });
  window.addEventListener("pagehide", stop, { signal });
  el.addEventListener("vidra:pause-request", () => finish("handoff_paused"), { signal });
  el.addEventListener("pause", () => { if (el.paused) finish("handoff_paused"); }, { signal });
  // Capture before the listener that issues the initial play on source attachment.
  el.addEventListener("loadstart", () => { reloaded = true; }, { capture: true, signal });
  el.addEventListener("canplay", retryIfReady, { signal });
  el.addEventListener("playing", () => {
    if (callback !== undefined) return;
    if (typeof el.requestVideoFrameCallback !== "function") { finish("frame"); return; }
    try { callback = el.requestVideoFrameCallback(() => finish("frame")); }
    catch { finish("frame"); }
  }, { signal });
  report("handoff");
  return play;
}
