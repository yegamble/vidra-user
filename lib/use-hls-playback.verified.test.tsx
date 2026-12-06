// @vitest-environment jsdom
// The viewer-facing switch for verified IPFS playback (useHlsPlayback). hls.js,
// the loader module and the API are mocked: no browser decode, MSE pipeline or
// IPFS node runs here. What is proven is which source the engine is handed,
// when, and what the watch page and the QoE beacon are told about it.
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api";
import type { PlaybackSession, QoEEventInput } from "@/lib/api/types";
import { setInstanceIpfsVerifiedDefaultForTests } from "@/lib/instance-features";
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

beforeEach(() => {
  hlsMock.instances.length = 0;
  localStorage.clear();
  setInstanceIpfsVerifiedDefaultForTests(null);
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
  vi.spyOn(api, "createVideoPlaybackSession").mockImplementation((id: string) =>
    Promise.resolve({ video_id: id, ...session } as PlaybackSession));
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
function play(ref = { current: document.createElement("video") }) {
  return { ref, ...renderHook(() => useHlsPlayback(ref, VIDEO, null, null, null, true)) };
}

const authoritative = () => expect(hlsMock.instances.at(-1)?.source).toMatch(/\/current\.m3u8$/);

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
    expect(loaderMock.make).not.toHaveBeenCalled();
  });

  it("is on when the instance makes it the default", async () => {
    setInstanceIpfsVerifiedDefaultForTests(true);
    const { result } = play();
    await settled(result);
    expect(hlsMock.instances).toHaveLength(1);
    expect(hlsMock.instances[0].source).toBe(GATEWAY);
    expect(hlsMock.instances[0].config.fLoader).toBe(FragmentLoader);
    expect(hlsMock.instances[0].config.authToken ?? null).toBeNull();
    expect(loaderMock.make).toHaveBeenCalledWith({ origin: window.location.origin });
    expect(result.current.delivery?.source).toBe("ipfs-verified");
  });

  it("follows the viewer's stored choice over the instance default, both ways", async () => {
    setInstanceIpfsVerifiedDefaultForTests(true);
    localStorage.setItem(KEY, "0");
    const off = play();
    await settled(off.result);
    authoritative();
    cleanup();

    hlsMock.instances.length = 0;
    setInstanceIpfsVerifiedDefaultForTests(false);
    localStorage.setItem(KEY, "1");
    const on = play();
    await settled(on.result);
    expect(hlsMock.instances[0].source).toBe(GATEWAY);
  });

  it("stores the viewer's choice when they switch, and switches the source", async () => {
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
    setInstanceIpfsVerifiedDefaultForTests(true);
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
    const { result } = renderHook(() =>
      useHlsPlayback({ current: document.createElement("video") }, { ...VIDEO, ipfs: { hls_cid: "root" } }, null, null, null, true));
    await waitFor(() => expect(hlsMock.instances.at(-1)?.source).toBe(mirror));
    expect(result.current.delivery?.source).toBe("ipfs");
    expect(loaderMock.make).not.toHaveBeenCalled();
  });
});

describe("falling back from verified IPFS playback", () => {
  beforeEach(() => localStorage.setItem(KEY, "1"));

  it("falls back to the authoritative stream on a loader error and stops the node", async () => {
    const { result } = play();
    await settled(result);
    act(() => hlsMock.instances[0].emit("error", { fatal: true, type: "networkError", details: "manifestLoadError" }));
    await waitFor(() => expect(hlsMock.instances).toHaveLength(2));
    authoritative();
    expect(hlsMock.instances[1].config.fLoader).toBeUndefined();
    expect(result.current.delivery?.source).toBe("hls");
    expect(loaderMock.stop).toHaveBeenCalled();
  });

  it("falls back on a timeout, which is how a tampered piece ends", async () => {
    const { result } = play();
    await settled(result);
    act(() => hlsMock.instances[0].emit("manifestParsed"));
    // Retries are off, so hls.js reports the timed-out fragment non-fatally.
    act(() => hlsMock.instances[0].emit("error", { fatal: false, type: "networkError", details: "fragLoadTimeOut" }));
    await waitFor(() => expect(hlsMock.instances).toHaveLength(2));
    authoritative();
    expect(result.current.delivery?.source).toBe("hls");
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
