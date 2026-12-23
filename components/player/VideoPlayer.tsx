"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";

import { Spinner } from "@/components/ui";
import { useInstanceAds } from "@/components/InstanceAdsProvider";
import { AutoplaySwitch } from "@/components/player/AutoplaySwitch";
import { ChevronLeftIcon, ChevronRightIcon } from "@/components/icons";
import { usePlayerSeeking } from "@/components/player/use-player-seeking";
import { CaptionLayer } from "@/components/player/CaptionLayer";
import { PlaybackFeedback } from "@/components/player/PlaybackFeedback";
import { EndCard } from "@/components/player/EndCard";
import { PrerollAd } from "@/components/player/PrerollAd";
import { useVastPreroll } from "@/components/player/use-vast-preroll";
import { useStaffDocument } from "@/components/StaffDocumentBoundary";
import { useVastBreaks } from "@/components/player/use-vast-breaks";
import { reportBreak } from "@/lib/vast-metrics";
import { markVastPlayed } from "@/lib/vast-cooldown";
import { useT } from "@/components/I18nProvider";
import {
  CaptionsGlyph,
  FullscreenEnterGlyph,
  FullscreenExitGlyph,
  PauseGlyph,
  PipGlyph,
  PlayGlyph,
  TheaterGlyph,
} from "@/components/player/icons";
import { OverlayButton } from "@/components/player/OverlayButton";
import {
  PlayerTipProvider,
  PlayerTooltipLayer,
  usePlayerTooltip,
} from "@/components/player/PlayerTooltip";
import {
  PlayerOverflowMenu,
  type OverflowChoiceGroup,
  type OverflowToggle,
} from "@/components/player/PlayerOverflowMenu";
import { SeekBar } from "@/components/player/SeekBar";
import { VolumeControl } from "@/components/player/VolumeControl";
import { qualityLabel } from "@/lib/hls";
import { StatsOverlay } from "@/components/player/StatsOverlay";
import { toggleAmbientMode, useAmbientMode } from "@/lib/player-ambient";
import { useSleepTimer } from "@/components/player/use-sleep-timer";
import { api, videoThumbnailUrl, type Video } from "@/lib/api";
import { captionTrackFor, captionTracks } from "@/lib/caption-tracks";
import { cn } from "@/lib/cn";
import { currentFullscreenElement, type WebkitFullscreenDocument } from "@/lib/fullscreen-element";
import { formatDuration } from "@/lib/format";
import { qualityKey } from "@/lib/quality-id";
import { primeInstanceDefaults } from "@/lib/instance-defaults";
import {
  readStartOnOpen,
  readStoredAutoplay,
  serverAutoplay,
  serverStartOnOpen,
  subscribeAutoplay,
  toggleAutoplay,
} from "@/lib/player-autoplay";
import {
  PLAYBACK_RATES,
  rateLabel,
  readStoredRate,
  serverRate,
  stepPlaybackRate,
  storeRate,
  subscribeRate,
} from "@/lib/player-rates";
import {
  readStoredTheater,
  serverTheater,
  subscribeTheater,
  toggleTheater,
} from "@/lib/player-theater";
import {
  arePlayerSettingsHydrated,
  matchQualityLevel,
  usePlayerSettings,
} from "@/lib/player-settings";
import { isAutoQuality } from "@/lib/quality-id";
import { readBuffered, stepVolume } from "@/lib/player-ui";
import {
  CONTROL_SHORTCUT_KEYS,
  SHORTCUT_IGNORE_SELECTOR,
  clampSeekTarget,
  seekTargetForFraction,
  shortcutForKey,
} from "@/lib/player-shortcuts";
import { useChapters } from "@/lib/use-chapters";
import { readStoredVolume, storeVolume } from "@/lib/player-volume";
import { useHlsPlayback, type PlaybackDelivery } from "@/lib/use-playback-engine";
import { useStoryboard } from "@/lib/use-storyboard";

// How long the overlay controls linger after the last pointer activity while
// playing before auto-hiding (they never hide while paused, focused, or a menu
// holds focus inside the bar).
const IDLE_HIDE_MS = 3000;

// Which text-track mode "captions on" means for THIS element right now.
//
// Normally `hidden`: the track is parsed and fires cuechange, but the browser
// does not paint it — CaptionLayer does, inside the stage, where it can be held
// clear of the overlaid control bar. A natively drawn (`showing`) cue is
// positioned at the bottom of the video element with no knowledge of our chrome,
// which is exactly how caption text ended up behind the transport row.
//
// The exceptions are picture-in-picture and the native (iPhone) video
// fullscreen: both are the OS's surface, our overlay cannot follow the video
// into them, so there the browser has to draw the captions and the mode goes
// back to `showing`.
function captionsOnMode(el: HTMLVideoElement): "hidden" | "showing" {
  return inPip(el) || inNativeFullscreen(el) ? "showing" : "hidden";
}

function inPip(el: HTMLVideoElement): boolean {
  return (
    (typeof document !== "undefined" && document.pictureInPictureElement === el) ||
    (el as WebkitVideo).webkitPresentationMode === "picture-in-picture"
  );
}

// Presentation mode first where it exists: it is the one flag both the
// presentation-mode event and the begin/end pair are reported against, so a
// handler deriving the mode from it agrees whichever event lands first.
function inNativeFullscreen(el: HTMLVideoElement): boolean {
  const v = el as WebkitVideo;
  if (v.webkitPresentationMode !== undefined) return v.webkitPresentationMode === "fullscreen";
  return v.webkitDisplayingFullscreen === true;
}

// WebKit-only members lib.dom does not declare. iPhone WebKit has no element
// Fullscreen API at all — only the video's own native fullscreen — and older
// iPad Safari has only the prefixed element API.
type WebkitVideo = HTMLVideoElement & {
  webkitPresentationMode?: string;
  webkitSetPresentationMode?: (mode: string) => void;
  webkitDisplayingFullscreen?: boolean;
  webkitEnterFullscreen?: () => void;
  webkitExitFullscreen?: () => void;
};
type WebkitFullscreenElement = HTMLElement & { webkitRequestFullscreen?: () => void };

export interface CaptionTrack {
  language: string;
  label: string;
  url: string;
}

