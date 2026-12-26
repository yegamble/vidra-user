"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FocusEvent as ReactFocusEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";

import { useOptionalSession } from "@/components/auth/AuthProvider";
import { CaptionLayer } from "@/components/player/CaptionLayer";
import { api, videoCaptionUrl } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatDuration } from "@/lib/format";
import { browserNetworkInformation, shouldConserveData } from "@/lib/hls-bandwidth";
import { fractionAt, fractionOfTime, timeAtFraction } from "@/lib/player-ui";
import { attachPreviewSource } from "@/lib/preview-source";
import { observePreviewView } from "@/lib/preview-views";
import { resumeFraction } from "@/lib/resume-progress";
import { rememberPosition, tabPosition } from "@/lib/tab-position";
import { useStoryboard, type SeekStoryboard } from "@/lib/use-storyboard";
import {
  setVideoCardPreviewCaptions,
  setVideoCardPreviewMuted,
  useVideoCardPreviewCaptions,
  useVideoCardPreviewMuted,
} from "@/lib/video-card-preview-session";

export interface VideoCardPreviewCaptionTrack {
  language: string;
  label: string;
  src: string;
}

export interface VideoCardPreviewProps {
  videoId: string;
  title: string;
  href: string;
  /** Progressive fallback when the video has no playable HLS ladder. null keeps the poster-only card. */
  src: string | null | undefined;
  poster?: string | null;
  /** Eager/high-priority poster for an above-the-fold card. */
  posterPriority?: boolean;
  duration?: number | null;
  hasStoryboard?: boolean;
  /**
   * Ready caption tracks (prefer blob/same-origin URLs). When omitted, the
   * first available track is discovered and blob-loaded lazily on activation.
   * Pass an explicit empty array when the caller already knows there are none.
   */
  captions?: readonly VideoCardPreviewCaptionTrack[];
  /**
   * The integration point for instance + user policy. Pass true only when the
   * operator has enabled previews, the viewer has opted in, and this card has a
   * safe playable source. The component performs no settings fetch of its own.
  */
  previewEnabled: boolean;
  /** Only public videos support watch progress. Clips never consult viewer history. */
  mode?: "inline" | "resume" | "clip";
  /** Small intent delay avoids downloading media during incidental pointer travel. */
  hoverDelayMs?: number;
  className?: string;
  posterClassName?: string;
  /** Non-interactive card badges such as duration, IPFS, or sensitive labels. */
  overlay?: ReactNode;
  /** Poster-less treatment supplied by the card; never renders a play button. */
  fallback?: ReactNode;
}

const DEFAULT_HOVER_DELAY_MS = 650;
const CLIP_SECONDS = 3;

function clipStart(duration: number) {
  // Skip the opening slate, keeping the whole sample in the first half when possible.
  return Number.isFinite(duration) ? Math.max(0, Math.min(duration / 4, duration / 2 - CLIP_SECONDS)) : 0;
}

/**
 * YouTube-style inline playback for a video-card media surface. The thumbnail
 * remains a normal link; after deliberate mouse/pen hover it is replaced by a
 * muted, captioned video with sound/CC toggles and a seekable storyboard bar.
 * Controls are siblings above the link (not interactive descendants of an
 * anchor), and consume pointer/click events so scrubbing never opens the card.
 */
