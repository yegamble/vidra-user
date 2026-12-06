// @vitest-environment jsdom
// The verified-IPFS seam in the hls.js engine: ONE route may read through the
// hash-checking loaders, and every way that route can fail lands on the next
// (authoritative) entry exactly once. hls.js and the loader module are mocked;
// no browser, MSE pipeline or IPFS node is exercised here.
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { usePlaybackEngine } from "./use-playback-engine";

const hlsMock = vi.hoisted(() => ({
  supported: true,
  instances: [] as Array<{
    config: Record<string, unknown>;
    source: string | null;
    destroyed: boolean;
    startLoads: number;
    emit: (event: string, ...args: unknown[]) => void;
  }>,
}));

const loaderMock = vi.hoisted(() => {
  class FragmentLoader {}
  class PlaylistLoader {}
  return {
    imported: 0,
    FragmentLoader,
    PlaylistLoader,
    stop: vi.fn(async () => {}),
    make: vi.fn(),
  };
});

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
      return hlsMock.supported;
    }
    config: Record<string, unknown>;
    source: string | null = null;
    destroyed = false;
    startLoads = 0;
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
    startLoad() {
      this.startLoads += 1;
    }
    recoverMediaError() {}
    destroy() {
      this.destroyed = true;
    }
  }
  return { default: MockHls };
});

// The factory runs on the module's FIRST import, so `imported` is a page-wide
// fact: the tests that assert it stays 0 must run before any verified route.
vi.mock("@/lib/ipfs-verified-loader", () => {
  loaderMock.imported += 1;
  return { makeVerifiedLoaders: loaderMock.make };
});

const ORIGIN = "https://video.example.com";
const IPFS = `${ORIGIN}/ipfs/bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi/master.m3u8`;
const AUTH = "https://api.example.com/api/v1/videos/v1/hls/master.m3u8";
const ORIGINAL = "https://api.example.com/api/v1/videos/v1/original";

const authoritative = { hlsJs: AUTH, nativeHls: AUTH, bandwidth: "measured" as const };

function primaryVerified(nativeHls?: string) {
  return {
    sources: { hlsJs: IPFS, nativeHls, progressive: ORIGINAL },
    tuning: {
      backBufferLength: 90,
      bandwidth: "seeded" as const,
      verified: { origin: ORIGIN },
      hlsFallbacks: [authoritative],
    },
  };
}

type Sources = Parameters<typeof usePlaybackEngine>[2];
type Tuning = Parameters<typeof usePlaybackEngine>[3];

function render(sources: Sources, tuning: Tuning) {
  const ref = { current: document.createElement("video") };
  return renderHook<ReturnType<typeof usePlaybackEngine>, { s: Sources; t: Tuning }>(
    ({ s, t }) => usePlaybackEngine(ref, "video-1", s, t),
    { initialProps: { s: sources, t: tuning } },
  );
}

const fatal = (details: string) => ({ fatal: true, type: "networkError", details });

beforeEach(() => {
  hlsMock.instances.length = 0;
  hlsMock.supported = true;
  loaderMock.stop.mockClear();
  loaderMock.make.mockReset();
  loaderMock.make.mockImplementation(() => ({
    fLoader: loaderMock.FragmentLoader,
    pLoader: loaderMock.PlaylistLoader,
    stop: loaderMock.stop,
  }));
  Object.defineProperty(window, "MediaSource", { configurable: true, value: class MediaSource {} });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(window, "MediaSource");
});

