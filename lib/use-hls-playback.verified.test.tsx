// @vitest-environment jsdom
// The viewer-facing switch for verified IPFS playback (useHlsPlayback). hls.js,
// the loader module and the API are mocked: no browser decode, MSE pipeline or
// IPFS node runs here. What is proven is which source the engine is handed,
// when, and what the watch page and the QoE beacon are told about it.
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api";
import type { PlaybackSession, QoEEventInput } from "@/lib/api/types";
import { IpfsPlaybackSeed, setInstanceIpfsPlaybackForTests } from "@/lib/instance-features";
import { flushPlaybackEvents, resetPlaybackQoEForTest } from "@/lib/playback-qoe";

import { useHlsPlayback } from "./use-playback-engine";

const hlsMock = vi.hoisted(() => ({
  instances: [] as Array<{
    config: Record<string, unknown>;
    source: string | null;
    destroyed: boolean;
    emit: (event: string, ...args: unknown[]) => void;
  }>,
}));
const loaderMock = vi.hoisted(() => ({ make: vi.fn(), stop: vi.fn(async () => {}) }));

vi.mock("hls.js", () => {
  class MockHls {
    static Events = {
      MANIFEST_PARSED: "manifestParsed",
      LEVEL_SWITCHED: "levelSwitched",
      FRAG_BUFFERED: "fragBuffered",
      FRAG_LOADED: "fragLoaded",
      AUDIO_TRACKS_UPDATED: "audioTracksUpdated",
      AUDIO_TRACK_SWITCHING: "audioTrackSwitching",
      AUDIO_TRACK_SWITCHED: "audioTrackSwitched",
      ERROR: "error",
    };
    static ErrorTypes = { NETWORK_ERROR: "networkError", MEDIA_ERROR: "mediaError" };
    static isSupported() {
      return true;
    }
    config: Record<string, unknown>;
    source: string | null = null;
    destroyed = false;
    levels: unknown[] = [];
    audioTracks: unknown[] = [];
    firstAutoLevel = -1;
    handlers: Record<string, Array<(...args: unknown[]) => void>> = {};
    constructor(config: Record<string, unknown> = {}) {
      this.config = config;
      hlsMock.instances.push(this);
    }
    on(event: string, handler: (...args: unknown[]) => void) {
      this.handlers[event] = [...(this.handlers[event] ?? []), handler];
    }
    emit(event: string, ...args: unknown[]) {
      for (const handler of this.handlers[event] ?? []) handler(event, ...args);
    }
    loadSource(source: string) {
      this.source = source;
    }
    attachMedia() {}
    startLoad() {}
    recoverMediaError() {}
    destroy() {
      this.destroyed = true;
    }
  }
  return { default: MockHls };
});

class FragmentLoader {}
class PlaylistLoader {}
vi.mock("@/lib/ipfs-verified-loader", () => ({ makeVerifiedLoaders: loaderMock.make }));

const CID = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";
const GATEWAY = `/ipfs/${CID}/master.m3u8`;
const VERIFIED = { root_cid: CID, path: "master.m3u8", gateway_path: GATEWAY };
const VIDEO = { id: "video-1", hls_url: "/master.m3u8" };
const KEY = "vidra.ipfs-verified";

let session: Partial<PlaybackSession>;
let beaconed: QoEEventInput[] = [];
// Set to hold the session open; resolve it with release().
let held: { release: () => void } | null = null;

const ENROLLED = { verifiedDefault: false, referenceEnrolment: true };

beforeEach(() => {
  hlsMock.instances.length = 0;
  localStorage.clear();
  setInstanceIpfsPlaybackForTests(ENROLLED);
  held = null;
  loaderMock.stop.mockClear();
  loaderMock.make.mockReset();
  loaderMock.make.mockImplementation(() => ({ fLoader: FragmentLoader, pLoader: PlaylistLoader, stop: loaderMock.stop }));
  Object.defineProperty(window, "MediaSource", { configurable: true, value: class MediaSource {} });
  session = {
    session_id: "22222222-2222-2222-2222-222222222222",
    packaging_format: "cmaf",
    hls_url: "/master.m3u8",
    authoritative_hls_url: "/current.m3u8",
    ipfs_verified: VERIFIED,
  };
  vi.spyOn(api, "createVideoPlaybackSession").mockImplementation((id: string) => {
    const answer = () => ({ video_id: id, ...session } as PlaybackSession);
    if (!held) return Promise.resolve(answer());
    return new Promise((resolve) => {
      held!.release = () => resolve(answer());
    });
  });
  beaconed = [];
  resetPlaybackQoEForTest();
  vi.spyOn(api, "postQoEEvents").mockImplementation((events) => {
    beaconed.push(...events);
    return Promise.resolve(undefined);
  });
});