export function VideoCardPreview({
  videoId,
  title,
  href,
  src,
  poster,
  posterPriority = false,
  duration,
  hasStoryboard = false,
  captions,
  previewEnabled,
  mode = "inline",
  hoverDelayMs = DEFAULT_HOVER_DELAY_MS,
  className,
  posterClassName,
  overlay,
  fallback,
}: VideoCardPreviewProps) {
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const timelineRef = useRef<HTMLDivElement | null>(null);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [hoverActive, setHoverActive] = useState(false);
  const [currentTime, setCurrentTime] = useState<number | null>(null);
  const [mediaDuration, setMediaDuration] = useState(0);
  const clip = mode === "clip";
  const viewer = useOptionalSession()?.user;
  const viewerId = mode === "resume" && viewer?.history_enabled !== false ? viewer?.id : undefined;
  const baseline = useRef<number | null>(null);
  const [soundBlocked, setSoundBlocked] = useState(false);
  const muted = useVideoCardPreviewMuted() || clip || soundBlocked;
  const captionsOn = useVideoCardPreviewCaptions() ?? muted;
  const scrubbed = useRef<number | null>(null);
  const touchTap = useRef(false);
  const storyboard = useStoryboard(videoId, hasStoryboard);
  // Hover previews are optional egress. Respect Save-Data and 2G/3G signals;
  // the normal thumbnail link remains unchanged on those connections.
  const allowed =
    previewEnabled &&
    typeof src === "string" &&
    src.length > 0 &&
    !shouldConserveData(browserNetworkInformation());
  const active = allowed && hoverActive;
  const watchHref = active && !clip && currentTime !== null
    ? `${href}${href.includes("?") ? "&" : "?"}t=${currentTime}`
    : href;
  const captionTracks = usePreviewCaptionTracks(videoId, active && !clip, clip ? [] : captions);
  const primaryCaptionSrc = captionTracks[0]?.src;
  const effectiveDuration =
    typeof duration === "number" && Number.isFinite(duration) && duration > 0
      ? duration
      : mediaDuration;

  const clearHoverTimer = useCallback(() => {
    if (hoverTimerRef.current === null) return;
    clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = null;
  }, []);

  const stopPreview = useCallback(() => {
    clearHoverTimer();
    // The element unmounts on leave. Seeking it back to zero would also
    // invalidate the last position of a qualifying preview.
    videoRef.current?.pause();
    setCurrentTime(null);
    setSoundBlocked(false);
    setHoverActive(false);
  }, [clearHoverTimer]);

  const beginHover = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      // Touch has no durable hover and must remain a normal thumbnail link.
      if (event.pointerType && event.pointerType !== "mouse" && event.pointerType !== "pen") {
        return;
      }
      if (!allowed || active || hoverTimerRef.current !== null) return;
      hoverTimerRef.current = setTimeout(() => {
        hoverTimerRef.current = null;
        if (document.visibilityState !== "hidden") setHoverActive(true);
      }, Math.max(0, hoverDelayMs));
    },
    [active, allowed, hoverDelayMs],
  );

  const beginFocus = useCallback(() => {
    if (!allowed || touchTap.current || document.visibilityState === "hidden") return;
    clearHoverTimer();
    setHoverActive(true);
  }, [allowed, clearHoverTimer]);

  const leaveSurface = useCallback(() => {
    clearHoverTimer();
    const focused = typeof document === "undefined" ? null : document.activeElement;
    if (focused && surfaceRef.current?.contains(focused)) return;
    stopPreview();
  }, [clearHoverTimer, stopPreview]);

  const leaveFocus = useCallback(
    (event: ReactFocusEvent<HTMLDivElement>) => {
      const next = event.relatedTarget;
      if (next instanceof Node && event.currentTarget.contains(next)) return;
      stopPreview();
    },
    [stopPreview],
  );

  useEffect(
    () => () => {
      clearHoverTimer();
      videoRef.current?.pause();
    },
    [clearHoverTimer],
  );

  useEffect(() => {
    const media = videoRef.current;
    if (!active || !media) return;
    let pending: number | undefined;
    const tracking = mode === "resume" && !viewerId ? "inline" : mode;
    const stop = observePreviewView(media, videoId, tracking, stopPreview, (pos) => { pending = pos; });
    baseline.current = null;
    let played = false;
    const playing = () => { played = true; };
    media.addEventListener("playing", playing);
    const save = () => {
      if (viewerId && (played || scrubbed.current !== null)) {
        const time = !played && scrubbed.current !== null ? scrubbed.current : media.currentTime;
        rememberPosition(viewerId, videoId, media.ended ? 0 : time, baseline.current, pending);
      }
    };
    window.addEventListener("pagehide", save);
    return () => {
      window.removeEventListener("pagehide", save);
      media.removeEventListener("playing", playing);
      stop();
      save();
    };
  }, [active, mode, videoId, viewerId, stopPreview]);

  useEffect(() => {
    const media = videoRef.current;
    if (!active || !media || !src) return;
    const controller = new AbortController();
    const { signal } = controller;
    // A focused card can outlive pointer leave. Two cards must never accrue
    // watch time (or play audio) together.
    document.dispatchEvent(new Event("video-card-preview-start"));
    document.addEventListener("video-card-preview-start", stopPreview, { signal });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") stopPreview();
    }, { signal });
    scrubbed.current = null;
    // Resolving the stream can reset a seek made during the lookup.
    media.addEventListener("loadedmetadata", () => {
      if (scrubbed.current !== null) media.currentTime = scrubbed.current;
    }, { once: true, signal });
    const play = () => {
      if (signal.aborted) return;
      void media.play()?.catch((error) => {
        if (signal.aborted || error.name !== "NotAllowedError" || media.muted) return;
        // An audible session can outlive the browser's autoplay permission.
        media.muted = true;
        setSoundBlocked(true);
        void media.play()?.catch(() => {});
      });
    };
    attachPreviewSource(media, videoId, src, signal, stopPreview);
    if (mode !== "resume") {
      // MSE attaches asynchronously. Wait for its media rather than playing
      // an empty element. A direct progressive source can start immediately.
      if (media.hasAttribute("src")) play();
      else media.addEventListener("loadedmetadata", play, { signal });
      return () => controller.abort();
    }

    // Overlap metadata and history, but never play the intro before resuming.
    // If history stalls, start normally and ignore any late reply.
    const history = new AbortController();
    const timeout = setTimeout(() => history.abort(), 1000);
    const progress = new Promise<number | null>((resolve) => {
      history.signal.addEventListener("abort", () => resolve(null), { once: true });
      void api.getWatchProgress(videoId, history.signal).then(
        (p) => resolve(p.position_seconds), () => resolve(null),
      );
    });
    const ready = new Promise<void>((resolve) => {
      if (media.readyState >= 1) resolve();
      else media.addEventListener("loadedmetadata", () => resolve(), { once: true, signal });
    });
    void Promise.all([progress, ready]).then(([position]) => {
      clearTimeout(timeout);
      if (signal.aborted) return;
      baseline.current = position;
      const local = tabPosition(viewerId, videoId, position);
      const start = local ?? (resumeFraction(position, media.duration) !== null ? position : null);
      if (scrubbed.current === null && start != null && start > 0 && start < media.duration && Number.isFinite(media.duration)) {
        media.currentTime = start;
        setCurrentTime(start);
      }
      play();
      // If HLS fails mid-play, the progressive fallback gets its own metadata.
      media.addEventListener("loadedmetadata", play, { signal });
    });
    return () => {
      clearTimeout(timeout);
      controller.abort();
      history.abort();
    };
  }, [active, mode, src, stopPreview, videoId, viewerId]);

  useEffect(() => {
    const media = videoRef.current;
    if (!media) return;
    const textTracks = media.textTracks;
    if (!textTracks) return;
    for (let index = 0; index < textTracks.length; index += 1) {
      textTracks[index].mode = captionsOn && index === 0 ? "hidden" : "disabled";
    }
  }, [active, captionsOn, primaryCaptionSrc]);

  const seekTo = useCallback((time: number) => {
    const media = videoRef.current;
    if (!media) return;
    scrubbed.current = time;
    media.currentTime = time;
    setCurrentTime(time);
  }, []);

  // timeupdate can lag several frames. Next's Link reads its href prop in
  // the bubble phase, so refresh both the prop and the native link in capture.
  function capturePlayhead() {
    const media = videoRef.current;
    if (!media || clip) return;
    const time = media.readyState === 0 && scrubbed.current !== null
      ? scrubbed.current
      : media.currentTime;
    // A loading stream can read zero before its saved position arrives.
    if (time === 0 && scrubbed.current === null) return;
    flushSync(() => setCurrentTime(time));
  }

  const stopCardInteraction = (event: React.SyntheticEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div
      ref={surfaceRef}
      data-testid="video-card-preview"
      data-preview-active={active ? "true" : "false"}
      onPointerEnter={beginHover}
      onPointerLeave={leaveSurface}
      onPointerDownCapture={(event) => { touchTap.current = event.pointerType === "touch"; }}
      onPointerCancel={() => { touchTap.current = false; }}
      onClickCapture={() => { touchTap.current = false; }}
      onFocusCapture={beginFocus}
      onBlurCapture={leaveFocus}
      className={cn(
        "group/preview @container/preview relative aspect-video w-full overflow-hidden bg-surface-muted",
        className,
      )}
    >
      {poster ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          data-testid="video-card-preview-poster"
          src={poster}
          alt=""
          loading={posterPriority ? "eager" : "lazy"}
          fetchPriority={posterPriority ? "high" : undefined}
          decoding="async"
          className={cn("absolute inset-0 h-full w-full object-cover", posterClassName)}
        />
      ) : (
        fallback ?? <div className="media-placeholder absolute inset-0" />
      )}

      {active && src ? (
        <video
          ref={videoRef}
          key={videoId}
          data-testid="video-card-preview-media"
          poster={poster ?? undefined}
          muted={muted}
          loop={clip}
          playsInline
          preload="metadata"
          className="pointer-events-none absolute inset-0 h-full w-full bg-black object-contain"
          onLoadedMetadata={(event) => {
            const nextDuration = event.currentTarget.duration;
            if (clip) event.currentTarget.currentTime = clipStart(nextDuration);
            if (Number.isFinite(nextDuration) && nextDuration > 0) setMediaDuration(nextDuration);
          }}
          onTimeUpdate={({ currentTarget: media }) => {
            if (!clip) {
              if (media.currentTime > 0) setCurrentTime(media.currentTime);
              return;
            }
            const start = clipStart(media.duration);
            if (media.currentTime >= start + CLIP_SECONDS) media.currentTime = start;
          }}
          onEnded={stopPreview}
        >
          {captionTracks.map((track, index) => (
            <track
              key={`${track.language}:${track.src}`}
              kind="captions"
              src={track.src}
              srcLang={track.language}
              label={track.label}
              default={captionsOn && index === 0}
            />
          ))}
        </video>
      ) : null}

      {/* No prefetch: a grid would server-render every watch page on the viewer's API budget. */}
      <Link
        href={watchHref}
        onClickCapture={capturePlayhead}
        onAuxClickCapture={capturePlayhead}
        onContextMenuCapture={capturePlayhead}
        prefetch={false}
        aria-label={title}
        className="absolute inset-0 z-10 rounded-[inherit] focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-[var(--focus)]"
      >
        <span className="sr-only">{title}</span>
      </Link>

      {overlay ? <div className="pointer-events-none absolute inset-0 z-20">{overlay}</div> : null}

      {active && !clip ? (
        <div
          data-testid="video-card-preview-controls"
          className="pointer-events-none absolute inset-0 z-30 bg-gradient-to-t from-black/65 via-transparent to-black/15"
        >
          {captionsOn && primaryCaptionSrc ? (
            <CaptionLayer videoRef={videoRef} stageRef={surfaceRef} controlsRef={timelineRef}
              trackCount={captionTracks.length} controlsVisible={false} />
          ) : null}
          <div
            className="pointer-events-auto absolute right-1 top-1 z-20 flex items-center gap-1 @min-[280px]/preview:flex-col"
            onMouseDown={(event) => event.preventDefault()}
          >
            <button
              type="button"
              aria-label={muted ? "Unmute preview" : "Mute preview"}
              className="focus-ring-media flex size-11 items-center justify-center rounded-full bg-black/55 text-white hover:bg-black/80"
              onClick={(event) => {
                stopCardInteraction(event);
                setSoundBlocked(false);
                setVideoCardPreviewMuted(!muted);
              }}
            >
              {muted ? <MutedIcon /> : <AudibleIcon />}
            </button>
            {captionTracks.length > 0 ? (
              <button
                type="button"
                aria-label={captionsOn ? "Hide preview captions" : "Show preview captions"}
                aria-pressed={captionsOn}
                className={cn(
                  "focus-ring-media flex size-11 items-center justify-center rounded-full bg-black/55 text-[13px] font-extrabold text-white hover:bg-black/80",
                  captionsOn && "underline decoration-2 underline-offset-4",
                )}
                onClick={(event) => {
                  stopCardInteraction(event);
                  setVideoCardPreviewCaptions(!captionsOn);
                }}
              >
                CC
              </button>
            ) : null}
          </div>

          <div ref={timelineRef} className="pointer-events-auto absolute inset-x-2 bottom-0 z-20">
            <VideoCardPreviewTimeline
              currentTime={currentTime ?? 0}
              duration={effectiveDuration}
              onSeek={seekTo}
              storyboard={storyboard}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Caption metadata and VTT bytes are intentionally requested only after hover
 * intent activates playback. The first track is cached as a blob URL for this
 * mounted card, then revoked on unmount. This mirrors WatchView's cross-origin
 * safe caption path without turning a video grid into an eager N+1 fetch.
 */
function usePreviewCaptionTracks(
  videoId: string,
  active: boolean,
  provided: readonly VideoCardPreviewCaptionTrack[] | undefined,
): readonly VideoCardPreviewCaptionTrack[] {
  const [loaded, setLoaded] = useState<{
    videoId: string;
    tracks: VideoCardPreviewCaptionTrack[];
  } | null>(null);
  const inFlightRef = useRef<string | null>(null);
  const blobUrlsRef = useRef<string[]>([]);

  useEffect(() => {
    if (provided !== undefined || !active) return;
    if (loaded?.videoId === videoId || inFlightRef.current === videoId) return;

    const controller = new AbortController();
    inFlightRef.current = videoId;
    api
      .getCaptions(videoId, controller.signal)
      .then(async ({ captions: available }) => {
        const first = available[0];
        if (!first) return [];
        const response = await fetch(videoCaptionUrl(videoId, first.language), {
          signal: controller.signal,
        });
        if (!response.ok) return [];
        const vtt = await response.text();
        if (controller.signal.aborted) return [];
        const directUrl = videoCaptionUrl(videoId, first.language);
        const url =
          typeof URL.createObjectURL === "function"
            ? URL.createObjectURL(new Blob([vtt], { type: "text/vtt" }))
            : directUrl;
        if (url !== directUrl) blobUrlsRef.current.push(url);
        return [
          {
            language: first.language,
            label: first.label || first.language,
            src: url,
          },
        ];
      })
      .then((tracks) => {
        if (tracks && !controller.signal.aborted) setLoaded({ videoId, tracks });
      })
      .catch(() => {
        // A missing/failed caption never blocks the media preview.
      })
      .finally(() => {
        if (inFlightRef.current === videoId) inFlightRef.current = null;
      });

    return () => controller.abort();
  }, [active, loaded?.videoId, provided, videoId]);

  useEffect(
    () => () => {
      blobUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
      blobUrlsRef.current = [];
    },
    [],
  );

  if (provided !== undefined) return provided;
  return loaded?.videoId === videoId ? loaded.tracks : [];
}

function VideoCardPreviewTimeline({
  currentTime,
  duration,
  onSeek,
  storyboard,
}: {
  currentTime: number;
  duration: number;
  onSeek: (time: number) => void;
  storyboard: SeekStoryboard | null;
}) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [hoverFraction, setHoverFraction] = useState<number | null>(null);
  const hasDuration = Number.isFinite(duration) && duration > 0;
  const playedFraction = fractionOfTime(currentTime, duration);
  const hoverTime = hoverFraction === null ? 0 : timeAtFraction(hoverFraction, duration);
  const cue = hoverFraction === null ? null : (storyboard?.cueAt(hoverTime) ?? null);

  const fractionFromPointer = (clientX: number): number => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    return fractionAt(clientX, rect.left, rect.width);
  };

  const seekFromPointer = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!hasDuration) return;
    onSeek(timeAtFraction(fractionFromPointer(event.clientX), duration));
  };

  return (
    <div
      ref={trackRef}
      role="slider"
      aria-label="Preview timeline"
      aria-valuemin={0}
      aria-valuemax={hasDuration ? Math.round(duration) : 0}
      aria-valuenow={Math.round(currentTime)}
      aria-valuetext={`${formatDuration(currentTime)} of ${formatDuration(duration)}`}
      tabIndex={0}
      onPointerEnter={() => storyboard?.activate()}
      onPointerMove={(event) => {
        event.stopPropagation();
        storyboard?.activate();
        setHoverFraction(fractionFromPointer(event.clientX));
      }}
      onPointerLeave={() => setHoverFraction(null)}
      onPointerDown={(event) => {
        if (event.button !== 0 && event.pointerType === "mouse") return;
        event.preventDefault();
        event.stopPropagation();
        seekFromPointer(event);
      }}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onFocus={() => storyboard?.activate()}
      onKeyDown={(event) => {
        if (!hasDuration) return;
        let next: number | null = null;
        if (event.key === "ArrowLeft") next = Math.max(0, currentTime - 5);
        else if (event.key === "ArrowRight") next = Math.min(duration, currentTime + 5);
        else if (event.key === "Home") next = 0;
        else if (event.key === "End") next = duration;
        if (next === null) return;
        event.preventDefault();
        event.stopPropagation();
        onSeek(next);
      }}
      className="focus-ring group/timeline relative flex h-9 w-full cursor-pointer touch-none select-none items-end pb-1"
    >
      <div className="relative h-[3px] w-full overflow-hidden rounded-full bg-white/35 shadow-sm transition-[height] group-hover/timeline:h-2 group-focus/timeline:h-2">
        <div
          aria-hidden="true"
          className="absolute inset-y-0 left-0 bg-white"
          style={{ width: `${playedFraction * 100}%` }}
        />
      </div>
      <div
        aria-hidden="true"
        data-testid="video-card-preview-playhead"
        className="pointer-events-none absolute bottom-px h-3.5 w-3.5 -translate-x-1/2 rounded-full bg-white opacity-0 shadow-[0_1px_5px_rgba(0,0,0,0.65)] transition-opacity group-hover/timeline:opacity-100 group-focus/timeline:opacity-100"
        style={{ left: `${playedFraction * 100}%` }}
      />

      {hasDuration && hoverFraction === null ? (
        <span
          aria-hidden="true"
          data-testid="preview-remaining"
          className="pointer-events-none absolute bottom-2 right-0 rounded bg-black/65 px-1.5 py-0.5 text-xs font-semibold leading-none tabular-nums text-white"
        >
          {formatDuration(Math.max(0, Math.ceil(duration - currentTime)))}
        </span>
      ) : null}
      {hoverFraction !== null ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute bottom-8 flex -translate-x-1/2 flex-col items-center gap-1 rounded-lg bg-black/85 p-1 shadow-xl ring-1 ring-white/80"
          style={{
            left: `clamp(82px, ${hoverFraction * 100}%, calc(100% - 82px))`,
          }}
        >
          {cue && storyboard ? (
            <div
              data-testid="video-card-preview-storyboard"
              className="rounded-md"
              style={{
                width: `${cue.w}px`,
                height: `${cue.h}px`,
                backgroundImage: `url("${storyboard.spriteUrl}")`,
                backgroundRepeat: "no-repeat",
                backgroundPosition: `-${cue.x}px -${cue.y}px`,
              }}
            />
          ) : null}
          <span className="px-1 text-xs font-semibold tabular-nums text-white">
            {formatDuration(hoverTime)}
          </span>
        </div>
      ) : null}
    </div>
  );
}

function MutedIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="h-5 w-5"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M11 5 6 9H2v6h4l5 4V5zM22 9l-6 6M16 9l6 6" />
    </svg>
  );
}

function AudibleIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="h-5 w-5"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M11 5 6 9H2v6h4l5 4V5zM15.5 8.5a5 5 0 0 1 0 7M19 5a9 9 0 0 1 0 14" />
    </svg>
  );
}