// VideoPlayer is the bespoke player shell (PLAY-02): a chrome-less <video> in a
// rounded media container with a custom overlay control surface — play/pause
// (+ surface click), a keyboard-operable seek bar with buffered ranges, volume,
// a time readout, captions, the settings cluster (speed + the HLS quality
// selector) and fullscreen (on the CONTAINER, so the custom chrome survives
// fullscreen). It owns the HLS plumbing (useHlsPlayback) but NOT the <video>
// ref — the caller keeps that (WatchView reads currentTime for Share and reports
// watch progress via onPlay/onTimeUpdate/onPause). The "embed" variant is the
// same shell sized to fill an iframe (theater, a watch-only concern, is added in
// a later slice).
export function VideoPlayer({
  video,
  videoRef,
  startAt,
  variant = "watch",
  controls = true,
  tracks = [],
  poster,
  nextVideo = null,
  nextHref,
  hlsMasterOverride = null,
  playbackToken = null,
  overlay = null,
  onPlay,
  onTimeUpdate,
  onPause,
  onDeliveryChange,
  adBreaks: adBreaksOverride,
  autoplay = false,
  initialMuted = false,
  stopAt = null,
  children,
}: {
  video: Video;
  videoRef: RefObject<HTMLVideoElement | null>;
  startAt: number | null;
  variant?: "watch" | "embed";
  /** false hides the control bar (embed `?controls=0`); shortcuts and click-to-play remain. */
  controls?: boolean;
  tracks?: CaptionTrack[];
  /** Explicit poster override; defaults to the video's own thumbnail when it has one. */
  poster?: string;
  /**
   * A video-scoped playback token for a password-protected video (CORE-17),
   * threaded to the HLS pipeline (Bearer header in MSE mode, `?pt=` on native/
   * progressive src), the storyboard, and the poster. null for a normal video.
   * A secret — never logged.
   */
  playbackToken?: string | null;
  /**
   * Play the HLS ladder from this URL instead of the server one — the video's
   * IPFS gateway mirror (DR5). The progressive /original fallback stays the
   * authoritative server source, so a mid-stream IPFS failure degrades to it.
   */
  hlsMasterOverride?: string | null;
  /**
   * A layer painted over the whole media surface (above the controls) — the
   * IPFS fetching/error states WatchView drives. Covers the video while active.
   */
  overlay?: ReactNode;
  /**
   * The video to queue on the end card (PLAY-08) — the first related entry,
   * supplied by WatchView. null (embed, or nothing related) ⇒ the end card shows
   * a plain replay affordance with no countdown.
   */
  nextVideo?: Video | null;
  nextHref?: string;
  onPlay?: () => void;
  onTimeUpdate?: () => void;
  onPause?: () => void;
  onDeliveryChange?: (delivery: PlaybackDelivery) => void;
  adBreaks?: { before?: string | null; mid?: string | null; after?: string | null;
    midAt?: number; midPercent?: number; midInterval?: number; minDuration?: number; cooldown?: number; pending?: boolean;
    skipAfter?: number; controls?: boolean; skipCountdown?: string; skipLabel?: string; remainingMessage?: string } | null;
  /** Explicit embed autoplay, subject to the browser's normal policy. */
  autoplay?: boolean;
  initialMuted?: boolean;
  stopAt?: number | null;
  /** Rendered inside the media container, over the video (e.g. the embed title link). */
  children?: ReactNode;
}) {
  const t = useT();
  const instanceAds = useInstanceAds();
  const staff = useStaffDocument();
  const adBreaks = staff ? null : adBreaksOverride !== undefined ? adBreaksOverride : instanceAds === undefined ? { pending: true }
    // Embeds with ads turned off make no tag request at all.
    : instanceAds && !(variant === "embed" && instanceAds.embed_enabled === false)
      ? { before: instanceAds.vast_tag_url || null, mid: instanceAds.midroll_tag_url || null,
        after: instanceAds.postroll_tag_url || null, midAt: instanceAds.midroll_offset_seconds ?? 300,
        midPercent: instanceAds.midroll_offset_percent ?? 0, midInterval: instanceAds.midroll_interval_seconds ?? 0,
        minDuration: instanceAds.midroll_min_duration_seconds ?? 600, cooldown: instanceAds.cooldown_seconds ?? 300,
        skipAfter: instanceAds.skip_after_seconds ?? 5, controls: instanceAds.controls ?? true,
        skipCountdown: instanceAds.skip_countdown, skipLabel: instanceAds.skip_label,
        remainingMessage: instanceAds.remaining_message } : null;
  const pre = useVastPreroll(videoRef, video.id, adBreaks?.pending ? undefined : adBreaks?.before ?? null, adBreaks?.cooldown ?? 0, variant);
  const breaks = useVastBreaks(videoRef, video.id, adBreaks?.mid ?? null, adBreaks?.midAt ?? 300,
    adBreaks?.after ?? null, adBreaks?.minDuration ?? 0, adBreaks?.cooldown ?? 0, adBreaks?.midPercent ?? 0, stopAt,
    adBreaks?.midInterval ?? 0, variant);
  useEffect(() => {
    const el = videoRef.current;
    if (!el || !pre.blocked || adBreaks?.pending) return;
    el.dataset.adTransportReady = "true";
    el.dispatchEvent(new Event("vidra:player-ready"));
    return () => { delete el.dataset.adTransportReady; };
  }, [videoRef, pre.blocked, adBreaks?.pending]);
  const adActive = pre.active || breaks.active;
  const ad = pre.active ? pre.ad : breaks.ad;
  const adState = useRef({ blocked: pre.blocked, active: adActive, requestPlay: pre.requestPlay });
  const adFinish = useRef({ before: pre.active, pre: pre.finish, later: breaks.finish });
  useLayoutEffect(() => {
    adState.current = { blocked: pre.blocked, active: adActive, requestPlay: pre.requestPlay };
    adFinish.current = { before: pre.active, pre: pre.finish, later: breaks.finish };
  }, [pre.blocked, pre.active, pre.requestPlay, pre.finish, adActive, breaks.finish]);
  const finishAd = useCallback(() => {
    const action = adFinish.current;
    if (action.before) action.pre(); else action.later();
  }, []);
  const playback = useHlsPlayback(videoRef, video, startAt, hlsMasterOverride, playbackToken, variant === "watch", pre.blocked);
  useEffect(() => {
    const el = videoRef.current as (HTMLVideoElement & { webkitPresentationMode?: string;
      webkitSetPresentationMode?: (mode: string) => void }) | null;
    if (!adActive || !el) return;
    if (document.pictureInPictureElement === el) void document.exitPictureInPicture?.()?.catch(() => {});
    else if (el.webkitPresentationMode === "picture-in-picture") {
      try { el.webkitSetPresentationMode?.("inline"); } catch { /* Browser owns presentation availability. */ }
    }
  }, [adActive, videoRef]);
  useEffect(() => {
    if (playback.delivery) onDeliveryChange?.(playback.delivery);
  }, [playback.delivery, onDeliveryChange]);
  const containerRef = useRef<HTMLDivElement | null>(null);
  // The overlay control bar, handed to CaptionLayer so the captions can be held
  // above its MEASURED height — it retiers by container query, so no pixel
  // constant would be right at every stage width.
  const controlsRef = useRef<HTMLDivElement | null>(null);
  const ambientEnabled = useAmbientMode();
  const [statsOpen, setStatsOpen] = useState(false);
  const closeStats = useCallback(() => {
    setStatsOpen(false);
    containerRef.current?.querySelector<HTMLElement>('button[aria-label^="Settings"]')?.focus({ preventScroll: true });
  }, []);
  const sleepTimer = useSleepTimer(videoRef, video.id);

  // Seek-preview storyboard (CORE-16): null when the detail has none, so the
  // seek bar's scrub bubble degrades to the timestamp alone. The VTT/sprite only
  // load once the bar first previews (it calls storyboard.activate() on hover /
  // focus) — no fetch for a viewer who never scrubs.
  const storyboard = useStoryboard(video.id, video.has_storyboard, playbackToken);

  // Seek-bar chapters (CORE-15): null when the detail advertises none. Fetched
  // eagerly (unlike the storyboard) so the tick markers and the current-chapter
  // readout appear without any interaction; degrades to no ticks on a fetch miss.
  const chapters = useChapters(video.id, video.has_chapters);

  // The chosen playback rate is remembered for the browsing session (a stop-gap
  // until W1.U6's per-user default_speed). Read through useSyncExternalStore so
  // the SSR snapshot is the default (no hydration mismatch) and the client
  // restores the session's rate after hydration; user picks (the menu now,
  // `<`/`>` in W1.U8) go through setSpeed, which broadcasts to every player.
  const speed = useSyncExternalStore(subscribeRate, readStoredRate, serverRate);
  const setSpeed = useCallback((rate: number) => storeRate(rate), []);

  // Theater mode (PLAY-04, watch variant only): a page-layout concern WatchView
  // reacts to. The shell only owns the toggle button — it reads the same session
  // store WatchView does, so the button's aria-pressed stays in lockstep with the
  // layout. serverTheater keeps the SSR/first-client snapshot off (no mismatch).
  const theater = useSyncExternalStore(subscribeTheater, readStoredTheater, serverTheater);

  // Autoplay-next (PLAY-08): the effective preference the end card honours. A
  // per-session store with a baked default of ON (the signed-out default) — the
  // interim scope until W1.U6's per-user `autoplay_next` lands. serverAutoplay
  // and an unset store both read ON, so the SSR/first-client snapshot matches.
  const autoplayEnabled = useSyncExternalStore(
    subscribeAutoplay,
    readStoredAutoplay,
    serverAutoplay,
  );

  // Start-on-open (config-parity W5): the instance's defaults.player_autoplay
  // seeds whether the WATCH player attempts playback as soon as it opens
  // (embeds keep waiting for a click — an iframe must never surprise its host
  // page). false until the instance defaults land client-side AND the
  // per-user settings layer settles (WatchView hydrates a signed-in user's
  // autoplay_next / resets for anonymous) — so the operator seed can never
  // race ahead of, let alone override, an explicit session/per-user
  // preference (see lib/player-autoplay readStartOnOpen). The kick lives in
  // primeInstanceDefaults(), fired from the mount effect below; settlement
  // re-notifies through the same subscription, re-running the effect.
  const watchStartOnOpen = useSyncExternalStore(subscribeAutoplay, readStartOnOpen, serverStartOnOpen);
  // A page load, automatic next video or embed flag is not a play gesture.
  // Wait for the transport even if the first paid slot comes later in the video.
  const needsPlay = adBreaks?.pending || adBreaks?.before || adBreaks?.mid || adBreaks?.after;
  const startOnOpen = !needsPlay && (variant === "watch" ? watchStartOnOpen : autoplay);

  // The signed-in user's effective player defaults (PLAY-07 / W1.6). speed,
  // theater and autoplay flow through the session stores above (whose fallback is
  // the per-user default); default_quality and captions_default are consumed
  // directly here, applied once per video on load. Baked defaults (quality
  // "auto", captions off) until the watch page hydrates the settings, so a
  // signed-out player is unchanged.
  const settings = usePlayerSettings();

  // End card shown when the media element fires `ended`. Set only by the `ended`
  // event; cleared when playback (re)starts (the `play`/`loadstart` events), or
  // explicitly on dismiss — so all writes stay in event handlers (never a bare
  // effect body).
  const [ended, setEnded] = useState(false);
  const adWasActive = useRef(false);
  useEffect(() => {
    if (adWasActive.current && !adActive && !ended) containerRef.current?.focus({ preventScroll: true });
    adWasActive.current = adActive;
  }, [adActive, ended]);
  // Flags that focus should return to the player controls once the card hides
  // (set by the dismiss / replay handlers; the countdown navigates away instead).
  const restoreFocus = useRef(false);

  const [paused, setPaused] = useState(true);
  const [loading, setLoading] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [decodedHeight, setDecodedHeight] = useState<number | null>(null);
  const [buffered, setBuffered] = useState<Array<[number, number]>>([]);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(initialMuted);
  const [captionsOn, setCaptionsOn] = useState(false);
  const [captionLanguage, setCaptionLanguage] = useState(0);
  const captionLanguageRef = useRef(0);
  // Whether the viewer has operated the captions control on this player. The
  // per-user "captions on by default" re-asserts itself while the media element
  // is still settling (see below); once the viewer has chosen, it stops.
  const captionsChosenRef = useRef(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  // Picture-in-Picture (PLAY-05). pipSupported is resolved in an effect (reads
  // document.pictureInPictureEnabled — a client-only global), so it starts false
  // for SSR + the first client render (no hydration mismatch) and the button only
  // appears once support is confirmed. pipActive mirrors the element's
  // enter/leave events, so it reflects PiP started or ended from the browser's
  // own UI too.
  const [pipSupported, setPipSupported] = useState(false);
  const [pipActive, setPipActive] = useState(false);

  // Auto-hide bookkeeping: controls show while paused, while focus is inside the
  // bar (covers open menus, whose items/button hold focus), or briefly after any
  // pointer activity while playing.
  const [pointerActive, setPointerActive] = useState(true);
  const [focusWithin, setFocusWithin] = useState(false);
  const idleRef = useRef<number | undefined>(undefined);
  const controlsVisible = paused || focusWithin || pointerActive;

  // bump shows the controls and (re)arms the idle-hide timer; pointer activity
  // and playback start call it. Paused already forces controlsVisible, so a
  // stale timer firing while paused is harmless.
  const bump = useCallback(() => {
    setPointerActive(true);
    if (idleRef.current) window.clearTimeout(idleRef.current);
    idleRef.current = window.setTimeout(() => setPointerActive(false), IDLE_HIDE_MS);
  }, []);
  useEffect(() => () => window.clearTimeout(idleRef.current), []);

  // The MOUSE leaving the stage hides the chrome at once rather than starting a
  // 3s countdown for a viewer who has already looked away — YouTube's rule, and
  // the one the owner asked for ("when the pointer leaves the player, the
  // buttons AND the timeline must disappear"). The other two guards still
  // apply, because they are expressed in controlsVisible, not here: paused pins
  // the chrome, and focus inside the bar (which an open menu holds) pins it too.
  //
  // `pointerType` is load-bearing, not defensive. A touch pointer fires
  // pointerout/pointerleave immediately after pointerup — the finger really has
  // left the screen — so without this guard every TAP on a control during
  // playback ran this path and faded the bar to opacity 0 with
  // pointer-events-none, i.e. captions, fullscreen and the seek bar became
  // unreachable by the only input a phone has. A touch device hides the chrome
  // through the idle timer, which is what it has always done.
  const onStageLeave = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "mouse") return;
    if (idleRef.current) window.clearTimeout(idleRef.current);
    setPointerActive(false);
  }, []);

  // One tooltip for the whole bar, anchored above the transport. Its own
  // zero-height row is the positioning frame (the bar's padding would otherwise
  // shift every centre), and being a CHILD of the bar it fades with the chrome
  // instead of needing a second piece of state kept in sync with it.
  const { handle: tipHandle, tip, anchorRef: tipAnchorRef } = usePlayerTooltip();

  // Keep the latest progress-reporting callbacks in a ref so the media-event
  // subscription below stays mounted once (never re-subscribing on a new
  // callback identity), matching WatchView's throttled reporting.
  const cbRef = useRef({ onPlay, onTimeUpdate, onPause });
  useEffect(() => {
    cbRef.current = { onPlay, onTimeUpdate, onPause };
  }, [onPlay, onTimeUpdate, onPause]);
  // Read through a ref so the media-event effect keeps its single subscription.
  const variantRef = useRef(variant);
  useEffect(() => {
    variantRef.current = variant;
  }, [variant]);

  // ---- control actions (shared by the buttons and the keyboard shortcuts) ----

  // Whether the viewer has operated the transport for THIS video. The bar
  // button, the stage click and K/space all route through togglePlay, so this
  // one seam records the intent start-on-open must never override. It is not
  // derivable from the play promise: per the HTML spec the internal PAUSE steps
  // reject a pending play promise with AbortError — the SAME name the load
  // algorithm produces — so a viewer pausing a still-buffering kick is
  // indistinguishable, at the rejection, from an engine re-attach.
  const viewerActed = useRef(false);

  const togglePlay = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    viewerActed.current = true;
    if (el.paused && adState.current.requestPlay()) return;
    if (el.paused) void el.play().catch(() => { setLoading(false); setPaused(el.paused); });
    else {
      // Cancel a pending return before a source reset can discard the queued pause event.
      el.dispatchEvent(new Event("vidra:pause-request"));
      el.pause();
    }
  }, [videoRef]);

  const { seekBy, feedback: seekFeedback, resetFeedback, surfaceHandlers } = usePlayerSeeking({
    videoRef, controlsVisible, onTogglePlay: togglePlay, onShowControls: bump, onSeek: setCurrentTime,
    fallbackDuration: video.duration_seconds ?? undefined,
  });
  // The catalogue's duration keeps the bar seekable while the element has none: before load, and under a pre-roll.
  const shownDuration = duration || video.duration_seconds || 0;

  const toggleMute = useCallback(() => {
    const el = videoRef.current;
    if (el) el.muted = !el.muted;
  }, [videoRef]);

  const applyVolume = useCallback(
    (level: number) => {
      const el = videoRef.current;
      if (!el) return;
      el.volume = level;
      if (level > 0) el.muted = false;
    },
    [videoRef],
  );

  const seekTo = useCallback(
    (time: number) => {
      resetFeedback();
      const el = videoRef.current;
      if (!el) return;
      // Before any media is loaded only a currentTime write is kept, as the position playback starts from.
      if (el.readyState > 0 && typeof el.fastSeek === "function") el.fastSeek(time);
      else el.currentTime = time;
      setCurrentTime(time); // optimistic — timeupdate confirms
    },
    [videoRef, resetFeedback],
  );

  const toggleCaptions = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    const list = captionTracks(el.textTracks);
    if (list.length === 0) return;
    // ON is now "not disabled" rather than "showing": the selected track runs
    // hidden while our own layer draws it (see captionsOnMode).
    const anyOn = list.some((t) => t.mode !== "disabled");
    for (const t of list) t.mode = "disabled";
    if (!anyOn) (captionTrackFor(el, tracks[captionLanguageRef.current]?.language ?? "") ?? list[0]).mode = captionsOnMode(el);
    setCaptionsOn(!anyOn);
    // The viewer has now said what they want, so the per-user default stops
    // re-asserting itself (see the captions_default effect below).
    captionsChosenRef.current = true;
  }, [videoRef, tracks]);

  function selectCaptionLanguage(value: string) {
    const el = videoRef.current;
    const index = Number(value);
    const track = el && tracks[index] ? captionTrackFor(el, tracks[index].language) : undefined;
    if (!el || !track) return;
    captionsChosenRef.current = true;
    captionLanguageRef.current = index;
    for (const track of captionTracks(el.textTracks)) track.mode = "disabled";
    track.mode = captionsOnMode(el);
    setCaptionLanguage(index);
    setCaptionsOn(true);
  }

  // Move whichever track is currently ON between the two ON modes, without
  // turning captions on or off. Used when the video crosses into or out of
  // picture-in-picture, where the renderer changes hands.
  const applyCaptionsMode = useCallback(
    (mode: "hidden" | "showing") => {
      const el = videoRef.current;
      if (!el) return;
      for (const t of captionTracks(el.textTracks)) {
        if (t.mode !== "disabled" && t.mode !== mode) t.mode = mode;
      }
    },
    [videoRef],
  );

  // The CONTAINER goes fullscreen wherever the element API exists, so the
  // custom chrome survives. iPhone WebKit has no such API: calling it threw a
  // TypeError and the button was a silent no-op. There the only fullscreen is
  // the native video player (OS controls, not ours). Never throw from here —
  // the button, the F shortcut and the embed all land on this seam.
  const toggleFullscreen = useCallback(() => {
    const c = containerRef.current as WebkitFullscreenElement | null;
    if (!c) return;
    const doc = document as WebkitFullscreenDocument;
    const v = videoRef.current as WebkitVideo | null;
    try {
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
      else if (doc.webkitFullscreenElement) doc.webkitExitFullscreen?.();
      else if (v?.webkitDisplayingFullscreen) v.webkitExitFullscreen?.();
      else if (typeof c.requestFullscreen === "function") void c.requestFullscreen().catch(() => {});
      else if (typeof c.webkitRequestFullscreen === "function") c.webkitRequestFullscreen();
      // Throws InvalidStateError while the element has no media player yet.
      else if (typeof v?.webkitEnterFullscreen === "function") v.webkitEnterFullscreen();
    } catch {
      /* The browser owns fullscreen availability. */
    }
  }, [videoRef]);

  const togglePip = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    if (document.pictureInPictureElement) {
      void document.exitPictureInPicture().catch(() => {});
    } else {
      void el.requestPictureInPicture?.().catch(() => {});
    }
  }, [videoRef]);

  // In-bar autoplay-next toggle (YouTube parity). Flips the per-session
  // preference the end card honours (toggleAutoplay); and, when a signed-in
  // user's per-user settings are loaded (hydrated ⇒ signed in AND settled),
  // mirrors the new value to the account with a fire-and-forget merge-PUT,
  // exactly like PlayerSettingsView. Silent on failure — the session value has
  // already applied, so a dropped PUT never surfaces to the viewer. Anonymous /
  // unsettled users skip the PUT (there is no account to write to).
  const onToggleAutoplay = useCallback(() => {
    const next = !readStoredAutoplay();
    toggleAutoplay();
    if (arePlayerSettingsHydrated()) {
      void api.updatePlayerSettings({ autoplay_next: next }).catch(() => {});
    }
  }, []);

  // End-card actions (PLAY-08). Replay restarts the finished video from the top;
  // dismiss just closes the card. Both hand focus back to the player controls.
  const replayVideo = useCallback(() => {
    restoreFocus.current = true;
    setEnded(false); // the `play` event also clears it — this keeps the UI snappy
    const el = videoRef.current;
    if (!el) return;
    el.currentTime = 0;
    void el.play().catch(() => { setLoading(false); setPaused(el.paused); });
  }, [videoRef]);

  const dismissEndCard = useCallback(() => {
    restoreFocus.current = true;
    setEnded(false);
  }, []);

  // When the card hides after a dismiss/replay, return focus to the first player
  // control (the card had focus, so it must not be dropped to <body>).
  useEffect(() => {
    if (ended || !restoreFocus.current) return;
    restoreFocus.current = false;
    const btn = containerRef.current?.querySelector<HTMLElement>(
      '[data-testid="player-controls"] button',
    );
    btn?.focus();
  }, [ended]);

  // ---- start-on-open (config-parity W5) ----

  // One playback attempt per video while enabled (watch variant only). The
  // guard ref resets when the video changes so navigating watch→watch can
  // auto-start again. Once attempted, this never plays again for the same video
  // — with one exception: an attempt the media element load algorithm ABORTED is
  // not an answer about this video, so it re-arms (see the rejection handler
  // below). A viewer's explicit pause is never fought, and that is enforced by
  // the viewerActed ref at togglePlay rather than by reading the rejection,
  // which cannot tell the two aborts apart. The attempt is otherwise
  // best-effort: the browser may still block it (autoplay policy) and that
  // rejection stays swallowed, leaving click-to-play.
  const startAttempted = useRef(false);
  useEffect(() => {
    startAttempted.current = false;
    viewerActed.current = false; // a new video is a new question to ask them
  }, [video.id]);

  // The live preference, held in a ref so the attempt below keeps ONE identity
  // for the whole mount — the media-element subscription registers it as a
  // listener and must never re-subscribe just because the store notified.
  const startOnOpenRef = useRef(startOnOpen);
  useLayoutEffect(() => {
    startOnOpenRef.current = startOnOpen;
  }, [startOnOpen]);

  const attemptStartOnOpen = useCallback(() => {
    if (!startOnOpenRef.current || startAttempted.current) return;
    // The viewer has already answered "should this be playing?" with the
    // transport. Never ask again for this video — not on a re-attach, not on a
    // re-arm. This is the guard that makes "an explicit pause is never fought"
    // true; the latch alone cannot, because the re-arm below fires on a pause
    // rejection as readily as on a load one.
    if (viewerActed.current) return;
    const el = videoRef.current;
    if (!el || !el.paused) return;
    if (adState.current.blocked) return;
    // HOLD UNTIL A SOURCE EXISTS. On an SPA feed→watch navigation the defaults
    // store and the per-user layer are already settled, so this effect ran on
    // the FIRST render — before the engine attached anything (in hls.js mode the
    // shell renders <video> with no src at all and the MSE blob only arrives
    // after `import("hls.js")` resolves). play() on an empty element does not
    // error: the element reports paused=false at NETWORK_EMPTY and waits. Then
    // the attach runs the load algorithm, which rejects that promise with
    // AbortError and pauses again silently — so nothing played and the latch was
    // already spent. currentSrc covers hls.js's blob:, the attribute covers the
    // progressive/native URL. readyState is deliberately NOT part of this: hls.js
    // sits at readyState 0 with a perfectly valid blob until the first fragment.
    if (!el.currentSrc && !el.getAttribute("src")) return;
    startAttempted.current = true;
    // el.play() may return undefined in non-browser test DOMs.
    void el.play()?.catch((err: unknown) => {
      // Whatever the reason, the element is not playing — and this rejection may
      // be the LAST word on it. Whether a browser fires `play` before refusing
      // is browser-dependent; where it does, no `pause` follows and no further
      // loadstart arrives, so nothing else would ever correct React's paused.
      setPaused(videoRef.current?.paused ?? true);
      setLoading(false);
      // Re-arm on AbortError only. A NotAllowedError is the autoplay policy
      // refusing, and re-arming there would re-kick a refused play on every
      // re-attach and flicker the transport label. AbortError does NOT prove a
      // load abort — the internal pause steps produce it too — which is what the
      // viewerActed guard above is for; `played` is the second half of that: once
      // something has actually played, the viewer is watching and owns the
      // transport. currentTime is deliberately NOT consulted, because a `?t=`
      // deep link moves the head before anything has played.
      if ((err as { name?: string } | null)?.name !== "AbortError") return;
      const current = videoRef.current;
      if (!current || current.played.length !== 0) return;
      startAttempted.current = false;
    });
  }, [videoRef]);

  // Re-run on attach, not just on the preference landing: playback.src/mode is
  // how the shell learns the engine re-pointed the element (the HLS→original
  // fallback, an IPFS switch, a retry). The loadstart listener below covers the
  // hls.js blob attach, which changes no React state at all.
  useEffect(() => {
    primeInstanceDefaults();
    attemptStartOnOpen();
  }, [attemptStartOnOpen, startOnOpen, video.id, playback.src, playback.mode]);

  // ---- media-element state subscription (mounted once) ----

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    const onPlayEv = () => {
      if (adState.current.blocked) return;
      setLoading(el.readyState < HTMLMediaElement.HAVE_FUTURE_DATA);
      setPaused(false);
      setEnded(false); // any (re)start clears the end card
      bump(); // playback started → begin the auto-hide countdown
      cbRef.current.onPlay?.();
    };
    const onPauseEv = () => {
      if (adState.current.blocked) return;
      setLoading(false);
      setPaused(true);
      window.clearTimeout(idleRef.current); // pause pins the controls visible
      cbRef.current.onPause?.();
    };
    const onEndedEv = () => {
      if (adState.current.blocked) return;
      setLoading(false);
      setEnded(true);
      window.clearTimeout(idleRef.current); // the end card takes over the surface
    };
    // THE ELEMENT CAN LEAVE PLAYBACK WITHOUT FIRING `pause`. Whenever the media
    // element load algorithm runs on a source that already existed — hls.js
    // `destroy()`/`detachMedia` does removeAttribute("src") + load(), and so does
    // the HLS→original fallback after a 404 master, a session naming a different
    // master, an IPFS source switch, or playback.retry() — the spec sets `paused`
    // back to true and rejects any pending play promise with AbortError, firing
    // `abort` + `emptied` + `loadstart` and NEVER `pause`. Those three events are
    // therefore the only notice React gets, so resync from the element itself,
    // read LIVE at event time. On a normal first attach this is a no-op (the
    // element was already paused). An autoplay-policy refusal is handled at the
    // play promise instead: whether a browser fires `play` before refusing is
    // browser-dependent, and where it does no `pause` follows.
    const onResumeRejected = () => { setPaused(el.paused); setLoading(false); };
    const onLoadResetEv = () => { setPaused(el.paused); setLoading(true); };
    // A new source (navigation to another video within the page, or an
    // HLS→original fallback) resets the element, so drop any stale end card.
    const onLoadStartEv = () => {
      setLoading(true);
      resetFeedback();
      setDecodedHeight(null);
      setEnded(false);
      setPaused(el.paused);
      // A source has just been attached. For hls.js that is the only signal the
      // shell gets (attaching an MSE blob changes no React state), so this is
      // where a held start-on-open kick lands on the SPA path.
      attemptStartOnOpen();
    };
    // `play` is intent, not a decoded frame. Track readiness independently so
    // first play, resume and unbuffered seeks never masquerade as playback.
    const onWaitingEv = () => setLoading(!el.paused);
    const onReadyEv = () => {
      if (!el.seeking && el.readyState >= (el.paused
        ? HTMLMediaElement.HAVE_CURRENT_DATA : HTMLMediaElement.HAVE_FUTURE_DATA)) setLoading(false);
    };
    const onSeekingEv = () => setLoading(el.readyState < (el.paused
      ? HTMLMediaElement.HAVE_CURRENT_DATA : HTMLMediaElement.HAVE_FUTURE_DATA));
    const onSettledEv = () => setLoading(false);
    const loadingEvents = {
      waiting: onWaitingEv, seeking: onSeekingEv, seeked: onReadyEv,
      loadeddata: onReadyEv, canplay: onReadyEv, playing: onSettledEv, error: onSettledEv,
    };
    for (const [name, handler] of Object.entries(loadingEvents)) el.addEventListener(name, handler);
    const onTimeEv = () => {
      if (adState.current.blocked) return;
      setCurrentTime(el.currentTime);
      setBuffered(readBuffered(el.buffered));
      cbRef.current.onTimeUpdate?.();
    };
    const onProgressEv = () => setBuffered(readBuffered(el.buffered));
    const onResizeEv = () => setDecodedHeight(el.videoHeight || null);
    const onDurationEv = () =>
      setDuration(Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0);
    const onVolumeEv = () => {
      setVolume(el.volume);
      setMuted(el.muted);
      // Volume belongs to the device, not the session: a viewer who turned it
      // down should not meet full blast on the next video (A40).
      // An embed never writes it: the framing page (?muted=1, API setVolume)
      // must not be able to change the main site's saved preference.
      if (variantRef.current === "watch") storeVolume(el.volume, el.muted);
    };
    // Apply the remembered level BEFORE seeding state below, so the first frame
    // of the control bar already shows the level this device chose.
    const remembered = readStoredVolume();
    if (el.volume !== remembered.volume) el.volume = remembered.volume;
    if (el.muted !== (initialMuted || remembered.muted)) el.muted = initialMuted || remembered.muted;
    el.addEventListener("play", onPlayEv);
    el.addEventListener("pause", onPauseEv);
    el.addEventListener("ended", onEndedEv);
    el.addEventListener("loadstart", onLoadStartEv);
    el.addEventListener("vidra:resume-rejected", onResumeRejected);
    el.addEventListener("abort", onLoadResetEv);
    el.addEventListener("emptied", onLoadResetEv);
    el.addEventListener("timeupdate", onTimeEv);
    el.addEventListener("progress", onProgressEv);
    el.addEventListener("loadedmetadata", onDurationEv);
    el.addEventListener("loadedmetadata", onResizeEv);
    el.addEventListener("resize", onResizeEv);
    el.addEventListener("durationchange", onDurationEv);
    el.addEventListener("volumechange", onVolumeEv);
    // Seed from the element's current state (it may already be primed).
    setPaused(el.paused);
    setLoading(el.readyState < HTMLMediaElement.HAVE_CURRENT_DATA);
    setCurrentTime(el.currentTime);
    onDurationEv();
    onResizeEv();
    onProgressEv();
    setVolume(el.volume);
    setMuted(el.muted);
    return () => {
      for (const [name, handler] of Object.entries(loadingEvents)) el.removeEventListener(name, handler);
      el.removeEventListener("play", onPlayEv);
      el.removeEventListener("pause", onPauseEv);
      el.removeEventListener("ended", onEndedEv);
      el.removeEventListener("loadstart", onLoadStartEv);
      el.removeEventListener("vidra:resume-rejected", onResumeRejected);
      el.removeEventListener("abort", onLoadResetEv);
      el.removeEventListener("emptied", onLoadResetEv);
      el.removeEventListener("timeupdate", onTimeEv);
      el.removeEventListener("progress", onProgressEv);
      el.removeEventListener("loadedmetadata", onDurationEv);
      el.removeEventListener("loadedmetadata", onResizeEv);
      el.removeEventListener("resize", onResizeEv);
      el.removeEventListener("durationchange", onDurationEv);
      el.removeEventListener("volumechange", onVolumeEv);
    };
  }, [videoRef, bump, attemptStartOnOpen, resetFeedback, initialMuted]);

  // Track caption visibility from the element itself, so the toggle's
  // aria-pressed reflects changes made either here or via the C shortcut.
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    const list = el.textTracks;
    const sync = () => {
      const selected = captionTracks(list).find((t) => t.mode !== "disabled");
      const index = selected ? tracks.findIndex((track) => track.language === selected.language) : -1;
      setCaptionsOn(!!selected);
      if (index >= 0) { captionLanguageRef.current = index; setCaptionLanguage(index); }
    };
    sync();
    // TextTrackList is an EventTarget in browsers; some test DOMs (jsdom) omit
    // the listener methods, so guard before wiring the live sync.
    if (typeof list.addEventListener !== "function") return;
    list.addEventListener("change", sync);
    list.addEventListener("addtrack", sync);
    list.addEventListener("removetrack", sync);
    return () => {
      list.removeEventListener("change", sync);
      list.removeEventListener("addtrack", sync);
      list.removeEventListener("removetrack", sync);
    };
  }, [videoRef, tracks]);

  // Apply the selected rate; re-applied when the src changes (a media load()
  // resets the element to its default rate).
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.defaultPlaybackRate = speed;
    el.playbackRate = speed;
  }, [speed, playback.src, videoRef]);

  // Apply the per-user default quality (PLAY-07) once the HLS levels parse, once
  // per video: a stored rung this video actually offers switches to it; "auto"
  // (or an unavailable rung) stays adaptive. Guarded per video id so a later
  // manual pick in the quality menu is never overridden.
  const appliedQualityRef = useRef<string | null>(null);
  useEffect(() => {
    if (appliedQualityRef.current === video.id) return;
    if (playback.levels.length === 0) return; // levels not parsed yet
    appliedQualityRef.current = video.id;
    const target = matchQualityLevel(settings.default_quality, playback.levels);
    if (!isAutoQuality(target)) playback.setQuality(target);
  }, [playback, settings.default_quality, video.id]);

  // Apply the per-user "captions on by default" (PLAY-07) once per video when a
  // caption track exists: show the first track. Guarded per video id so turning
  // captions back off (or a later track change) doesn't re-enable them.
  const appliedCaptionsRef = useRef<string | null>(null);
  useEffect(() => {
    if (!settings.captions_default) return;
    if (tracks.length === 0) return;
    if (appliedCaptionsRef.current === video.id) return;
    const el = videoRef.current;
    if (!el) return;
    const apply = () => {
      if (captionsChosenRef.current) return;
      const list = captionTracks(el.textTracks);
      if (list.length === 0) return; // <track>s not attached yet — retry on change
      // "Already on" is any mode but disabled: the ON mode is `hidden` (our own
      // layer draws the cues) except inside PiP, where it is `showing`.
      if (list.some((t) => t.mode !== "disabled")) {
        setCaptionsOn(true);
        return;
      }
      appliedCaptionsRef.current = video.id;
      for (const t of list) t.mode = "disabled";
      list[0].mode = captionsOnMode(el);
      setCaptionsOn(true);
    };
    apply();
    // ONE APPLICATION IS NOT ENOUGH on an engine that hands the master playlist
    // to the media element itself. Native HLS sets <video src> to the master, so
    // the element runs its own load AFTER this effect, attaches the stream's own
    // in-band text tracks, and comes back with every mode reset to "disabled" —
    // measured in real Safari 26.5, where "captions on by default" never came on
    // natively while it always did through hls.js, whose element has no src of
    // its own to load. Re-assert on the element's load milestones (and when the
    // list itself changes), until the viewer says otherwise.
    const list = el.textTracks;
    el.addEventListener("loadeddata", apply);
    el.addEventListener("loadedmetadata", apply);
    if (typeof list.addEventListener === "function") list.addEventListener("addtrack", apply);
    return () => {
      el.removeEventListener("loadeddata", apply);
      el.removeEventListener("loadedmetadata", apply);
      if (typeof list.removeEventListener === "function") list.removeEventListener("addtrack", apply);
    };
  }, [settings.captions_default, tracks.length, video.id, videoRef]);

  // Reflect fullscreen changes (including exits via Esc / browser UI) on the
  // container so the toggle's aria-pressed / icon stay truthful.
  // The prefixed event is the only one older iPad Safari fires.
  useEffect(() => {
    // The video itself counts too: a document event must not clear the pressed
    // state that webkitbeginfullscreen set for the native player.
    const onFsChange = () => {
      const fs = currentFullscreenElement();
      const v = videoRef.current;
      setIsFullscreen(
        (fs !== null && (fs === containerRef.current || fs === v)) || (v !== null && inNativeFullscreen(v)),
      );
    };
    document.addEventListener("fullscreenchange", onFsChange);
    document.addEventListener("webkitfullscreenchange", onFsChange);
    return () => {
      document.removeEventListener("fullscreenchange", onFsChange);
      document.removeEventListener("webkitfullscreenchange", onFsChange);
    };
  }, [videoRef]);

  // iPhone's native video fullscreen fires no fullscreenchange — only these, on
  // the video — so without them the toggle would never read pressed. Captions
  // change renderer here as they do for PiP: our layer is not in the OS player,
  // so a `hidden` track would leave the viewer with no captions at all.
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    const onBegin = () => {
      setIsFullscreen(true);
      applyCaptionsMode("showing");
    };
    // Derived, not fixed: leaving fullscreen into PiP must keep the OS drawing.
    const onEnd = () => {
      setIsFullscreen(false);
      applyCaptionsMode(captionsOnMode(el));
    };
    el.addEventListener("webkitbeginfullscreen", onBegin);
    el.addEventListener("webkitendfullscreen", onEnd);
    return () => {
      el.removeEventListener("webkitbeginfullscreen", onBegin);
      el.removeEventListener("webkitendfullscreen", onEnd);
    };
  }, [videoRef, playback.src, applyCaptionsMode]);

  // Resolve PiP support (client-only) and mirror the element's PiP state from its
  // own enter/leave events — so the button hides where PiP is unavailable (not
  // disabled-forever) and its aria-pressed follows PiP toggled from the browser UI.
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    setPipSupported(
      typeof document !== "undefined" &&
        document.pictureInPictureEnabled === true &&
        !el.disablePictureInPicture,
    );
    setPipActive(document.pictureInPictureElement === el);
    // Captions change renderer at the PiP boundary: our overlay lives in the
    // stage and cannot follow the video into the PiP window, so on the way in
    // the track goes back to `showing` and the browser draws it there; on the
    // way out it returns to `hidden` and the overlay takes over again. Missing
    // this would leave a PiP viewer with no captions at all.
    const onEnter = () => {
      setPipActive(true);
      applyCaptionsMode("showing");
    };
    // Derived from the element's state, not fixed to `hidden`: going from PiP
    // to native fullscreen can deliver this AFTER the presentation-mode change,
    // and a fixed value would then strip the captions inside the OS player.
    const onLeave = () => {
      setPipActive(false);
      applyCaptionsMode(captionsOnMode(el));
    };
    // Safari drives PiP through its own presentation-mode event (the same one
    // that reports its native fullscreen), so the standard enter/leave pair is
    // not enough there. Only "inline" means our layer is back: "fullscreen" is
    // the native video player, which our layer cannot reach either.
    const onPresentationChange = () => {
      setPipActive(inPip(el));
      applyCaptionsMode(captionsOnMode(el));
    };
    el.addEventListener("enterpictureinpicture", onEnter);
    el.addEventListener("leavepictureinpicture", onLeave);
    el.addEventListener("webkitpresentationmodechanged", onPresentationChange);
    return () => {
      el.removeEventListener("enterpictureinpicture", onEnter);
      el.removeEventListener("leavepictureinpicture", onLeave);
      el.removeEventListener("webkitpresentationmodechanged", onPresentationChange);
    };
  }, [videoRef, playback.src, applyCaptionsMode]);

  // Player keyboard shortcuts (the full PLAY-09 set — see lib/player-shortcuts).
  // Ignored while typing / operating another control (SHORTCUT_IGNORE_SELECTOR)
  // or on a modified press. Volume arrows act only while the player region holds
  // focus (otherwise the page keeps its scroll); frame-stepping only while
  // paused — both gated inside shortcutForKey via the context. Fullscreen and
  // theater target the container / page layout (the custom chrome survives).
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (adState.current.active) return;
      if (e.defaultPrevented) return;
      const target = e.target;
      if (target instanceof HTMLElement && target.isContentEditable) return;
      if (target instanceof Element && target.closest(SHORTCUT_IGNORE_SELECTOR)) return;
      const el = videoRef.current;
      if (!el) return;
      const playerFocused = containerRef.current?.contains(document.activeElement) ?? false;
      const shortcut = shortcutForKey(e, { playerFocused, paused: el.paused });
      if (!shortcut) return;
      e.preventDefault();
      // Held Space stays consumed without repeatedly flipping playback.
      if (e.repeat && shortcut.kind === "toggle-play") return;
      switch (shortcut.kind) {
        case "toggle-play":
          togglePlay();
          break;
        case "seek-by":
          seekBy(shortcut.seconds);
          break;
        case "frame-step":
          resetFeedback();
          el.currentTime = clampSeekTarget(el.currentTime, shortcut.seconds, el.duration);
          break;
        case "seek-to-fraction": {
          const t = seekTargetForFraction(shortcut.fraction, el.duration);
          if (t !== null) seekTo(t);
          break;
        }
        case "volume-by":
          applyVolume(stepVolume(el.muted ? 0 : el.volume, shortcut.deltaPercent));
          break;
        case "speed-step":
          setSpeed(stepPlaybackRate(el.playbackRate, shortcut.direction));
          break;
        case "toggle-mute":
          toggleMute();
          break;
        case "toggle-fullscreen":
          toggleFullscreen();
          break;
        case "toggle-captions":
          toggleCaptions();
          break;
        case "toggle-theater":
          // Theater is a watch-page layout mode; the embed shell has none.
          if (variant === "watch") toggleTheater();
          break;
        case "toggle-pip":
          // Only where the browser supports PiP (the button is hidden otherwise).
          if (pipSupported) togglePip();
          break;
      }
    }
    document.addEventListener("keydown", onKeyDown);
    // Readiness stamp: the controls are in the DOM from the render commit, but
    // this document-level listener only exists once the (post-paint) effect has
    // run — a keypress in that gap is silently lost. Mark the container so the
    // e2e suite can wait for the shortcuts to actually be live before pressing.
    // The attribute is not in the JSX, so React never touches it after this.
    containerRef.current?.setAttribute("data-shortcuts", "ready");
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [
    videoRef,
    togglePlay,
    seekBy,
    seekTo,
    resetFeedback,
    toggleMute,
    toggleFullscreen,
    toggleCaptions,
    togglePip,
    applyVolume,
    setSpeed,
    variant,
    pipSupported,
  ]);

  function onContainerBlur(e: React.FocusEvent<HTMLDivElement>) {
    const c = containerRef.current;
    if (c && e.relatedTarget instanceof Node && c.contains(e.relatedTarget)) return;
    setFocusWithin(false);
  }

  const posterUrl =
    poster ?? (video.has_thumbnail ? videoThumbnailUrl(video.id, playbackToken, video.thumbnail_version) : undefined);
  // The chapter the playhead is currently inside (CORE-15) — shown, muted and
  // truncated, beside the time readout. Null before the first chapter / no chapters.
  const currentChapterTitle = chapters?.chapterAt(currentTime)?.title ?? null;

  // Settings keeps every secondary control reachable at all stage widths.
  const overflowToggles: OverflowToggle[] = [
    { id: "mute", label: muted ? "Unmute" : "Mute", pressed: muted, onToggle: toggleMute },

    ...(variant === "watch"
      ? [
          {
            id: "autoplay",
            label: "Autoplay next",
            pressed: autoplayEnabled,
            onToggle: onToggleAutoplay,
          },
          { id: "theater", label: "Theater mode", pressed: theater, onToggle: () => toggleTheater() },
          { id: "ambient", label: "Ambient mode", pressed: ambientEnabled, onToggle: toggleAmbientMode },
        ]
      : []),
    { id: "stats", label: "Stats for nerds", pressed: statsOpen, onToggle: () => setStatsOpen((o) => !o) },
    ...(pipSupported
      ? [
          {
            id: "pip",
            label: "Picture-in-picture",
            pressed: pipActive,
            onToggle: togglePip,
          },
        ]
      : []),
  ];

  const overflowGroups: OverflowChoiceGroup[] = [
    {
      id: "speed",
      label: "Playback speed",
      value: String(speed),
      items: PLAYBACK_RATES.map((rate) => ({ value: String(rate), label: rateLabel(rate) })),
      onSelect: (value) => setSpeed(Number(value)),
    },
    ...(playback.levels.length > 0
      ? [
          {
            id: "quality",
            label: "Playback quality",
            value: qualityKey(playback.currentQuality),
            valueLabel: qualityLabel({ levels: playback.levels, selected: playback.currentQuality, activeHeight: playback.activeHeight, pending: playback.pending }),
            items: playback.levels.map((l) => ({ value: l.value, label: l.label })),
            onSelect: (value: string) => {
              const picked = playback.levels.find((l) => l.value === value);
              if (picked) playback.setQuality(picked.id);
            },
          },
        ]
      : []),
    ...(tracks.length ? [{
      id: "subtitles", label: "Subtitles/CC", value: captionsOn ? "on" : "off",
      valueLabel: captionsOn ? (tracks[captionLanguage]?.label ?? "On") : "Off",
      items: [{ value: "off", label: "Off" }, { value: "on", label: "On" }],
      onSelect: (value: string) => { if ((value === "on") !== captionsOn) toggleCaptions(); },
      groups: [{ id: "language", label: "Language", value: String(captionLanguage),
        items: tracks.map((track, index) => ({ value: String(index), label: track.label })), onSelect: selectCaptionLanguage }],
    }] : []),
    ...(playback.audioTracks.length ? [{
      id: "audio", label: "Audio track", value: playback.currentAudioTrack,
      items: playback.audioTracks, onSelect: playback.setAudioTrack,
    }] : []),
    { id: "sleep", label: "Sleep timer", value: sleepTimer.value,
      items: [{ value: "off", label: "Off" }, ...[10, 15, 30, 45, 60].map((minutes) => ({ value: String(minutes), label: `${minutes} minutes` })), { value: "end", label: "End of video" }],
      onSelect: sleepTimer.select },
  ];

  return (
    <div
      ref={containerRef}
      tabIndex={-1}
      data-testid="video-player"
      className={cn(
        // @container/stage: every breakpoint below is a query on the PLAYER's
        // own width, never the viewport's. The stage's width is not a function
        // of the viewport — the sidebar, the lg two-column split, theater and
        // fullscreen all change it — which is why viewport breakpoints put the
        // WORST overflow at 640px, where `sm:` revealed more controls at the
        // exact width the sidebar made the player narrower (356px stage, 200px
        // more bar). Container queries make the tiers track the real budget.
        "@container/stage relative w-full select-none overflow-hidden bg-black",
        // The embed fills its iframe. In theater the band (WatchView) owns the
        // height and the full-bleed edges, so the stage fills it with no radius
        // — but only at the two-column breakpoint, where theater exists at all;
        // below it theater is inert and the stage stays its own 16:9 card.
        variant === "embed"
          ? "h-full"
          : theater
            ? "aspect-video rounded-2xl xl:aspect-auto xl:h-full xl:rounded-none"
            : "aspect-video rounded-2xl",
        // Hide the cursor with the chrome: a lone arrow floating over a
        // full-bleed frame is the one piece of UI left when everything else has
        // faded. Any pointer move calls bump() and brings both back.
        !controlsVisible && !adActive && "cursor-none",
      )}
      onPointerMove={bump}
      onPointerDown={bump}
      onPointerLeave={onStageLeave}
      onFocus={() => setFocusWithin(true)}
      onBlur={onContainerBlur}
    >
      <video
        ref={videoRef}
        data-testid="content-video"
        inert={adActive || undefined}
        aria-hidden={adActive || undefined}
        playsInline
        className="h-full w-full touch-manipulation bg-black object-contain"
        // Set before src: native IPFS loads must omit cross-origin credentials.
        crossOrigin={playback.delivery?.source === "ipfs" ? "anonymous" : undefined}
        src={playback.src}
        poster={posterUrl}
        {...(adActive ? {} : surfaceHandlers)}
      >
        {tracks.map((t) => (
          <track key={t.language} kind="captions" srcLang={t.language} label={t.label} src={t.url} />
        ))}
        Your browser does not support the video tag.
      </video>
      <div data-testid="player-content" className="contents" inert={adActive || undefined} aria-hidden={adActive || undefined}>

      {/* The cues, drawn by us rather than the browser, so they can sit clear of
          the control bar instead of behind it. A child of the stage, so it
          follows theater and fullscreen; under the bar's z-index by
          construction. */}
      {statsOpen ? (
        <StatsOverlay videoRef={videoRef} getEngine={playback.statsEngine}
          engineName={playback.mode ?? "none"} onClose={closeStats} />
      ) : null}
      <CaptionLayer
        videoRef={videoRef}
        stageRef={containerRef}
        controlsRef={controlsRef}
        trackCount={tracks.length}
        controlsVisible={controlsVisible}
      />

      {children}

      {seekFeedback ? <div role="status" aria-live="polite" aria-label={`${seekFeedback.seconds} seconds ${seekFeedback.direction > 0 ? "forward" : "backward"}`}
        data-testid="seek-feedback" className={`pointer-events-none absolute inset-y-0 flex w-[35%] items-center justify-center text-white ${seekFeedback.direction > 0 ? "right-0" : "left-0"}`}>
        <span className="flex flex-col items-center gap-2 rounded-full bg-black/55 px-6 py-5 text-sm font-semibold">
          {seekFeedback.direction > 0 ? <ChevronRightIcon size={24} /> : <ChevronLeftIcon size={24} />}
          <span>{seekFeedback.seconds} seconds</span>
        </span>
      </div> : null}
      {loading && !pre.blocked && !ended && !playback.failed && !overlay ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <span className="flex h-[72px] w-[72px] items-center justify-center rounded-full bg-black/55">
            <Spinner label="Loading video" variant="media" />
          </span>
        </div>
      ) : null}
      {!ended ? <PlaybackFeedback key={`${video.id}-${paused}`} paused={paused} hidden={loading || playback.failed || !!overlay} /> : null}

      {/* The overlay control bar over a bottom scrim. Hidden = opacity only
          (never display), so focus is never lost; global reduced-motion neutralizes
          the fade. */}
      <PlayerTipProvider value={tipHandle}>
        <div
          ref={controlsRef}
          data-testid="player-controls"
          className={cn(
            // The scrim is a TALL soft ramp (~140px on a desktop stage), not a
            // 40px band: the HIG's clear-material-over-bright-video guidance is a
            // 35% dimming layer, and a short ramp leaves white glyphs sitting on
            // whatever frame happens to be under them. Held shorter on a phone
            // stage, which is only ~185px tall in total.
            "absolute inset-x-0 bottom-0 z-20 flex flex-col gap-0 px-2 pb-1 sm:px-3 sm:pb-1",
            "transition-opacity duration-[250ms] ease-out motion-reduce:transition-none",
            !controls && "hidden",
            controlsVisible ? "opacity-100" : "pointer-events-none opacity-0",
          )}
        >
          <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 -z-10 h-36 bg-gradient-to-t from-black/80 via-black/45 via-55% to-transparent" />
          <PlayerTooltipLayer tip={tip} anchorRef={tipAnchorRef} />
          <SeekBar
            currentTime={currentTime}
            duration={shownDuration}
            buffered={buffered}
            onSeek={seekTo}
            onSkip={seekBy}
            storyboard={storyboard}
            chapters={chapters}
          />
          <div className="flex items-center gap-0">
            <OverlayButton
              label={paused ? "Play" : "Pause"}
              tipKeys={CONTROL_SHORTCUT_KEYS.play}
              onClick={togglePlay}
            >
              {paused ? <PlayGlyph /> : <PauseGlyph />}
            </OverlayButton>

            <VolumeControl
              volume={volume}
              muted={muted}
              onToggleMute={toggleMute}
              onSetVolume={applyVolume}
            />

            {/* Elapsed always; the "/ total" tail costs ~46px on a long video and is
                held back until the stage can afford it. The total is never lost to
                assistive tech — SeekBar's aria-valuetext reads "X of Y". */}
            <span className="whitespace-nowrap px-1 text-[12px] font-medium tabular-nums text-white/85 @min-[480px]/stage:text-[13px]">
              {formatDuration(currentTime)}
              <span className="hidden @min-[420px]/stage:inline">
                <span className="px-0.5 text-white/70">/</span>
                {formatDuration(shownDuration)}
              </span>
            </span>

            {/* Current chapter title (CORE-15): muted + truncated, held off the
                narrowest phone bar (< sm) so it never crowds the core controls. */}
            {currentChapterTitle ? (
              <span className="hidden min-w-0 max-w-[8rem] truncate px-1 text-[12px] text-white/70 @min-[900px]/stage:inline-block @min-[1100px]/stage:max-w-[14rem]">
                {currentChapterTitle}
              </span>
            ) : null}

            <div className="min-w-0 flex-1" />
            <div className="flex shrink-0 items-center gap-0 @min-[600px]/stage:gap-1">

            {/* Autoplay-next toggle (YouTube parity): leads the right-hand cluster
                (YouTube's autoplay switch sits just before captions/settings). A
                watch-page concern — an embed must never auto-chain to another
                video — so it is held off the embed shell. pressed = autoplay on;
                its snapshot flows through the same useSyncExternalStore wiring as
                the end card, so SSR/first-client render is stable. */}
            {variant === "watch" ? (
              <div className="hidden @min-[420px]/stage:contents">
                <AutoplaySwitch enabled={autoplayEnabled} onToggle={onToggleAutoplay} />
              </div>
            ) : null}

            {tracks.length > 0 ? (
              <OverlayButton
                label="Captions"
                tip="Subtitles/closed captions"
                tipKeys={CONTROL_SHORTCUT_KEYS.captions}
                pressed={captionsOn}
                onClick={toggleCaptions}
              >
                <CaptionsGlyph />
              </OverlayButton>
            ) : null}

            <PlayerOverflowMenu toggles={overflowToggles} groups={overflowGroups} resolution={playback.activeHeight ?? decodedHeight} />
            {pipSupported ? <div className="hidden @min-[600px]/stage:contents">
              <OverlayButton label={pipActive ? "Exit picture-in-picture" : "Picture-in-picture"}
                tip="Picture-in-picture" tipKeys={CONTROL_SHORTCUT_KEYS.pip} pressed={pipActive} onClick={togglePip}>
                <PipGlyph />
              </OverlayButton>
            </div> : null}


            {/* Theater is a watch-page layout mode and only reflows the two-column
                stage at lg+, so the toggle appears only there (below lg the page is
                already single-column — the button would be a no-op, and it would
                crowd the phone control bar). display:contents keeps it a flush flex
                item without an extra box. */}
            {variant === "watch" ? (
              <div className="hidden @min-[600px]/stage:contents">
                <OverlayButton
                  label="Theater mode"
                  tip="Cinema mode"
                  tipKeys={CONTROL_SHORTCUT_KEYS.theater}
                  pressed={theater}
                  onClick={() => toggleTheater()}
                >
                  <TheaterGlyph />
                </OverlayButton>
              </div>
            ) : null}

            <OverlayButton
              label={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
              tip={isFullscreen ? "Exit full screen" : "Full screen"}
              tipKeys={CONTROL_SHORTCUT_KEYS.fullscreen}
              pressed={isFullscreen}
              onClick={toggleFullscreen}
            >
              {isFullscreen ? <FullscreenExitGlyph /> : <FullscreenEnterGlyph />}
            </OverlayButton>
            </div>
          </div>
        </div>
      </PlayerTipProvider>

      {/* End-of-playback card (PLAY-08): autoplay-next countdown when a next
          video is available, else a plain replay affordance. Media-overlay zone. */}
      {ended ? (
        <EndCard
          nextVideo={nextVideo}
          nextHref={nextHref}
          autoplayEnabled={autoplayEnabled && !sleepTimer.expired}
          onToggleAutoplay={() => {
            if (sleepTimer.expired) { sleepTimer.select("off"); if (!autoplayEnabled) onToggleAutoplay(); }
            else onToggleAutoplay();
          }}
          onReplay={replayVideo}
          onDismiss={dismissEndCard}
        />
      ) : null}

      {/* Nothing left can play this (A32/A33): every engine dropped out — hls.js
          fatally, then the media element itself on the progressive original.
          Before this the stage kept its controls and read a dead 0:00/0:00 with
          no message anywhere in the DOM, which is indistinguishable from a video
          that simply has not started. Sits UNDER the IPFS overlay so a mirror
          failure keeps its own, more specific copy. */}
      {playback.failed ? (
        <div
          role="alert"
          // A centred card, not a full-bleed scrim, and pointer-transparent
          // except for its own button: the control bar underneath stays visible
          // AND operable, so a viewer can still hit Play — which is a retry —
          // instead of being locked out of the player by the news that it broke.
          className="pointer-events-none absolute inset-x-0 top-0 z-20 flex justify-center p-3 text-center"
        >
          <div className="flex max-w-sm flex-col items-center gap-2 rounded-2xl bg-black/85 px-4 py-3 text-white">
            <p className="text-[13px] font-medium">
              This video could not be played. The media may be temporarily unavailable on this
              instance.
            </p>
            <button
              type="button"
              onClick={playback.retry}
              className="focus-ring-media pointer-events-auto cursor-pointer rounded-full bg-white/15 px-4 py-1.5 text-[13px] font-medium text-white hover:bg-white/25"
            >
              Try again
            </button>
          </div>
        </div>
      ) : null}

      {/* IPFS fetching/error surface (DR5) — the topmost layer, over the video
          and controls. Content is owned by WatchView (peer-free copy). */}
      {overlay}
      </div>
      {adActive ? ad ? <PrerollAd key={`${video.id}-${ad.mediaUrl}`} ad={ad} onDone={finishAd}
        transport={pre.active ? pre.transport : undefined}
        onMetric={stage => reportBreak(pre.active ? "pre" : breaks.placement, variant, stage)}
        onStart={markVastPlayed} initialVolume={volume} initialMuted={muted}
        showControls={adBreaks?.controls ?? true} skipAfterSeconds={adBreaks?.skipAfter}
        skipCountdown={adBreaks?.skipCountdown} skipLabel={adBreaks?.skipLabel} remainingMessage={adBreaks?.remainingMessage} />
        : <div className="absolute inset-0 z-40 flex items-center justify-center bg-black">
          <Spinner label={t("watch.ad.loading")} variant="media" />
        </div> : null}
    </div>
  );
}