afterEach(() => {
  cleanup();
  resetPlaybackQoEForTest();
  vi.restoreAllMocks();
  Reflect.deleteProperty(window, "MediaSource");
});

// `preferIpfs` is true on the watch page, the only surface with the control.
// The ref is created once per render tree: a new ref per render loops the engine.
function play(video: Parameters<typeof useHlsPlayback>[1] = VIDEO, wrapper?: (p: { children: ReactNode }) => ReactNode) {
  const ref = { current: document.createElement("video") };
  return { ref, ...renderHook(() => useHlsPlayback(ref, video, null, null, null, true), { wrapper }) };
}

const holdSession = () => {
  held = { release: () => {} };
};
const releaseSession = async () => {
  await act(async () => held?.release());
};
const authoritative = () => expect(hlsMock.instances.at(-1)?.source).toMatch(/\/current\.m3u8$/);
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

async function settled(result: { current: ReturnType<typeof useHlsPlayback> }) {
  await waitFor(() => expect(result.current.delivery?.available).toBe(true));
  await waitFor(() => expect(hlsMock.instances.length).toBeGreaterThan(0));
}

describe("choosing verified IPFS playback", () => {
  it("is off by default, but offered on hls.js when the session carries a verified copy", async () => {
    const { result } = play();
    await settled(result);
    authoritative();
    expect(result.current.delivery?.source).toBe("hls");
    expect(result.current.delivery?.verified).toBeUndefined();
    expect(loaderMock.make).not.toHaveBeenCalled();
  });

  it("is on when the instance makes it the default, with no token on the verified route", async () => {
    setInstanceIpfsPlaybackForTests({ verifiedDefault: true, referenceEnrolment: true });
    session.playback_token = "pt-session";
    const { result } = play();
    await settled(result);
    expect(hlsMock.instances).toHaveLength(1);
    expect(hlsMock.instances[0].source).toBe(GATEWAY);
    expect(hlsMock.instances[0].config.fLoader).toBe(FragmentLoader);
    expect(hlsMock.instances[0].config.xhrSetup).toBeUndefined();
    expect(loaderMock.make).toHaveBeenCalledWith({ origin: window.location.origin });
    expect(result.current.delivery?.source).toBe("ipfs-verified");
  });

  it("follows the viewer's stored choice over the instance default, both ways", async () => {
    setInstanceIpfsPlaybackForTests({ verifiedDefault: true, referenceEnrolment: true });
    localStorage.setItem(KEY, "0");
    const off = play();
    await settled(off.result);
    authoritative();
    cleanup();

    hlsMock.instances.length = 0;
    setInstanceIpfsPlaybackForTests(ENROLLED);
    localStorage.setItem(KEY, "1");
    const on = play();
    await settled(on.result);
    expect(hlsMock.instances[0].source).toBe(GATEWAY);
  });

  it("stores the viewer's choice when they switch, and stops the node on the way back", async () => {
    const { result } = play();
    await settled(result);
    act(() => result.current.delivery?.select("ipfs"));
    await waitFor(() => expect(hlsMock.instances.at(-1)?.source).toBe(GATEWAY));
    expect(localStorage.getItem(KEY)).toBe("1");
    expect(result.current.delivery?.source).toBe("ipfs-verified");
    act(() => result.current.delivery?.select("server"));
    await waitFor(authoritative);
    expect(localStorage.getItem(KEY)).toBe("0");
    expect(result.current.delivery?.source).toBe("hls");
    expect(loaderMock.stop).toHaveBeenCalled();
  });

  it("stops the node when the player unmounts", async () => {
    localStorage.setItem(KEY, "1");
    const { result, unmount } = play();
    await settled(result);
    await waitFor(() => expect(loaderMock.make).toHaveBeenCalled());
    unmount();
    expect(loaderMock.stop).toHaveBeenCalled();
  });

  it("never reaches the native engine: no option and the authoritative URL only", async () => {
    Reflect.deleteProperty(window, "MediaSource");
    vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("maybe");
    localStorage.setItem(KEY, "1");
    const { result } = play();
    await waitFor(() => expect(result.current.mode).toBe("native-hls"));
    await waitFor(() => expect(result.current.src).toMatch(/\/current\.m3u8/));
    expect(result.current.src).not.toContain("/ipfs/");
    expect(result.current.delivery?.available).toBe(false);
    expect(loaderMock.make).not.toHaveBeenCalled();
  });

  it("plays exactly as before against a core that sends no verified copy", async () => {
    delete session.ipfs_verified;
    setInstanceIpfsPlaybackForTests({ verifiedDefault: false, referenceEnrolment: false });
    localStorage.setItem(KEY, "1");
    const { result } = play();
    await waitFor(() => expect(hlsMock.instances.length).toBeGreaterThan(0));
    await waitFor(authoritative);
    expect(result.current.delivery?.available).toBe(false);
    expect(result.current.delivery?.source).toBe("hls");
    expect(loaderMock.make).not.toHaveBeenCalled();
  });

  it("leaves a session that offers the proxied copy exactly as it was", async () => {
    const mirror = "https://gateway.example/ipfs/root/master.m3u8";
    session.ipfs_hls_url = mirror;
    localStorage.setItem(KEY, "1");
    const { result } = play({ ...VIDEO, ipfs: { hls_cid: "root" } });
    await waitFor(() => expect(hlsMock.instances.at(-1)?.source).toBe(mirror));
    expect(result.current.delivery?.source).toBe("ipfs");
    expect(result.current.delivery?.servedHere).toBe(false);
    expect(loaderMock.make).not.toHaveBeenCalled();
  });

  it("marks a proxied copy on this site's own origin as served here", async () => {
    session.ipfs_hls_url = `${window.location.origin}/ipfs/root/master.m3u8`;
    const { result } = play({ ...VIDEO, ipfs: { hls_cid: "root" } });
    await waitFor(() => expect(result.current.delivery?.source).toBe("ipfs"));
    expect(result.current.delivery?.servedHere).toBe(true);
  });
});

