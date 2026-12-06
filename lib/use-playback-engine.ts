"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";

import type Hls from "hls.js";

import { liveHlsMasterUrl, videoHlsMasterUrl, videoOriginalUrl } from "@/lib/api";
import type { PlaybackSession } from "@/lib/api/types";
import {
  HLS_ABR_DEFAULT_ESTIMATE,
  autoHeightCapForNetwork,
  browserNetworkInformation,
  readStoredBandwidthEstimate,
  storeBandwidthEstimate,
} from "@/lib/hls-bandwidth";
import {
  HLS_AUTO_LEVEL,
  buildLevelMenu,
  levelIndexForHeightCap,
  qualityIdOfLevel,
  resolveLevelIndex,
  type LevelOption,
} from "@/lib/hls";
import {
  HLS_ENGINES,
  pickEngine,
  probeSupport,
  selectEngines,
  type EngineId,
  type EngineSources,
} from "@/lib/player-engine";
import type { StatsEngine } from "@/lib/player-stats";
import { finalFetchUrl, hlsErrorClass } from "@/lib/playback-qoe";
import {
  playbackMasterUrl,
  usePlaybackSession,
  videoNeedsPlaybackToken,
} from "@/lib/playback-session";
import { remotePlaybackSources } from "@/lib/remote-playback";
import { usePlaybackQoE } from "@/lib/use-playback-qoe";
import { useIPFSPreference } from "@/lib/use-ipfs-preference";
import { getInstanceIpfsPlaybackSnapshot, primeInstanceFeatures, useIpfsPlaybackSeed, type IpfsPlaybackSnapshot } from "@/lib/instance-features";
import { parseIpfsVerified, readIpfsVerifiedChoice, storeIpfsVerifiedChoice } from "@/lib/ipfs-verified";
import {
  AUTO_QUALITY,
  isAutoQuality,
  sameQuality,
  type QualityId,
  type QualitySelection,
} from "@/lib/quality-id";

// THE ENGINE ADAPTER. One lifecycle, three surfaces.
//
// VOD, live and federated playback used to run three near-identical hls.js
// lifecycles: the same byte-for-byte capability probe, the same dynamic-import
// preamble, the same teardown closure, and an ERROR handler that differed only
// in which terminal setter it called. Three copies meant three places to fix
// anything, and in practice only one of them ever got fixed: federated playback
// was constructed with NO config at all — no `capLevelToPlayerSize`, no
// `backBufferLength` — so an open federated watch retained the entire played
// stream in MSE, and it destroyed the engine on the first fatal error while the
// other two retried network and media errors twice.
//
// What is genuinely per-surface is CONFIGURATION, and it is all visible in the
// three small hooks at the bottom of this file: VOD's start position, playback
// token and remembered throughput; live's plain-HLS mode and short rewind
// window; the federated source ladder. Everything else — probing, selection,
// construction, the quality menu, the recovery ladder, teardown — happens once,
// here.
//
// QUALITY IDENTITY. Everything this module hands out is an engine-neutral
// QualityId (lib/quality-id.ts) or the AUTO_QUALITY sentinel. hls.js's level
// INDEX exists only inside this file and lib/hls.ts: minted from a selection at
// the moment of assignment, and read out of an event straight into an id.
// Nothing downstream can hold one, which is what lets these same surfaces work
// against another engine later.
//
// DYNAMIC IMPORT IS A HARD RULE. `import("hls.js")` is only ever reached once
// the hls.js engine has actually won selection, so a viewer who plays natively,
// progressively — or who never plays anything — never downloads the chunk. Any
// second engine added here must obey the same rule.
//
// THE SESSION IS THE FRONT DOOR (phase-4 item 1). Each surface opens a playback
// session before it plays and drives the master URL from the session's answer;
// the video detail's `hls_url` is now only the fallback for a session that never
// arrived. The session is also where a playback token comes from — CONDITIONALLY:
// the server mints one only for a subject that cannot be played without it, and
// this file attaches a credential ONLY when it was handed one. Anything else
// would mark every media request credentialed, which forces `no-store` and blocks
// every CDN/presign redirect for viewers who needed none of it.
//
// THE FRONT DOOR IS NOT A TURNSTILE. Being the authority on what plays does not
// mean every play has to stand still until it answers. A session only holds
// playback back when it carries something the player cannot begin without — a
// media credential, which is the password tier and nothing else. A public,
// unlisted or private video starts on the detail's manifest immediately and the
// session, which is building that manifest URL from the very same server-side
// function, confirms it a moment later without moving anything. See
// videoNeedsPlaybackToken in lib/playback-session.ts.
//
// AND IT IS THE ONE CAPTURE POINT for playback quality (item 4). Because all
// three surfaces run this lifecycle, instrumenting it here instruments every one
// of them — see lib/use-playback-qoe.ts. Telemetry is fire-and-forget and never
// on a playback path.

// How many hls.js-recommended recoveries (network → startLoad, media →
// recoverMediaError) to attempt after the manifest parsed before giving up on
// the playlist entirely. What "giving up" lands on is the surface's business:
// VOD still has a progressive original, live and federated streams do not.
const MAX_RECOVERIES = 2;
// A mirror may hang without a fatal engine error; bound each HLS origin's wait.
const HLS_SOURCE_WAIT_MS = 8_000;
// Every load on a verified route. A tampered block is never delivered, but the
// verifying library does not fail fast either: the load ends in a timeout at
// the first-byte limit. So that limit is short, and nothing retries — hls.js's
// retries would only repeat the wait before authoritative HLS takes over.
const VERIFIED_LOAD_POLICY = {
  default: { maxTimeToFirstByteMs: 4_000, maxLoadTimeMs: 30_000, timeoutRetry: null, errorRetry: null },
};

const NO_ENGINES: readonly EngineId[] = [];

interface AudioTrackOption { value: string; label: string }
interface AudioChoices {
  scope: object;
  tracks: AudioTrackOption[];
  current: string;
  select: (value: string) => void;
}
interface NativeAudioTrack { label: string; language: string; enabled: boolean }
type NativeAudioTrackList = Partial<EventTarget> & ArrayLike<NativeAudioTrack>;
const ignoreAudioSelection = () => {};

/**
 * Advances past a verified route the browser cannot play through hls.js at all
 * (no MSE): with its native URL withheld, staying there would reach the
 * progressive file before authoritative HLS.
 */
function playableRoute(index: number, tuning: EngineTuning): number {
  const verified = index ? tuning.hlsFallbacks?.[index - 1]?.verified : tuning.verified;
  const hasNext = index < (tuning.hlsFallbacks?.length ?? 0);
  return verified && hasNext && !probeSupport().mseSupported ? index + 1 : index;
}

