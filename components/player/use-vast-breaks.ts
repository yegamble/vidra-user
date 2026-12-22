"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { allowBreak, reportBreak, requestAd, type AdSurface } from "@/lib/vast-metrics";
import type { VastDocument } from "@/lib/vast";
import { canPlayVast } from "@/lib/vast-cooldown";
import { dueBreakSlot } from "@/lib/vast-schedule";

const MID_RETRY_DELAY_MS = 5 * 60_000;

/** Mid/post-rolls retain the content element and its engine at the held position. */
export function useVastBreaks(
  videoRef: RefObject<HTMLVideoElement | null>, id: string,
  midrollUrl: string | null, midrollAt: number, postrollUrl: string | null,
  minimumDuration = 0, cooldown = 0, offsetPercent = 0, stopAt: number | null = null,
  intervalSeconds = 0, surface: AdSurface = "watch",
) {
  const [state, setState] = useState<{ id: string; active: boolean; placement?: "mid" | "post"; ad: VastDocument | null }>({ id, active: false, ad: null });
  const finishRef = useRef<() => void>(() => {});
  const finish = useCallback(() => finishRef.current(), []);
  const config = useRef({ midrollUrl, midrollAt, postrollUrl, minimumDuration, cooldown, offsetPercent, stopAt, intervalSeconds });
  useEffect(() => {
    config.current = { midrollUrl, midrollAt, postrollUrl, minimumDuration, cooldown, offsetPercent, stopAt, intervalSeconds };
  }, [midrollUrl, midrollAt, postrollUrl, minimumDuration, cooldown, offsetPercent, stopAt, intervalSeconds]);
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    const controller = new AbortController();
    let active = false;
    let placement: "mid" | "post" = "mid";
    let heldAt = 0;
    let endSent = false;
    let lastSlot = -1;
    let lastMidMiss: number | null = null;
    let shortReported = false;
    let postPlayed = false;
    let resume = true;
    let looping = false;
    const repeat = () => {
      el.loop = true;
      el.currentTime = 0;
      if (resume) void el.play()?.catch(() => {});
    };
    const finish = () => {
      if (!active || controller.signal.aborted) return;
      active = false;
      setState({ id, active: false, ad: null });
      if (placement === "post") {
        if (looping) repeat();
        else el.dispatchEvent(new Event("ended"));
      }
      else {
        el.currentTime = heldAt;
        // play() on ended content restarts it from 0: a break reached by seeking to the end hands on the end instead.
        if (!el.loop && heldAt >= el.duration) { endSent = true; el.dispatchEvent(new Event("ended")); }
        else if (resume) void el.play()?.then(
          () => { if (!controller.signal.aborted) reportBreak("mid", surface, "resume"); },
          () => { if (!controller.signal.aborted) reportBreak("mid", surface, "resume_error"); },
        );
      }
    };
    finishRef.current = finish;
    const start = (kind: "mid" | "post", url: string) => {
      active = true;
      resume = true;
      placement = kind;
      heldAt = el.currentTime;
      setState({ id, active: true, placement: kind, ad: null });
      el.pause();
      void requestAd(kind, surface, url, controller.signal).then(ad => {
        if (controller.signal.aborted) return;
        if (!ad) {
          // Suppress repeated pauses on this video without marking an ad played.
          if (kind === "mid") lastMidMiss = Date.now();
          finish();
        } else setState({ id, active: true, placement: kind, ad });
      });
    };
    const hold = (event: Event) => {
      if (!active) { if (event.type === "play") endSent = false; return; }
      event.stopImmediatePropagation();
      if (event.type === "play") el.pause();
      if (event.type === "seeking" && el.currentTime !== heldAt) el.currentTime = heldAt;
    };
    const time = (event: Event) => {
      if (active) { hold(event); return; }
      const { midrollUrl, midrollAt, minimumDuration, cooldown, offsetPercent, stopAt, intervalSeconds } = config.current;
      if (!midrollUrl || el.paused || Number.isNaN(el.duration)) return;
      if (el.duration < minimumDuration) {
        if (!shortReported && el.duration > 0) { shortReported = true; reportBreak("mid", surface, "too_short"); }
        return;
      }
      const first = offsetPercent > 0 ? el.duration * offsetPercent / 100 : midrollAt;
      // Clip boundaries stay with the embed's ordinary timeupdate listener: no slot at or past stopAt.
      const slot = dueBreakSlot({ first, interval: intervalSeconds, duration: el.duration, time: el.currentTime, stopAt, lastSlot });
      if (slot === null) return;
      // Consume the slot even when a time limit skips it, including after a seek.
      lastSlot = slot;
      if (!allowBreak("mid", surface)) return;
      if (lastMidMiss !== null) {
        const elapsed = Date.now() - lastMidMiss;
        if (elapsed >= 0 && elapsed < MID_RETRY_DELAY_MS) {
          reportBreak("mid", surface, "retry_delay");
          return;
        }
        lastMidMiss = null;
      }
      if (canPlayVast(cooldown)) start("mid", midrollUrl);
      else reportBreak("mid", surface, "cooldown");
    };
    const end = (event: Event) => {
      if (active) { hold(event); return; }
      // The browser's own ended for an end already handed on above must not end the content twice.
      if (endSent && event.isTrusted) { event.stopImmediatePropagation(); return; }
      const { postrollUrl, cooldown } = config.current;
      if (!postrollUrl || postPlayed) return;
      postPlayed = true;
      const allowed = allowBreak("post", surface);
      if (!allowed || !canPlayVast(cooldown)) {
        if (allowed) reportBreak("post", surface, "cooldown");
        if (looping) { event.stopImmediatePropagation(); repeat(); }
        return;
      }
      event.stopImmediatePropagation();
      start("post", postrollUrl);
    };
    const captureLoop = () => {
      if (!postPlayed && config.current.postrollUrl && el.loop) { looping = true; el.loop = false; }
      if (!config.current.postrollUrl && looping) el.loop = true;
    };
    const onTime = (event: Event) => { captureLoop(); time(event); };
    const handlers = { play: hold, pause: hold, seeking: hold, timeupdate: onTime, ended: end, loadedmetadata: captureLoop };
    const cancelResume = () => { resume = false; };
    el.addEventListener("vidra:pause-request", cancelResume);
    for (const [name, handler] of Object.entries(handlers)) el.addEventListener(name, handler, true);
    return () => {
      controller.abort();
      if (looping) el.loop = true;
      el.removeEventListener("vidra:pause-request", cancelResume);
      for (const [name, handler] of Object.entries(handlers)) el.removeEventListener(name, handler, true);
    };
  }, [videoRef, id, surface]);
  return { placement: state.placement ?? "mid", active: state.id === id && state.active, ad: state.id === id ? state.ad : null, finish };
}