describe("waiting for the session", () => {
  it("constructs no hls.js instance before the session answers when leaning", async () => {
    localStorage.setItem(KEY, "1");
    holdSession();
    play();
    await tick();
    expect(hlsMock.instances).toHaveLength(0);
    await releaseSession();
    await waitFor(() => expect(hlsMock.instances).toHaveLength(1));
    expect(hlsMock.instances[0].source).toBe(GATEWAY);
  });

  it("does not wait without MSE", async () => {
    Reflect.deleteProperty(window, "MediaSource");
    vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("maybe");
    localStorage.setItem(KEY, "1");
    holdSession();
    const { result } = play();
    await waitFor(() => expect(result.current.mode).toBe("native-hls"));
  });

  it.each([
    ["off", { verifiedDefault: true, referenceEnrolment: false }],
    ["unknown", null],
  ])("does not wait when enrolment is %s", async (_label, instance) => {
    setInstanceIpfsPlaybackForTests(instance);
    localStorage.setItem(KEY, "1");
    holdSession();
    play();
    await waitFor(() => expect(hlsMock.instances).toHaveLength(1));
    expect(hlsMock.instances[0].source).not.toContain("/ipfs/");
  });

  it("never swaps a running engine when the instance answer lands late", async () => {
    setInstanceIpfsPlaybackForTests(null);
    // The session re-states the detail's master, so its landing alone moves nothing.
    delete session.authoritative_hls_url;
    holdSession();
    const { result } = play();
    await waitFor(() => expect(hlsMock.instances).toHaveLength(1));
    const running = hlsMock.instances[0];
    act(() => setInstanceIpfsPlaybackForTests({ verifiedDefault: true, referenceEnrolment: true }));
    await releaseSession();
    await tick();
    expect(hlsMock.instances).toHaveLength(1);
    expect(running.destroyed).toBe(false);
    expect(running.source).not.toContain("/ipfs/");
    expect(result.current.delivery?.source).toBe("hls");
  });
});