export interface PlaybackDelivery {
  /** "ipfs" is the proxied copy (ipfs_hls_url); "ipfs-verified" the hash-checked one. */
  source: "ipfs" | "ipfs-verified" | "hls" | "original" | null;
  /** The proxied copy is served from this page's origin (not another gateway). */
  servedHere?: boolean;
  /**
   * Verified IPFS was chosen for this video: "fetching" until its first fragment
   * is buffered, "failed" once playback fell back to the regular stream.
   */
  verified?: "fetching" | "playing" | "failed";
  available: boolean;
  select: (source: "server" | "ipfs") => void;
}

/**
 * The narrow contract every playback surface codes against — the bespoke shell
 * (components/player/VideoPlayer.tsx) imports no hls.js type or value, only
 * this. An engine swap is a change to this file and nothing above it.
 */
export interface HlsPlayback {
  /** The engine actually playing, or null when nothing here can play this. */
  mode: EngineId | null;
  /** src for the media element; undefined while hls.js owns it via MSE. */
  src: string | undefined;
  /** Selected source before redirects, including HLS managed through MSE. */
  sourceUrl?: string;
  /** hls.js has buffered a fragment from the current route (the source in use). */
  fragmentBuffered?: boolean;
  delivery?: PlaybackDelivery;
  /** Preserve media state before an explicit same-video source switch. */
  rememberState?: () => void;
  /** Quality menu entries (Auto + one per height); [] when nothing is selectable. */
  levels: LevelOption[];
  /** The user's selection (AUTO_QUALITY = adaptive). Drives the menu's checked entry. */
  currentQuality: QualitySelection;
  /** Pixel height of the rung actually playing (from LEVEL_SWITCHED); null until known. */
  activeHeight: number | null;
  /** True while a manual rung switch has been requested but not yet confirmed. */
  pending: boolean;
  setQuality: (quality: QualitySelection) => void;
  /** Actual selectable engine/browser tracks; empty when no capability is exposed. */
  audioTracks: AudioTrackOption[];
  currentAudioTrack: string;
  setAudioTrack: (value: string) => void;
  /**
   * True once NOTHING left here can play this video: every candidate engine
   * dropped out (hls.js fatal after bounded recovery, then the media element
   * itself erroring on the progressive/native source). A32/A33 measured the
   * alternative — a total object-store outage rendered a dead `0:00/0:00` with
   * no message anywhere in the DOM, because the last engine's failure was never
   * recorded. `false` while a session is still suspended: that is a wait, not a
   * failure.
   */
  failed: boolean;
  /**
   * Re-arm every engine for this key and start the selection over. The store
   * coming back is the case this exists for — the viewer should not have to
   * reload the page to find out.
   */
  retry: () => void;
  /**
   * The CMAF tree's DASH manifest, when the session advertised one.
   * INFORMATIONAL: nothing plays it and it must not influence engine selection —
   * there is no DASH engine yet (item 3c). It is surfaced so the second engine,
   * when it lands, finds the manifest already in hand.
   */
  dashUrl: string | null;
  /** The live hls.js engine's stats slice (levels/bandwidth), or null when hls.js is not the engine. */
  statsEngine?: () => StatsEngine | null;
}

/**
 * Live playback. `failed` is narrowed here: a live surface must additionally
 * wait out the session it opens, so the shared flag is recomputed against the
 * session state rather than inherited.
 */
export type LivePlayback = HlsPlayback;

/**
 * Federated playback. Narrower on purpose: the remote watch surface renders a
 * raw `<video controls>` with no quality menu, so exposing menu entries it
 * cannot render would be a control that controls nothing.
 */
export type RemotePlayback = Pick<HlsPlayback, "mode" | "src">;

/**
 * Marks ONE route as read by content address from the site's own /ipfs/
 * gateway through lib/ipfs-verified-loader, which hash-checks every block.
 * `origin` is the page's bare origin. Such a route is hls.js-only: its native
 * URL is dropped (the media element cannot verify anything), any decline or
 * fatal error moves to the next route at once, and it needs a next route that
 * is authoritative HLS.
 */
interface VerifiedRoute { origin: string }

/** The per-surface hls.js tuning. Everything absent here is shared, by design. */
interface HlsFallback extends Pick<EngineSources, "hlsJs" | "nativeHls"> {
  authToken?: string | null;
  bandwidth: "measured" | "seeded" | "engine";
  verified?: VerifiedRoute;
}
interface PlaybackResume {
  key: string; time: number; paused: boolean; rate: number; volume: number; muted: boolean;
  restoreTransport: boolean;
}

interface EngineTuning {
  /** Ordered alternate HLS origins, tried before the progressive file. */
  hlsFallbacks?: HlsFallback[];
  /** Seek position to open at; null/undefined leaves hls.js at its own default. */
  startPosition?: number | null;
  /** Seconds of played media hls.js may retain in MSE. */
  backBufferLength: number;
  /** Set false to keep hls.js off the LL-HLS path; omit for its own default. */
  lowLatencyMode?: boolean;
  /** Bearer token for every hls.js request (a password-protected video). Secret. */
  authToken?: string | null;
  /**
   * How this path's ABR cold start is seeded and measured:
   * - "measured" — reuse the throughput remembered from the last watch on this
   *   path and remember this one. Only the authoritative server path qualifies.
   * - "seeded"   — open on the balanced default and remember nothing. A path
   *   with different characteristics (an IPFS gateway mirror) must neither read
   *   from nor write to the server measurement.
   * - "engine"   — leave hls.js's own conservative default alone. The honest
   *   answer for a path nothing has ever measured (live, a foreign origin).
   */
  bandwidth: "measured" | "seeded" | "engine";
  /** The primary route reads through the verified loaders (see VerifiedRoute). */
  verified?: VerifiedRoute;
  /**
   * Hold everything: pick no engine, load nothing, report `mode` null. Set while
   * a playback session that the player cannot start without is still in flight —
   * one that will carry a media credential — because starting on the detail's URL
   * and swapping to the session's a moment later would restart a loading media
   * element for no reason. A session with nothing the player needs is NOT waited
   * for: that wait sat on the critical path of every play and bought nothing.
   * It is NOT a failure — a live surface must not read it as one.
   */
  suspended?: boolean;
  /**
   * The session this playback belongs to, when there is one. Used for exactly
   * two things here: quality telemetry keys on it (null ⇒ this playback is not
   * measured), and its `dash_url` is passed through unplayed.
   */
  session?: PlaybackSession | null;
}

/**
 * usePlaybackEngine is the whole lifecycle: probe the browser, ask each engine
 * whether it can play these sources, drive the winner, and walk the list forward
 * when one drops out. `key` is the identity of the thing being played (a video
 * or stream id) — a change to it decides afresh, so a video that failed here
 * never poisons the next one.
 */
