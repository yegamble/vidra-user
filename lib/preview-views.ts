import { api } from "@/lib/api";
import { FINISHED_FRACTION } from "@/lib/resume-progress";

const VIEW_SECONDS = 30;
const PROGRESS_INTERVAL = 10;

/**
 * Watch pages count an intentional play immediately. Hover needs stronger
 * evidence: accumulate visible playback for this activation only. The normal
 * view endpoint deduplicates a subsequent watch-page play for the same viewer.
 */
export function observePreviewView(
  media: HTMLVideoElement,
  videoId: string,
  mode: "inline" | "resume" | "clip",
  stopPreview: () => void,
  submitted?: (seconds: number) => void,
) {
  const controller = new AbortController();
  const { signal } = controller;
  let visible = typeof IntersectionObserver === "undefined";
  let playing = false;
  let last = 0;
  let watched = 0;
  let qualified = false;
  let position = 0;
  let savedPosition = -1;
  let savedAt = 0;

  function save() {
    if (mode !== "resume" || !qualified || savedPosition === position) return;
    savedPosition = position;
    submitted?.(position);
    savedAt = watched;
    void api.recordWatchProgress(videoId, position).catch(() => {});
  }

  function baseline() {
    last = media.currentTime;
  }
  function tick() {
    const delta = media.currentTime - last;
    baseline();
    // Seeking events normally reset the baseline. Discard jumps as a second
    // guard, matching the watch player's playback beacon.
    if (!playing || !visible || document.visibilityState === "hidden" || media.seeking ||
        !Number.isFinite(delta) || delta <= 0 || delta > 2) return;
    watched += delta;
    position = Math.floor(last);
    const duration = media.duration;
    const threshold = duration > 0 && duration < VIEW_SECONDS
      ? duration * FINISHED_FRACTION
      : VIEW_SECONDS;
    if (!qualified && watched >= threshold) {
      qualified = true;
      void api.recordVideoView(videoId).catch(() => {});
      save();
    } else if (watched - savedAt >= PROGRESS_INTERVAL) {
      save();
    }
  }

  const observer = visible ? null : new IntersectionObserver((entries) => {
    const entry = entries[entries.length - 1];
    // Keyboard focus can stay behind on a card after scrolling away.
    if (entry.isIntersecting === false) return stopPreview();
    visible = entry.intersectionRatio >= 0.5;
    baseline();
  }, { threshold: [0, 0.5] });
  observer?.observe(media);
  if (mode === "clip") return () => observer?.disconnect();
  document.addEventListener("visibilitychange", baseline, { signal });
  media.addEventListener("playing", () => { playing = true; baseline(); }, { signal });
  for (const event of ["pause", "waiting", "seeking"]) {
    media.addEventListener(event, () => { playing = false; }, { signal });
  }
  media.addEventListener("timeupdate", tick, { signal });
  return () => {
    controller.abort();
    observer?.disconnect();
    save();
  };
}