// A full page load: the client fetch has not answered at the player's first
// render, so only the root layout's server snapshot (the seed) can say anything.
describe("a full page load", () => {
  const seeded = (verified_default: boolean, reference_enrolment: boolean | null) => {
    const value = reference_enrolment === null ? null : { verified_default, reference_enrolment, holdback_days: 7 };
    return function Seeded({ children }: { children: ReactNode }) {
      return <IpfsPlaybackSeed value={value}>{children}</IpfsPlaybackSeed>;
    };
  };

  beforeEach(() => setInstanceIpfsPlaybackForTests(null));

  it.each([
    ["enrolment on and the stored choice on", false, "1"],
    ["the admin default on and no stored choice", true, null],
  ])("waits for the session and starts verified with %s", async (_label, verifiedDefault, stored) => {
    if (stored) localStorage.setItem(KEY, stored);
    holdSession();
    play(VIDEO, seeded(verifiedDefault, true));
    await tick();
    expect(hlsMock.instances).toHaveLength(0);
    await releaseSession();
    await waitFor(() => expect(hlsMock.instances).toHaveLength(1));
    expect(hlsMock.instances[0].source).toBe(GATEWAY);
  });

  it("prefers the client's own /instance answer when it disagrees with the seed", async () => {
    // The layout never re-renders on a client navigation, so its seed can be stale:
    // here the admin has since turned the default off.
    setInstanceIpfsPlaybackForTests({ verifiedDefault: false, referenceEnrolment: true });
    holdSession();
    play(VIDEO, seeded(true, true));
    await waitFor(() => expect(hlsMock.instances).toHaveLength(1));
    expect(hlsMock.instances[0].source).not.toContain("/ipfs/");
  });

  it("does not wait, or start verified, with no server snapshot", async () => {
    localStorage.setItem(KEY, "1");
    holdSession();
    play(VIDEO, seeded(true, null));
    await waitFor(() => expect(hlsMock.instances).toHaveLength(1));
    expect(hlsMock.instances[0].source).not.toContain("/ipfs/");
  });
});

describe("falling back from verified IPFS playback", () => {
  beforeEach(() => localStorage.setItem(KEY, "1"));

  it("reads as fetching until the first verified fragment is buffered", async () => {
    const { result } = play();
    await settled(result);
    expect(result.current.delivery?.verified).toBe("fetching");
    act(() => hlsMock.instances[0].emit("fragBuffered"));
    await waitFor(() => expect(result.current.delivery?.verified).toBe("playing"));
  });

  it("falls back to the authoritative stream on a loader error, once, and says so", async () => {
    session.playback_token = "pt-session";
    const { result } = play();
    await settled(result);
    act(() => hlsMock.instances[0].emit("error", { fatal: true, type: "networkError", details: "manifestLoadError" }));
    await waitFor(() => expect(hlsMock.instances).toHaveLength(2));
    authoritative();
    expect(hlsMock.instances[1].config.fLoader).toBeUndefined();
    expect(hlsMock.instances[1].config.xhrSetup).toBeTypeOf("function");
    expect(result.current.delivery?.source).toBe("hls");
    expect(result.current.delivery?.verified).toBe("failed");
    expect(loaderMock.stop).toHaveBeenCalled();
    await tick();
    expect(hlsMock.instances).toHaveLength(2);
  });

  it("falls back on a timeout, which is how a tampered piece ends", async () => {
    const { result } = play();
    await settled(result);
    act(() => hlsMock.instances[0].emit("manifestParsed"));
    // Retries are off, so hls.js reports the timed-out fragment non-fatally.
    act(() => hlsMock.instances[0].emit("error", { fatal: false, type: "networkError", details: "fragLoadTimeOut" }));
    await waitFor(() => expect(hlsMock.instances).toHaveLength(2));
    authoritative();
    expect(result.current.delivery?.verified).toBe("failed");
    await tick();
    expect(hlsMock.instances).toHaveLength(2);
  });
});

describe("measuring verified IPFS playback", () => {
  const firstFrame = async (el: HTMLVideoElement) => {
    await act(async () => {
      el.dispatchEvent(new Event("loadeddata"));
    });
    flushPlaybackEvents();
  };
  const segment = `${window.location.origin}/ipfs/${CID}/720p/seg-1.m4s`;

  it("starts a new measurement on the switch and beacons the /ipfs/ path", async () => {
    const { result, ref } = play();
    await settled(result);
    await firstFrame(ref.current);
    expect(beaconed.filter((e) => e.type === "playback.start")).toHaveLength(1);

    act(() => result.current.delivery?.select("ipfs"));
    await waitFor(() => expect(hlsMock.instances.at(-1)?.source).toBe(GATEWAY));
    // The verified loader hands hls.js no networkDetails; the fragment URL is
    // hls.js's absolute form of the same-origin path.
    act(() => hlsMock.instances.at(-1)?.emit("fragLoaded", { frag: { url: segment }, networkDetails: null }));
    await firstFrame(ref.current);

    const starts = beaconed.filter((e) => e.type === "playback.start");
    expect(starts).toHaveLength(2);
    expect(starts[1].source_url).toBe(`/ipfs/${CID}/720p/seg-1.m4s`);
    expect(JSON.stringify(beaconed)).not.toContain("ipfs://");
  });
});