export function usePlaybackEngine(
  videoRef: RefObject<HTMLVideoElement | null>,
  subjectKey: string,
  sources: EngineSources,
  tuning: EngineTuning,
): HlsPlayback {
  const sourceKey = JSON.stringify([subjectKey, sources.hlsJs, sources.nativeHls, tuning.verified?.origin,
    tuning.hlsFallbacks?.map(({ hlsJs, nativeHls, verified }) => [hlsJs, nativeHls, verified?.origin])]);
  const [route, setRoute] = useState({ key: sourceKey, index: 0 });
  const routeIndex = playableRoute(route.key === sourceKey ? route.index : 0, tuning);
  const [attempt, setAttempt] = useState(0);
  const key = `${sourceKey}:${routeIndex}:${attempt}`;
  const fallbackCount = tuning.hlsFallbacks?.length ?? 0;
  const fallback = tuning.hlsFallbacks?.[routeIndex - 1];
  // A string, not the object: a caller re-rendering with an equal new object
  // must not tear the engine down.
  const flaggedOrigin = (routeIndex ? fallback?.verified : tuning.verified)?.origin;
  // A verified route needs an authoritative route after it. Without one it is
  // inert: it offers no HLS at all rather than reading /ipfs/ unverified.
  const verifiedOrigin = routeIndex < fallbackCount ? flaggedOrigin : undefined;
  const hlsJs = flaggedOrigin && !verifiedOrigin ? undefined : routeIndex ? fallback?.hlsJs : sources.hlsJs;
  const [resume, setResume] = useState<PlaybackResume | null>(null);
  const resumed = resume?.key === subjectKey ? resume : null;
  const restored = useRef<PlaybackResume | null>(null);
  // A native media fragment must not seek back to the original shared-link time
  // after loadedmetadata restores the position at which the prior source failed.
  const resumeUrl = (url: string | undefined) => url && resumed && (resumed.time > 0 || url.includes("#t="))
    ? `${url.split("#")[0]}#t=${resumed.time}` : url;
  // The native engine never receives a verified route's URL, whatever was passed.
  const nativeHls = flaggedOrigin ? undefined : resumeUrl(routeIndex ? fallback?.nativeHls : sources.nativeHls);
  const progressive = resumeUrl(sources.progressive);
  const {
    startPosition,
    backBufferLength,
    lowLatencyMode,
    authToken: primaryToken,
    bandwidth: primaryBandwidth,
    suspended = false,
    session = null,
  } = tuning;
  const authToken = fallback ? fallback.authToken : primaryToken;
  const bandwidth = fallback?.bandwidth ?? primaryBandwidth;
  const rememberState = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    const reset = el.readyState === 0 && el.currentTime === 0;
    const snapshot = { key: subjectKey,
      time: reset ? startPosition ?? 0 : el.currentTime,
      restoreTransport: el.readyState > 0 || el.currentTime > 0 || !el.paused, paused: el.paused,
      rate: el.playbackRate, volume: el.volume, muted: el.muted };
    // A second source may fail before restoring the first snapshot. Capture
    // before destroy(), and never replace that position/rate with load resets.
    setResume((previous) => reset && previous?.key === subjectKey
      ? { ...previous, volume: snapshot.volume, muted: snapshot.muted } : snapshot);
  }, [subjectKey, videoRef, startPosition]);

  const [levels, setLevels] = useState<LevelOption[]>([]);
  const [currentQuality, setCurrentQuality] = useState<QualitySelection>(AUTO_QUALITY);
  // The rendition a manual switch is heading to, until LEVEL_SWITCHED confirms
  // it; null when nothing is in flight (Auto/ABR or already settled).
  const [pendingQuality, setPendingQuality] = useState<QualityId | null>(null);
  // Pixel height of the rung the engine is actually playing (last LEVEL_SWITCHED).
  const [activeHeight, setActiveHeight] = useState<number | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const [audio, setAudio] = useState<AudioChoices | null>(null);
  const [bufferedKey, setBufferedKey] = useState<string | null>(null);

  // Engines that dropped out for THIS key. Keyed so navigating to another video
  // (or stream) starts from the full candidate list again.
  const [declined, setDeclined] = useState<{ key: string; engines: EngineId[] }>({
    key,
    engines: [],
  });
  const declineEngines = useCallback((forKey: string, ...ids: readonly EngineId[]) => {
    // Read before destroy()/resource selection clears the media element. A
    // capability decline alone must still try native HLS on the same origin —
    // except on a verified route, which offers hls.js alone.
    if (ids.includes("native-hls") || verifiedOrigin) {
      rememberState();
      if (routeIndex < fallbackCount) {
        setRoute({ key: sourceKey, index: routeIndex + 1 });
        return;
      }
    }
    setDeclined((prev) => {
      const base = prev.key === forKey ? prev.engines : [];
      const added = ids.filter((id) => !base.includes(id));
      if (added.length === 0) return prev;
      return { key: forKey, engines: [...base, ...added] };
    });
  }, [sourceKey, routeIndex, fallbackCount, verifiedOrigin, rememberState]);

  const retry = useCallback(() => {
    rememberState();
    const el = videoRef.current;
    // Drop the dead source so re-selecting the SAME engine re-runs the media
    // element's resource selection; without this the attribute is unchanged and
    // the element sits on its cached failure.
    if (el) el.removeAttribute("src");
    setAttempt((previous) => previous + 1);
    setRoute({ key: sourceKey, index: 0 });
    restored.current = null;
    setDeclined({ key, engines: [] });
  }, [key, sourceKey, videoRef, rememberState]);

  const candidates = useMemo(
    // Suspended: no candidates, so no engine is picked and nothing loads. The
    // list is rebuilt (and playback begins) the moment the session settles.
    () =>
      suspended
        ? NO_ENGINES
        : selectEngines({ hlsJs, nativeHls, progressive }, probeSupport()),
    [suspended, hlsJs, nativeHls, progressive],
  );
  const declinedHere = declined.key === key ? declined.engines : NO_ENGINES;
  const mode = useMemo(
    () => pickEngine(candidates, declinedHere),
    [candidates, declinedHere],
  );

  // The URL the winning engine was pointed at — the pre-redirect fallback for
  // "where did these bytes come from?". hls.js improves on it per fragment with
  // the post-redirect URL; a media element cannot, so for native/progressive this
  // is the answer.
  const activeSourceUrl =
    mode === "hls-js"
      ? hlsJs
      : mode === "native-hls"
        ? nativeHls
        : mode === "progressive"
          ? progressive
          : undefined;
  // Hide stale choices during the render that changes source, before effects run.
  const audioScope = useMemo(() => ({ key, mode, activeSourceUrl }), [key, mode, activeSourceUrl]);
  const currentAudio = audio?.scope === audioScope ? audio : null;
  const telemetry = usePlaybackQoE({
    videoRef,
    engine: mode,
    session,
    sourceUrl: activeSourceUrl,
  });

  useEffect(() => {
    if (mode !== "hls-js" || !hlsJs) return; // the other engines play via <video src>.
    const el = videoRef.current;
    if (!el) return;
    let disposed = false;
    setLevels([]);
    setCurrentQuality(AUTO_QUALITY);
    setPendingQuality(null);
    setActiveHeight(null);
    setAudio(null);
    // Shuts the verified node down when this engine goes: destroyed, fallen back
    // off the verified route, or replaced by a source change.
    let stopVerified: (() => Promise<void>) | undefined;
    // Dynamic import: the hls.js chunk loads only once this engine has won
    // selection — never for native, progressive, or unplayable sources. The
    // verified loader likewise loads only for a verified route.
    void Promise.all([
      import("hls.js"),
      verifiedOrigin ? import("@/lib/ipfs-verified-loader") : undefined,
    ])
      .then(([{ default: HlsClass }, verifiedLoader]) => {
        if (disposed) return;
        if (!HlsClass.isSupported()) {
          // Capability negotiation, second half. hls.js itself is the authority
          // on whether it can run here, and only it can answer. A "no" declines
          // THIS engine and nothing else, so the next candidate takes over —
          // which on an MSE-partial Apple browser is native HLS, the whole
          // reason this is a decline and not a failure.
          declineEngines(key, "hls-js");
          return;
        }
        // Throws on an origin that is not bare: caught below, which falls back.
        const loaders = verifiedLoader && verifiedOrigin
          ? verifiedLoader.makeVerifiedLoaders({ origin: verifiedOrigin }) : undefined;
        stopVerified = loaders?.stop;
        const hls = new HlsClass({
          ...(resumed ? { startPosition: resumed.time } : typeof startPosition === "number" ? { startPosition } : {}),
          // Keep long watches and autoplay sessions from retaining every played
          // fragment in MSE. Every surface gets this; a federated watch used to
          // get none of it.
          backBufferLength,
          // Forward-buffer headroom against a jittery origin. hls.js's 30s
          // default is a FLOOR, not a ceiling — getMaxBufferLength() takes the
          // LARGER of it and the seconds maxBufferSize buys at the playing
          // rung's bitrate — so it only ever binds at the top of a ladder, which
          // is exactly where a stall hurts most: at 16 Mbps the default 60 MB
          // budget is worth 30s and the floor adds nothing. Raising the floor to
          // 60s doubles the runway there and changes nothing at ordinary
          // bitrates, where the size-derived value already wins. maxBufferSize
          // and maxMaxBufferLength are deliberately untouched, so the MEMORY
          // ceiling is exactly what it was.
          maxBufferLength: 60,
          // Do not download/decode a rendition the rendered player cannot use,
          // and step down when decoding cannot keep up with the selected rung.
          capLevelToPlayerSize: true,
          capLevelOnFPSDrop: true,
          // Stall detection, tightened. hls.js's defaults give a fragment 10s to
          // produce its first byte and 120s to finish — patient enough that a
          // half-open connection to a struggling origin looks, to the viewer,
          // exactly like a player that has hung. 5s/30s is still far longer than
          // any healthy fragment takes and hands the stall to the retry ladder
          // (and, through it, to ABR) while the viewer is still watching.
          //
          // The retry sub-objects are hls.js 1.6.16's own fragLoadPolicy
          // defaults, copied VERBATIM and on purpose: mergeConfig() merges the
          // top level of the config shallowly, so naming fragLoadPolicy at all
          // replaces the whole LoadPolicy. Omitting these would silently drop
          // the 4 timeout retries and 6 error retries every fragment gets today.
          fragLoadPolicy: {
            default: {
              maxTimeToFirstByteMs: 5_000,
              maxLoadTimeMs: 30_000,
              timeoutRetry: { maxNumRetry: 4, retryDelayMs: 0, maxRetryDelayMs: 0 },
              errorRetry: { maxNumRetry: 6, retryDelayMs: 1_000, maxRetryDelayMs: 8_000 },
            },
          },
          ...(lowLatencyMode === undefined ? {} : { lowLatencyMode }),
          ...(bandwidth === "measured"
            ? { abrEwmaDefaultEstimate: readStoredBandwidthEstimate() }
            : bandwidth === "seeded"
              ? { abrEwmaDefaultEstimate: HLS_ABR_DEFAULT_ESTIMATE }
              : {}),
          // Credential a password-protected video's HLS requests with the Bearer
          // playback token, so master + variants + segments are all credentialed.
          ...(authToken
            ? {
                xhrSetup: (xhr: XMLHttpRequest) => {
                  xhr.setRequestHeader("Authorization", `Bearer ${authToken}`);
                },
              }
            : {}),
          ...(loaders
            ? {
                fLoader: loaders.fLoader,
                pLoader: loaders.pLoader,
                fragLoadPolicy: VERIFIED_LOAD_POLICY,
                playlistLoadPolicy: VERIFIED_LOAD_POLICY,
                manifestLoadPolicy: VERIFIED_LOAD_POLICY,
              }
            : {}),
        });
        hlsRef.current = hls;
        let parsed = false;
        let recoveries = 0;
        // The codec family the quality menu is currently built from. With a
        // multi-codec master (same ladder in H.264 + HEVC + AV1) the menu must
        // list only the family hls.js is actually playing, or a manual pick can
        // force a cross-codec switch ABR would never make (see buildLevelMenu);
        // single-codec masters never change it, so their menu is built once.
        let menuCodecSet: string | undefined;
        // The playlist itself is unplayable: drop EVERY HLS engine at once. The
        // evidence is about the stream, not about one engine — and retrying a
        // broken master through native HLS would be worse than useless on the
        // Chromium builds whose canPlayType claims HLS they cannot play.
        const giveUpOnHls = () => {
          declineEngines(key, ...HLS_ENGINES);
          hls.destroy();
          hlsRef.current = null;
        };
        const syncAudio = () => {
          if (disposed || hlsRef.current !== hls) return;
          const sourceTracks = (hls.audioTracks ?? []).slice();
          const tracks = sourceTracks.map((track, index) => ({
            value: `hlsjs:audio:${index}`,
            label: track.name || track.lang || `Audio ${index + 1}`,
          }));
          setAudio({ scope: audioScope, tracks, current: tracks[hls.audioTrack]?.value ?? "",
            select: (value) => {
              const index = tracks.findIndex((track) => track.value === value);
              // A menu can outlive a rendition-group update or engine teardown.
              if (disposed || hlsRef.current !== hls || index < 0 ||
                  hls.audioTracks[index] !== sourceTracks[index]) return;
              hls.audioTrack = index;
              syncAudio();
            },
          });
        };
        hls.on(HlsClass.Events.AUDIO_TRACKS_UPDATED, syncAudio);
        hls.on(HlsClass.Events.AUDIO_TRACK_SWITCHING, syncAudio);
        hls.on(HlsClass.Events.AUDIO_TRACK_SWITCHED, syncAudio);
        hls.on(HlsClass.Events.MANIFEST_PARSED, () => {
          parsed = true;
          syncAudio();
          // The rung hls.js is about to start on names the codec family it has
          // chosen: firstAutoLevel is ABR's own opening pick (we set no
          // startLevel, so that IS the start level). It can be -1 before ABR has
          // decided, which leaves menuCodecSet undefined — buildLevelMenu's
          // unknown-family path — and LEVEL_SWITCHED below corrects the menu if
          // the engine settles in another family.
          menuCodecSet = hls.levels[hls.firstAutoLevel]?.codecSet;
          setLevels(buildLevelMenu(hls.levels, menuCodecSet));
          // The metered-network policy speaks HEIGHTS; the engine caps by level
          // index, so translate here — the menu and the cap must not disagree
          // about what "720p" means. This is a policy about the VIEWER's
          // connection, not about the path, so every surface gets it.
          const heightCap = autoHeightCapForNetwork(browserNetworkInformation());
          const capIndex =
            heightCap === null ? null : levelIndexForHeightCap(hls.levels, heightCap);
          if (capIndex !== null) hls.autoLevelCapping = capIndex;
        });
        if (bandwidth === "measured") {
          hls.on(HlsClass.Events.FRAG_BUFFERED, () => {
            storeBandwidthEstimate(hls.bandwidthEstimate);
          });
        }
        // Where the bytes actually came from. FRAG_LOADED (not FRAG_BUFFERED) is
        // the event that carries the loader, and the loader is the only place the
        // FINAL url — after a 307 to a CDN or a presigned object store — is
        // visible at all. The client reports that origin and the SERVER decides
        // what it means; this file never names a delivery source.
        hls.on(HlsClass.Events.FRAG_BUFFERED, () => {
          if (!disposed) setBufferedKey(key);
        });
        hls.on(HlsClass.Events.FRAG_LOADED, (_event, data) => {
          telemetry.observeFetch(finalFetchUrl(data?.networkDetails) ?? data?.frag?.url);
        });
        // Every effective rung switch (ABR on Auto, or a confirmed manual pick):
        // record the active height for the "Auto (720p)" readout, and clear the
        // pending flag once the switch reaches the requested rung.
        hls.on(HlsClass.Events.LEVEL_SWITCHED, (_event, data) => {
          const level = hls.levels[data.level];
          const switched = qualityIdOfLevel(level);
          setActiveHeight(switched?.height ?? null);
          // The rung in play, for telemetry. The FIRST one is the opening pick
          // and is reported on playback.start, not as a switch — the reporter
          // owns that distinction.
          telemetry.reportRendition(switched?.height ?? null);
          // Follow the engine's codec choice: only when the effective rung has
          // left the family the menu was built from (possible on a multi-codec
          // master) is the menu rebuilt, inside the new family.
          if (level && level.codecSet !== menuCodecSet) {
            menuCodecSet = level.codecSet;
            setLevels(buildLevelMenu(hls.levels, menuCodecSet));
          }
          // A pending pick is confirmed by the engine landing on that RENDITION,
          // not on some particular index: two levels can be the same rung.
          setPendingQuality((p) => (p === null || sameQuality(switched, p) ? null : p));
        });
        hls.on(HlsClass.Events.ERROR, (_event, data) => {
          // On a verified route a failed load is a failed verification (or a
          // timeout, which is how a tampered block ends). hls.js answers it
          // NON-fatally, by switching rendition and reading IPFS again; any
          // such error leaves the route instead, once. Media/parse errors are
          // about bytes that passed verification and keep the normal ladder.
          const verifiedLoadFailed = Boolean(loaders) && data.type === HlsClass.ErrorTypes.NETWORK_ERROR;
          if (verifiedLoadFailed && hlsRef.current !== hls) return;
          if (disposed || (!data.fatal && !verifiedLoadFailed)) return;
          // Every fatal error is a quality event, including the ones the ladder
          // below recovers from: playback stopped, whether or not it resumed.
          // Non-fatal errors are not reported — hls.js emits them constantly and
          // they say nothing about what the viewer saw.
          telemetry.reportError(hlsErrorClass(data.type, data.details));
          // Fatal before the manifest parsed (e.g. the playlist 404s despite the
          // detail advertising it) — or recovery exhausted.
          if (!parsed || recoveries >= MAX_RECOVERIES || verifiedLoadFailed) {
            giveUpOnHls();
            return;
          }
          recoveries += 1;
          if (data.type === HlsClass.ErrorTypes.NETWORK_ERROR) {
            hls.startLoad();
          } else if (data.type === HlsClass.ErrorTypes.MEDIA_ERROR) {
            hls.recoverMediaError();
          } else {
            giveUpOnHls();
          }
        });
        hls.loadSource(hlsJs);
        hls.attachMedia(el);
      })
      .catch(() => {
        // The chunk itself would not load. That says nothing about whether this
        // browser plays HLS natively, and we only get here on a browser that
        // reported MSE — so treat it as the playlist being out of reach rather
        // than promoting a native path we have no evidence for.
        if (!disposed) declineEngines(key, ...HLS_ENGINES);
      });
    return () => {
      disposed = true;
      hlsRef.current?.destroy();
      hlsRef.current = null;
      stopVerified?.().catch(() => {});
    };
  }, [
    mode,
    key,
    hlsJs,
    verifiedOrigin,
    videoRef,
    startPosition,
    resumed,
    backBufferLength,
    lowLatencyMode,
    authToken,
    bandwidth,
    declineEngines,
    telemetry,
    audioScope,
  ]);

  const activeSrc =
    mode === "native-hls" ? nativeHls : mode === "progressive" ? progressive : undefined;
  // Candidates existed and every one of them dropped out. Suspended is not
  // failure: there the list is empty on purpose.
  const failed = !suspended && candidates.length > 0 && mode === null;
  // When every engine has been declined the element keeps pointing at the
  // progressive original — the last resort selection would have reached, and the
  // only source worth leaving on a media element that has stopped. Yanking the
  // src as well would leave a <video> with no attribute at all: nothing to
  // inspect, nothing to reload, and a DOM that says the player was never pointed
  // anywhere. A source with NO progressive original (a federated m3u8) keeps the
  // old contract and reports nothing, because there is no file to point at.
  // Derived, not remembered, so it cannot outlive its own video.
  const src = activeSrc ?? (failed ? progressive : undefined);

  useEffect(() => {
    if ((mode !== "native-hls" && mode !== "progressive") || !activeSourceUrl) return;
    const el = videoRef.current as (HTMLVideoElement & { audioTracks?: NativeAudioTrackList }) | null;
    if (!el) return;
    let disposed = false;
    let observed: NativeAudioTrackList | undefined;
    const events = ["change", "addtrack", "removetrack"];
    const expectedSource = new URL(activeSourceUrl, window.location.href).href.split("#")[0];
    const isCurrentSource = () => el.currentSrc.split("#")[0] === expectedSource;
    const clearAudio = () => setAudio(null);
    const syncAudio = () => {
      if (disposed) return;
      const list = el.audioTracks;
      if (list !== observed) {
        for (const event of events) observed?.removeEventListener?.(event, syncAudio);
        observed = list;
        for (const event of events) observed?.addEventListener?.(event, syncAudio);
      }
      // The element may still expose the previous source's tracks while loading.
      if (!list || !isCurrentSource()) { clearAudio(); return; }
      const sourceTracks = Array.from(list);
      const tracks = sourceTracks.map((track, index) => ({
        value: `native:audio:${index}`,
        label: track.label || track.language || `Audio ${index + 1}`,
      }));
      setAudio({ scope: audioScope, tracks,
        current: tracks[sourceTracks.findIndex((track) => track.enabled)]?.value ?? "",
        select: (value) => {
          const index = tracks.findIndex((track) => track.value === value);
          const target = sourceTracks[index];
          const available = Array.from(el.audioTracks ?? []);
          if (disposed || !isCurrentSource() || !target || !available.includes(target)) return;
          target.enabled = true;
          for (const track of available) if (track !== target) track.enabled = false;
          syncAudio();
        },
      });
    };
    syncAudio();
    el.addEventListener("loadedmetadata", syncAudio);
    el.addEventListener("emptied", clearAudio);
    return () => {
      disposed = true;
      for (const event of events) observed?.removeEventListener?.(event, syncAudio);
      el.removeEventListener("loadedmetadata", syncAudio);
      el.removeEventListener("emptied", clearAudio);
    };
  }, [mode, activeSourceUrl, audioScope, videoRef]);

  // The engines that play through the media element itself (native HLS and the
  // progressive original) have no error channel of their own — hls.js reports
  // its fatal errors, but a plain <video src> only fires `error`. Without this
  // the last engine could fail and nothing would record it, which is exactly how
  // an object-store outage rendered a player that looked like it was working.
  useEffect(() => {
    if ((mode !== "progressive" && mode !== "native-hls") || !src) return;
    const el = videoRef.current;
    if (!el) return;
    const failedHere = mode;
    const onError = () => declineEngines(key, failedHere);
    el.addEventListener("error", onError);
    // React commits `src` as a prop, so the browser starts loading BEFORE this
    // effect runs: a source that fails instantly (a refused connection, an
    // offline device) has already fired `error` by the time we are listening.
    // Catch that up — but only when the failure is THIS engine's source, or the
    // hls.js attempt's leftover error would decline the fallback untried.
    const resolved = typeof window === "undefined" ? src : new URL(src, window.location.href).href;
    if (el.error && el.currentSrc === resolved) onError();
    return () => el.removeEventListener("error", onError);
  }, [mode, src, key, videoRef, declineEngines]);

  useEffect(() => {
    const el = videoRef.current;
    // React commits the direct src before the previous HLS effect cleans up.
    // hls.js may detach its child <source> and remove that newly committed src,
    // leaving an empty player. Reconcile after teardown, without reloading an
    // already-correct source or touching the blob owned by an active HLS engine.
    if (el && src && el.getAttribute("src") !== src) el.setAttribute("src", src);
  }, [src, key, videoRef]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el || fallbackCount === 0 || (mode !== "hls-js" && mode !== "native-hls")) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastTime = el.currentTime;
    const clear = () => { clearTimeout(timer); timer = undefined; };
    const arm = () => {
      // waiting/stalled often arrive together: repeated events cannot keep an
      // unresponsive gateway alive indefinitely by moving its deadline.
      if (timer === undefined) timer = setTimeout(() => declineEngines(key, ...HLS_ENGINES), HLS_SOURCE_WAIT_MS);
    };
    const waiting = () => { if (!el.paused) arm(); };
    const progress = () => {
      if (el.currentTime > lastTime) clear();
      lastTime = el.currentTime;
    };
    const metadata = () => { if (el.paused) clear(); };
    // Resource selection emits pause while load() resets the element. Until
    // metadata exists this is not evidence that a viewer paused usable media.
    const pause = () => { if (el.readyState > 0) clear(); };
    const events: Record<string, () => void> = {
      waiting, stalled: waiting, play: arm, playing: clear, loadeddata: clear,
      loadedmetadata: metadata, timeupdate: progress, pause,
    };
    arm();
    for (const [event, listener] of Object.entries(events)) el.addEventListener(event, listener);
    return () => {
      clear();
      for (const [event, listener] of Object.entries(events)) el.removeEventListener(event, listener);
    };
  }, [key, mode, fallbackCount, videoRef, declineEngines]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el || !resumed || !mode) return;
    const restore = () => {
      if (restored.current === resumed) return;
      restored.current = resumed;
      el.currentTime = Number.isFinite(el.duration) ? Math.min(resumed.time, el.duration) : resumed.time;
      el.playbackRate = resumed.rate;
      el.volume = resumed.volume;
      el.muted = resumed.muted;
      // Before metadata, paused is the browser default, not a viewer pause;
      // overriding it would cancel the shell's start-on-open on the new source.
      if (resumed.restoreTransport) {
        if (resumed.paused) el.pause();
        else void el.play()?.catch(() => {});
      }
    };
    el.addEventListener("loadedmetadata", restore);
    return () => el.removeEventListener("loadedmetadata", restore);
  }, [mode, activeSourceUrl, resumed, videoRef]);

  return {
    mode,
    src,
    sourceUrl: activeSourceUrl,
    fragmentBuffered: mode === "hls-js" && bufferedKey === key,
    rememberState,
    failed,
    retry,
    audioTracks: currentAudio?.tracks ?? [],
    currentAudioTrack: currentAudio?.current ?? "",
    setAudioTrack: currentAudio?.select ?? ignoreAudioSelection,
    // Only hls.js exposes controllable quality. Native HLS deliberately exposes
    // NO entries: there the browser owns variant selection outright, steered by
    // the SCORE attribute the backend emits on each variant, and nothing can
    // read which variant is playing or ask for another — so a QualityId has no
    // faithful implementation on that path. An empty list is the honest answer
    // and hides the menu (QualityMenu renders null); do NOT synthesize a list
    // from the manifest, it would render a control that cannot control anything.
    levels: mode === "hls-js" ? levels : [],
    currentQuality,
    activeHeight: mode === "hls-js" ? activeHeight : null,
    pending: pendingQuality !== null,
    // Advertised, never played — see HlsPlayback.dashUrl.
    dashUrl: session?.dash_url ?? null,
    statsEngine: () => hlsRef.current,
    setQuality: (quality: QualitySelection) => {
      const hls = hlsRef.current;
      if (!hls) return;
      // The one place a level index exists: minted from the selection, written
      // straight to the engine, never stored. A rung this level list no longer
      // offers resolves to null and is ignored rather than guessed at.
      const index = isAutoQuality(quality)
        ? HLS_AUTO_LEVEL
        : resolveLevelIndex(hls.levels, quality);
      if (index === null) return;
      // Smooth switch at the next fragment boundary (nextLevel), not a buffer
      // flush (currentLevel). Hold the pick pending until LEVEL_SWITCHED lands.
      hls.nextLevel = index;
      setCurrentQuality(quality);
      setPendingQuality(isAutoQuality(quality) ? null : quality);
    },
  };
}

