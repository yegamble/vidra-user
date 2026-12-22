// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { attachPreviewSource } from "./preview-source";

const getVideo = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", () => ({
  api: { getVideo },
  videoHlsMasterUrl: (_: string, _token: unknown, path: string) => "/api" + path,
}));

const probe = vi.hoisted(() => vi.fn());
vi.mock("@/lib/player-engine", () => ({ probeSupport: probe }));
const hls = vi.hoisted(() => ({
  attachMedia: vi.fn(), loadSource: vi.fn(), destroy: vi.fn(), on: vi.fn(),
}));
vi.mock("hls.js", () => ({
  default: class {
    static isSupported = () => true;
    static Events = { ERROR: "error" };
    constructor() { return hls; }
  },
}));

const original = "/videos/v/original";
const path = "/videos/v/hls/master.m3u8?v=generation";
let media: HTMLVideoElement;
let controller: AbortController;
const stop = vi.fn();

function start() {
  attachPreviewSource(media, "v", original, controller.signal, stop);
}

beforeEach(() => {
  vi.clearAllMocks();
  controller = new AbortController();
  media = document.createElement("video");
  probe.mockReturnValue({ mseSupported: true, nativeHls: true });
  getVideo.mockResolvedValue({ hls_url: path });
});

describe("card preview source", () => {
  it("uses the versioned HLS master for an HLS-only card, then tears down the loader on leave", async () => {
    start();
    await vi.waitFor(() => expect(hls.attachMedia).toHaveBeenCalledWith(media));
    expect(hls.loadSource).toHaveBeenCalledWith("/api" + path);
    expect(media.hasAttribute("src")).toBe(false);
    controller.abort();
    expect(hls.destroy).toHaveBeenCalledTimes(1);
  });

  it("uses native HLS without MSE, then tries the original once on failure", async () => {
    probe.mockReturnValue({ mseSupported: false, nativeHls: true });
    start();
    await vi.waitFor(() => expect(media.getAttribute("src")).toBe("/api" + path));
    expect(hls.attachMedia).not.toHaveBeenCalled();
    media.dispatchEvent(new Event("error"));
    expect(media.getAttribute("src")).toBe(original);
    expect(stop).not.toHaveBeenCalled();
    media.dispatchEvent(new Event("error"));
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("does not start playback after a cancelled detail lookup", async () => {
    const pending = Promise.withResolvers<{ hls_url: string }>();
    getVideo.mockReturnValueOnce(pending.promise);
    start();
    controller.abort();
    expect(getVideo.mock.calls[0][2].aborted).toBe(true);
    pending.resolve({ hls_url: path });
    await pending.promise;
    await vi.dynamicImportSettled();
    expect(hls.attachMedia).not.toHaveBeenCalled();
    expect(media.hasAttribute("src")).toBe(false);
  });

  it("keeps progressive cards working without a ready ladder", async () => {
    getVideo.mockResolvedValueOnce({});
    start();
    await vi.waitFor(() => expect(media.getAttribute("src")).toBe(original));
    expect(hls.attachMedia).not.toHaveBeenCalled();
  });

  it("continues through a nonfatal hls.js error and falls back once on fatal failure", async () => {
    start();
    await vi.waitFor(() => expect(hls.attachMedia).toHaveBeenCalled());
    const handle = hls.on.mock.calls[0][1];
    handle("error", { fatal: false });
    expect(hls.destroy).not.toHaveBeenCalled();
    handle("error", { fatal: true });
    expect(media.getAttribute("src")).toBe(original);
    controller.abort();
    expect(hls.destroy).toHaveBeenCalledTimes(1);
  });
});