describe("an entry without the flag", () => {
  it("builds exactly the config it always did, and never imports the loader", async () => {
    render(
      { hlsJs: AUTH, nativeHls: AUTH, progressive: ORIGINAL },
      { backBufferLength: 90, bandwidth: "seeded", hlsFallbacks: [authoritative] },
    );
    await waitFor(() => expect(hlsMock.instances).toHaveLength(1));
    const { config } = hlsMock.instances[0];
    expect(Object.keys(config).sort()).toEqual([
      "abrEwmaDefaultEstimate", "backBufferLength", "capLevelOnFPSDrop", "capLevelToPlayerSize",
      "fragLoadPolicy", "maxBufferLength",
    ]);
    expect(config.fragLoadPolicy).toEqual({
      default: {
        maxTimeToFirstByteMs: 5_000,
        maxLoadTimeMs: 30_000,
        timeoutRetry: { maxNumRetry: 4, retryDelayMs: 0, maxRetryDelayMs: 0 },
        errorRetry: { maxNumRetry: 6, retryDelayMs: 1_000, maxRetryDelayMs: 8_000 },
      },
    });
    // Recovery ladder unchanged: a parsed manifest's network error restarts the load.
    act(() => hlsMock.instances[0].emit("manifestParsed"));
    act(() => hlsMock.instances[0].emit("error", fatal("fragLoadError")));
    expect(hlsMock.instances[0].startLoads).toBe(1);
    expect(loaderMock.imported).toBe(0);
    expect(loaderMock.make).not.toHaveBeenCalled();
  });
});

describe("the native engine is never handed a verified entry", () => {
  it("plays the authoritative URL natively where MSE is missing, without importing the loader", async () => {
    Reflect.deleteProperty(window, "MediaSource");
    vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("maybe");
    // A caller that wrongly passes the IPFS URL for native HLS too.
    const { sources, tuning } = primaryVerified(IPFS);
    const { result } = render(sources, tuning);
    await waitFor(() => expect(result.current.mode).toBe("native-hls"));
    expect(result.current.src).toBe(AUTH);
    expect(hlsMock.instances).toHaveLength(0);
    expect(loaderMock.imported).toBe(0);
  });

  it("hands native HLS the authoritative URL when hls.js declines itself", async () => {
    hlsMock.supported = false;
    vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("maybe");
    const { sources, tuning } = primaryVerified(IPFS);
    const { result } = render(sources, tuning);
    await waitFor(() => expect(result.current.mode).toBe("native-hls"));
    expect(result.current.src).toBe(AUTH);
    expect(result.current.src).not.toContain("/ipfs/");
    expect(loaderMock.make).not.toHaveBeenCalled();
  });
});