// The client's own /instance answer first: it is the fresher one, since the root
// layout never re-renders on a client navigation and its seed keeps the tab's
// first-load answer. The seed covers a full page load, where the client fetch
// has not answered yet. Neither = unknown = off.
function initialLeaning(preferIpfs: boolean, seed: IpfsPlaybackSnapshot | null): boolean {
  if (!preferIpfs || typeof window === "undefined" || !probeSupport().mseSupported) return false;
  const instance = getInstanceIpfsPlaybackSnapshot() ?? seed;
  if (!instance?.referenceEnrolment) return false;
  return readIpfsVerifiedChoice() ?? instance.verifiedDefault;
}

function isSameOrigin(url: string): boolean {
  if (url.startsWith("/") && !url.startsWith("//")) return true;
  try {
    return typeof window !== "undefined" && new URL(url).origin === window.location.origin;
  } catch {
    return false;
  }
}

/**
 * useHlsPlayback plays a local VOD video: the HLS ladder the SESSION advertises,
 * the progressive /original file otherwise and as the last resort when the ladder
 * proves unplayable.
 *
 * The session is opened first and answers the manifest question (item 1). The
 * detail's `hls_url` is now only the fallback for a session that never arrived,
 * which is exactly how this played before sessions existed.
 */
export function useHlsPlayback(
  videoRef: RefObject<HTMLVideoElement | null>,
  video: { id: string; hls_url?: string; privacy?: string | null; ipfs?: { hls_cid?: string | null } | null },
  startAt: number | null,
  // Optional HLS master URL to stream from INSTEAD of the server one — used to
  // play a video from its IPFS gateway mirror (DR5). It only overrides the HLS
  // sources; a failed mirror first tries authoritative HLS, then /original.
  hlsMasterOverride?: string | null,
  // Optional video-scoped playback token for a password-protected video (CORE-17).
  // Through hls.js it rides as `Authorization: Bearer <pt>` on every request; a
  // media element cannot set a request header, so on the native-HLS and
  // progressive paths it is appended to the src as `?pt=`. A secret — never logged.
  playbackToken?: string | null,
  preferIpfs = false,
  suspended = false,
): HlsPlayback {
  // The session is authorized exactly like the media routes, so the unlock
  // token — when the viewer has one — is what opens a password video's session.
  const sessionState = usePlaybackSession("video", video.id, playbackToken);
  const master = sessionState.session?.authoritative_hls_url || playbackMasterUrl(sessionState, video.hls_url);
  const preference = useIPFSPreference(video.id, preferIpfs, Boolean(video.ipfs?.hls_cid), sessionState);
  const mirror = hlsMasterOverride || preference.url;
  // VERIFIED IPFS (opt-in, hls.js only): the session's own generation read by
  // content address from this site's /ipfs/ route through the hash-checking
  // loader, with authoritative HLS behind it. Watch page only, and never where
  // the proxied copy or an override already decides the source.
  const verifiedCopy = preferIpfs && !hlsMasterOverride && !preference.available
    ? parseIpfsVerified(sessionState.session) : null;
  // Whether this video starts on verified IPFS, FROZEN at its first client render:
  // the viewer's stored choice, then the admin default, then off — and only where
  // it could play at all (MSE, and an instance enrolling videos on its node). An
  // instance answer still unknown then counts as "off", so nothing that already
  // started is swapped when it lands. Only the viewer's own switch changes it.
  // Per video: the watch page is keyed by video id, so a new video remounts this.
  const seed = useIpfsPlaybackSeed();
  const [choice, setChoice] = useState(() => ({ id: video.id, leaning: initialLeaning(preferIpfs, seed), manual: null as boolean | null }));
  if (choice.id !== video.id) setChoice({ id: video.id, leaning: initialLeaning(preferIpfs, seed), manual: null });
  useEffect(() => primeInstanceFeatures(), []);
  const { leaning, manual } = choice.id === video.id ? choice : { leaning: false, manual: null };
  const decision = manual ?? leaning;
  const sessionSettled = sessionState.status !== "pending";
  // A session-scoped token, and ONLY where the server issued one. A public video
  // gets none, which is what keeps its bytes CDN-eligible; the session's token
  // supersedes the unlock token because the session id is signed into it, which
  // is what lets the beacon be attested.
  const token = sessionState.session?.playback_token ?? playbackToken;
  // Whether this play may begin before the session answers. Only a video whose
  // session can hand back a credential has to wait: everything else would be
  // waiting for an answer it already has (see videoNeedsPlaybackToken), and the
  // wait is on the critical path of EVERY play — up to PLAYBACK_SESSION_WAIT_MS
  // before hls.js is so much as imported.
  const needsToken = videoNeedsPlaybackToken(video, playbackToken);
  const hasHls = Boolean(master);
  const verifiedPath = decision && verifiedCopy && hasHls && typeof window !== "undefined"
    ? verifiedCopy.gatewayPath : null;
  const routeMirror = mirror || verifiedPath;
  // The `?pt=` token (a query param) is placed before the `#t=` media fragment.
  const fragment = startAt !== null ? `#t=${startAt}` : "";
  const playback = usePlaybackEngine(
    videoRef,
    video.id,
    {
      hlsJs: hasHls ? routeMirror || videoHlsMasterUrl(video.id, null, master) : undefined,
      nativeHls: hasHls
        ? (mirror || videoHlsMasterUrl(video.id, token, master)) + fragment
        : undefined,
      progressive: videoOriginalUrl(video.id, token) + fragment,
    },
    {
      startPosition: startAt,
      backBufferLength: 90,
      // No token on the IPFS gateway mirror: a public gateway needs none, and a
      // non-simple Authorization header would trip its CORS preflight. Password
      // videos are never IPFS-mirrored anyway.
      authToken: routeMirror ? null : token,
      bandwidth: routeMirror ? "seeded" : "measured",
      verified: verifiedPath ? { origin: window.location.origin } : undefined,
      hlsFallbacks: routeMirror && hasHls ? [{
        hlsJs: videoHlsMasterUrl(video.id, null, master),
        nativeHls: videoHlsMasterUrl(video.id, token, master) + fragment,
        authToken: token,
        bandwidth: "measured",
      }] : undefined,
      // Wait for the session rather than start on the detail's URL and swap —
      // but ONLY where the session has something the player cannot start
      // without. For a password video that is its token, which has to be in
      // hand before the first request (and, on native HLS, before the media
      // element is pointed anywhere at all). For every other video the session
      // re-states the manifest the detail already gave us, so waiting for it
      // bought nothing and cost the whole round trip.
      //
      // A session that lands after the engine started is handled the way any
      // other source change is: if it names a DIFFERENT master (a re-transcode
      // bumped the generation between the detail fetch and this POST) the
      // effect below tears the engine down and rebuilds it on the session's
      // URL — the session still decides what plays, it just no longer decides
      // WHEN. When it names the same master, which is the normal case, nothing
      // moves.
      suspended: suspended || (needsToken && sessionState.status === "pending") || (!hlsMasterOverride && preference.waiting)
        // A leaning viewer waits for the session (bounded) rather than start and swap.
        || (manual === null && leaning && !sessionSettled),
      session: sessionState.session,
    },
  );
  const { select: choose, available } = preference;
  const { retry, rememberState, sourceUrl, mode, fragmentBuffered } = playback;
  // Offered only while hls.js is the engine: native HLS never sees the option.
  const verifiedOffered = Boolean(verifiedCopy) && hasHls && mode === "hls-js";
  const select = useCallback((source: "server" | "ipfs") => {
    if (source === "ipfs" && !available && !verifiedOffered) return;
    if (source === "ipfs") retry(); else rememberState?.();
    if (verifiedOffered) {
      storeIpfsVerifiedChoice(source === "ipfs");
      setChoice((c) => ({ ...c, id: video.id, manual: source === "ipfs" }));
    } else {
      choose(source);
    }
  }, [available, verifiedOffered, video.id, retry, rememberState, choose]);
  const delivery = useMemo<PlaybackDelivery>(() => {
    const url = sourceUrl?.split("#")[0];
    const source = mode === "progressive" ? "original" : url
      ? url === mirror ? "ipfs" : url === verifiedPath ? "ipfs-verified" : "hls" : null;
    return {
      source,
      servedHere: Boolean(mirror) && isSameOrigin(mirror as string),
      verified: !verifiedPath || !verifiedOffered ? undefined
        : source === "ipfs-verified" ? fragmentBuffered ? "playing" : "fetching"
        : source === "hls" ? "failed" : undefined,
      available: Boolean(available) || verifiedOffered, select,
    };
  }, [mode, sourceUrl, mirror, verifiedPath, available, verifiedOffered, fragmentBuffered, select]);
  return { ...playback, delivery };
}

/**
 * useLivePlayback plays a live stream's HLS playlist. Unlike VOD there is no
 * progressive fallback — nothing to degrade to — so an unplayable feed surfaces
 * as `failed` and the watch surface says so instead of spinning a dead player.
 */
export function useLivePlayback(
  videoRef: RefObject<HTMLVideoElement | null>,
  streamId: string,
): LivePlayback {
  // Live's session half (item 7). A PRIVATE stream's session carries the only
  // revocable, expiring credential live has; a public one carries none and none
  // is sent. The API rewrites the rolling playlist's segment URIs to carry this
  // same `?pt=`, so it survives relative resolution on Safari's native HLS.
  const sessionState = usePlaybackSession("live", streamId);
  const token = sessionState.session?.playback_token ?? null;
  // The session advertises the playlist; the deterministic path stands in when
  // no session arrived, which is exactly what live played before.
  const master = liveHlsMasterUrl(streamId, token, sessionState.session?.hls_url);
  const playback = usePlaybackEngine(
    videoRef,
    streamId,
    { hlsJs: master, nativeHls: master },
    {
      suspended: sessionState.status === "pending",
      // Carries live_stream_id and no video_id, so nothing is measured yet — the
      // ingest endpoint has no live path (see qoeSubject). Passed anyway so the
      // day it does, this is already wired.
      session: sessionState.session,
      // hls.js cannot put the token in the URL for its own requests, so it rides
      // as a Bearer header there; the media element gets it as `?pt=` above.
      authToken: token,
      // Live playback needs a much shorter rewind window than VOD. Bounding it
      // prevents an open live tab from retaining the entire broadcast.
      backBufferLength: 30,
      // nginx-rtmp emits conventional HLS playlists (EXTINF segments), not
      // LL-HLS parts/server-control tags. Keep hls.js on its matching plain HLS
      // path until the media server actually publishes those LL tags.
      lowLatencyMode: false,
      // Nothing has ever measured the live edge; it is not the VOD path and must
      // not read or write the VOD measurement.
      bandwidth: "engine",
    },
  );
  // "No engine" is only a failure once something was actually attempted — while
  // the session is still in flight nothing has been tried yet, and reporting a
  // dead stream there would flash an error panel over every live open.
  return { ...playback, failed: sessionState.status !== "pending" && playback.mode === null };
}

/**
 * useRemotePlayback plays a federated video's origin stream_url: the HLS ladder
 * for an .m3u8, a plain media element for a direct file, and nothing at all when
 * the origin advertised nothing playable — the caller then keeps its "Watch on
 * <origin>" link as the honest path.
 */
export function useRemotePlayback(
  videoRef: RefObject<HTMLVideoElement | null>,
  video: { id: string; stream_url?: string },
): RemotePlayback {
  const { mode, src } = usePlaybackEngine(
    videoRef,
    video.id,
    remotePlaybackSources(video.stream_url),
    {
      backBufferLength: 90,
      // A foreign origin's path characteristics are its own; the server
      // measurement says nothing about it in either direction.
      bandwidth: "engine",
      // No session and no telemetry, deliberately: this instance neither brokers
      // nor delivers these bytes, so there is nothing here to broker and nothing
      // about ITS delivery to measure. There is no remote playback-session
      // endpoint to call.
      session: null,
    },
  );
  return { mode, src };
}