describe("a verified entry", () => {
  it("gets the verified loaders, no retries and a short first-byte limit", async () => {
    const { sources, tuning } = primaryVerified();
    render(sources, tuning);
    await waitFor(() => expect(hlsMock.instances).toHaveLength(1));
    const { config, source } = hlsMock.instances[0];
    expect(source).toBe(IPFS);
    expect(loaderMock.make).toHaveBeenCalledWith({ origin: ORIGIN });
    expect(config.fLoader).toBe(loaderMock.FragmentLoader);
    expect(config.pLoader).toBe(loaderMock.PlaylistLoader);
    for (const policy of ["fragLoadPolicy", "playlistLoadPolicy", "manifestLoadPolicy"]) {
      const { default: p } = config[policy] as { default: Record<string, unknown> };
      expect(p.timeoutRetry).toBeNull();
      expect(p.errorRetry).toBeNull();
      expect(p.maxTimeToFirstByteMs).toBeLessThan(5_000);
    }
    expect(config.xhrSetup).toBeUndefined();
  });

  it.each([
    ["a verification error", "manifestLoadError"],
    ["a timeout (how a tampered block ends)", "manifestLoadTimeOut"],
  ])("falls back once on %s and stops the node", async (_name, details) => {
    const { sources, tuning } = primaryVerified();
    render(sources, tuning);
    await waitFor(() => expect(hlsMock.instances).toHaveLength(1));
    act(() => hlsMock.instances[0].emit("error", fatal(details)));
    await waitFor(() => expect(hlsMock.instances).toHaveLength(2));
    expect(hlsMock.instances[0].destroyed).toBe(true);
    expect(hlsMock.instances[1].source).toBe(AUTH);
    expect(hlsMock.instances[1].config.fLoader).toBeUndefined();
    expect(hlsMock.instances[1].config.pLoader).toBeUndefined();
    expect(loaderMock.stop).toHaveBeenCalledTimes(1);
    // The authoritative entry failing too goes to the original, never back to IPFS.
    act(() => hlsMock.instances[1].emit("error", fatal("manifestLoadError")));
    await waitFor(() => expect(hlsMock.instances[1].destroyed).toBe(true));
    expect(hlsMock.instances).toHaveLength(2);
    expect(loaderMock.make).toHaveBeenCalledTimes(1);
  });

  it("skips the recovery ladder: a fatal error after the manifest falls back at once", async () => {
    const { sources, tuning } = primaryVerified();
    render(sources, tuning);
    await waitFor(() => expect(hlsMock.instances).toHaveLength(1));
    act(() => hlsMock.instances[0].emit("manifestParsed"));
    act(() => hlsMock.instances[0].emit("error", fatal("fragLoadTimeOut")));
    await waitFor(() => expect(hlsMock.instances).toHaveLength(2));
    expect(hlsMock.instances[0].startLoads).toBe(0);
    expect(hlsMock.instances[1].source).toBe(AUTH);
  });

  it("can be a later fallback entry, reached after the primary fails", async () => {
    render(
      { hlsJs: AUTH, nativeHls: AUTH, progressive: ORIGINAL },
      {
        backBufferLength: 90,
        bandwidth: "measured",
        hlsFallbacks: [
          { hlsJs: IPFS, nativeHls: IPFS, bandwidth: "seeded", verified: { origin: ORIGIN } },
          { hlsJs: "https://api.example.com/other.m3u8", bandwidth: "measured" },
        ],
      },
    );
    await waitFor(() => expect(hlsMock.instances).toHaveLength(1));
    expect(hlsMock.instances[0].config.fLoader).toBeUndefined();
    act(() => hlsMock.instances[0].emit("error", fatal("manifestLoadError")));
    await waitFor(() => expect(hlsMock.instances).toHaveLength(2));
    expect(hlsMock.instances[1].source).toBe(IPFS);
    expect(hlsMock.instances[1].config.fLoader).toBe(loaderMock.FragmentLoader);
    act(() => hlsMock.instances[1].emit("error", fatal("manifestLoadTimeOut")));
    await waitFor(() => expect(hlsMock.instances).toHaveLength(3));
    expect(hlsMock.instances[2].source).toBe("https://api.example.com/other.m3u8");
    expect(loaderMock.stop).toHaveBeenCalledTimes(1);
  });

  it("falls back when the loader module will not load or refuses the origin", async () => {
    loaderMock.make.mockImplementation(() => {
      throw new Error("not a bare origin");
    });
    const { sources, tuning } = primaryVerified();
    render(sources, tuning);
    await waitFor(() => expect(hlsMock.instances).toHaveLength(1));
    expect(hlsMock.instances[0].source).toBe(AUTH);
  });

  it("stops the node when the engine is destroyed", async () => {
    const { sources, tuning } = primaryVerified();
    const { unmount } = render(sources, tuning);
    await waitFor(() => expect(hlsMock.instances).toHaveLength(1));
    expect(loaderMock.stop).not.toHaveBeenCalled();
    unmount();
    expect(hlsMock.instances[0].destroyed).toBe(true);
    expect(loaderMock.stop).toHaveBeenCalledTimes(1);
  });

  it("stops the node when the source changes", async () => {
    const { sources, tuning } = primaryVerified();
    const { rerender } = render(sources, tuning);
    await waitFor(() => expect(hlsMock.instances).toHaveLength(1));
    rerender({ s: { ...sources, hlsJs: AUTH }, t: { ...tuning, verified: undefined } });
    await waitFor(() => expect(hlsMock.instances).toHaveLength(2));
    expect(hlsMock.instances[1].source).toBe(AUTH);
    expect(hlsMock.instances[1].config.fLoader).toBeUndefined();
    expect(loaderMock.stop).toHaveBeenCalledTimes(1);
  });

  it("is not rebuilt when a re-render passes an equal but new flag object", async () => {
    const { sources, tuning } = primaryVerified();
    const { rerender } = render(sources, tuning);
    await waitFor(() => expect(hlsMock.instances).toHaveLength(1));
    rerender({ s: { ...sources }, t: { ...tuning, verified: { origin: ORIGIN } } });
    await act(async () => {});
    expect(hlsMock.instances).toHaveLength(1);
    expect(loaderMock.stop).not.toHaveBeenCalled();
  });
});
