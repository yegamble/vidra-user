// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const storyboardState = vi.hoisted(() => ({
  current: null as null | {
    cueAt: ReturnType<typeof vi.fn>;
    spriteUrl: string;
    activate: ReturnType<typeof vi.fn>;
  },
}));

const viewer = vi.hoisted(() => ({ id: "u1", history_enabled: true }));
vi.mock("@/components/auth/AuthProvider", () => ({ useOptionalSession: () => ({ user: viewer }) }));

const apiMocks = vi.hoisted(() => ({
  getCaptions: vi.fn(),
  getVideo: vi.fn(),
  getWatchProgress: vi.fn(),
  recordVideoView: vi.fn(),
  recordWatchProgress: vi.fn(),
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    prefetch,
    ...props
  }: { href: string; children: React.ReactNode; prefetch?: boolean | null } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} data-prefetch={String(prefetch)} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("@/lib/use-storyboard", () => ({
  useStoryboard: () => storyboardState.current,
}));

vi.mock("@/lib/api", () => ({
  api: apiMocks,
  videoHlsMasterUrl: (_id: string, _token: unknown, path: string) => path,
  videoCaptionUrl: (id: string, language: string) =>
    `http://api.test/api/v1/videos/${id}/captions/${language}`,
}));

import { VideoCardPreview, type VideoCardPreviewProps } from "./VideoCardPreview";
import { resetVideoCardPreviewSession, VIDEO_CARD_PREVIEW_AUDIO_KEY } from "@/lib/video-card-preview-session";
import { installIntersectionObserver, observers } from "@/lib/test-intersection-observer";

const BASE_PROPS: VideoCardPreviewProps = {
  videoId: "v1",
  title: "A previewable video",
  href: "/videos/v1",
  src: "/video.mp4",
  poster: "/poster.jpg",
  duration: 120,
  previewEnabled: true,
  hoverDelayMs: 50,
  captions: [],
};

function renderPreview(overrides: Partial<VideoCardPreviewProps> = {}) {
  return render(<VideoCardPreview {...BASE_PROPS} {...overrides} />);
}

function hoverUntilActive() {
  fireEvent.pointerEnter(screen.getByTestId("video-card-preview"), { pointerType: "mouse" });
  act(() => vi.advanceTimersByTime(50));
  return screen.getByTestId("video-card-preview-media") as HTMLVideoElement;
}

beforeEach(() => {
  vi.useFakeTimers();
  viewer.id = "u1";
  viewer.history_enabled = true;
  window.sessionStorage.clear();
  storyboardState.current = null;
  apiMocks.getCaptions.mockReset();
  apiMocks.getCaptions.mockResolvedValue({ captions: [] });
  apiMocks.getWatchProgress.mockReset().mockResolvedValue({ position_seconds: 42 });
  apiMocks.recordVideoView.mockReset().mockResolvedValue(undefined);
  apiMocks.recordWatchProgress.mockReset().mockResolvedValue(undefined);
  Reflect.deleteProperty(navigator, "connection");
  Object.defineProperty(window.URL, "createObjectURL", {
    configurable: true,
    writable: true,
    value: vi.fn(() => "blob:preview-caption"),
  });
  Object.defineProperty(window.URL, "revokeObjectURL", {
    configurable: true,
    writable: true,
    value: vi.fn(),
  });
  class TestPointerEvent extends window.MouseEvent {
    readonly pointerType: string;
    readonly pointerId: number;

    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerType = init.pointerType ?? "";
      this.pointerId = init.pointerId ?? 1;
    }
  }
  Object.defineProperty(window, "PointerEvent", {
    configurable: true,
    writable: true,
    value: TestPointerEvent,
  });
  vi.spyOn(window.HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  vi.spyOn(window.HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetVideoCardPreviewSession();
});

describe("VideoCardPreview", () => {
  it("does not play a pending hover after the tab becomes hidden", () => {
    renderPreview();
    fireEvent.pointerEnter(screen.getByTestId("video-card-preview"), { pointerType: "mouse" });
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    act(() => vi.advanceTimersByTime(50));
    expect(screen.queryByTestId("video-card-preview-media")).toBeNull();
  });

  it("does not activate on focus from a touch tap", () => {
    renderPreview();
    const link = screen.getByRole("link");
    fireEvent.pointerDown(link, { pointerType: "touch" });
    act(() => link.focus());
    expect(screen.queryByTestId("video-card-preview-media")).toBeNull();
  });

  it.each(["resume", "clip"] as const)("stops a focused %s card when scrolled out of view", (mode) => {
    installIntersectionObserver();
    renderPreview({ mode });
    act(() => screen.getByRole("link").focus());
    expect(screen.getByTestId("video-card-preview-media")).toBeTruthy();
    act(() => observers.at(-1)!.callback(
      [{ intersectionRatio: 0, isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver,
    ));
    expect(screen.queryByTestId("video-card-preview-media")).toBeNull();
  });

  it("honors mute and CC changes when readable session storage runs out of space", () => {
    window.sessionStorage.setItem(VIDEO_CARD_PREVIEW_AUDIO_KEY, "audible");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("Full", "QuotaExceededError"); });
    const captions = [{ language: "en", label: "English", src: "/captions/en.vtt" }];
    const first = renderPreview({ captions });
    const media = hoverUntilActive();
    fireEvent.click(screen.getByRole("button", { name: "Show preview captions" }));
    expect(screen.getByRole("button", { name: "Hide preview captions" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Mute preview" }));
    expect(media.muted).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Hide preview captions" }));
    first.unmount();
    renderPreview({ captions, videoId: "v2" });
    expect(hoverUntilActive().muted).toBe(true);
    expect(screen.getByRole("button", { name: "Show preview captions" })).toBeTruthy();
  });

  function playSeconds(media: HTMLVideoElement, seconds: number) {
    for (let i = 0; i < seconds; i++) {
      media.currentTime++;
      fireEvent.timeUpdate(media);
    }
  }

  it("counts a muted preview once after 30 seconds of playback, excluding resume and seeks", async () => {
    renderPreview({ mode: "resume" });
    const media = hoverUntilActive();
    Object.defineProperty(media, "duration", { value: 180 });
    await act(async () => { fireEvent.loadedMetadata(media); });
    expect(media.currentTime).toBe(42);
    fireEvent.playing(media);
    playSeconds(media, 10);
    fireEvent.seeking(media);
    media.currentTime = 100;
    fireEvent.seeked(media);
    fireEvent.playing(media);
    playSeconds(media, 19);
    expect(apiMocks.recordVideoView).not.toHaveBeenCalled();
    expect(apiMocks.recordWatchProgress).not.toHaveBeenCalled();
    playSeconds(media, 1);
    expect(apiMocks.recordVideoView).toHaveBeenCalledWith("v1");
    expect(apiMocks.recordWatchProgress).toHaveBeenCalledWith("v1", 120);
    playSeconds(media, 12);
    fireEvent.pointerLeave(screen.getByTestId("video-card-preview"));
    expect(apiMocks.recordVideoView).toHaveBeenCalledTimes(1);
    expect(apiMocks.recordWatchProgress).toHaveBeenLastCalledWith("v1", 132);
  });

  it("qualifies a shorter video at 95% of its duration", () => {
    renderPreview();
    const media = hoverUntilActive();
    Object.defineProperty(media, "duration", { value: 20 });
    fireEvent.playing(media);
    playSeconds(media, 18);
    expect(apiMocks.recordVideoView).not.toHaveBeenCalled();
    playSeconds(media, 1);
    expect(apiMocks.recordVideoView).toHaveBeenCalledTimes(1);
    expect(apiMocks.recordWatchProgress).not.toHaveBeenCalled();
  });

  it("excludes offscreen time and small seeks, then releases the visibility observer", () => {
    installIntersectionObserver();
    renderPreview();
    const media = hoverUntilActive();
    const observer = observers.at(-1)!;
    const show = (intersectionRatio: number) => observer.callback(
      [{ intersectionRatio } as IntersectionObserverEntry], {} as IntersectionObserver,
    );
    show(0.1);
    fireEvent.playing(media);
    playSeconds(media, 35);
    show(1);
    playSeconds(media, 29);
    fireEvent.seeking(media);
    media.currentTime++;
    fireEvent.timeUpdate(media);
    fireEvent.seeked(media);
    fireEvent.playing(media);
    expect(apiMocks.recordVideoView).not.toHaveBeenCalled();
    playSeconds(media, 1);
    expect(apiMocks.recordVideoView).toHaveBeenCalledTimes(1);
    fireEvent.pointerLeave(screen.getByTestId("video-card-preview"));
    expect(observer.disconnect).toHaveBeenCalled();
  });

  it("does not combine brief visits or count paused or background playback", () => {
    renderPreview();
    const first = hoverUntilActive();
    fireEvent.playing(first);
    playSeconds(first, 24);
    fireEvent.pointerLeave(screen.getByTestId("video-card-preview"));
    const second = hoverUntilActive();
    fireEvent.playing(second);
    playSeconds(second, 12);
    fireEvent.pause(second);
    playSeconds(second, 32);
    fireEvent.playing(second);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    fireEvent(document, new Event("visibilitychange"));
    playSeconds(second, 32);
    expect(apiMocks.recordVideoView).not.toHaveBeenCalled();
    expect(screen.queryByTestId("video-card-preview-media")).toBeNull();
  });

  it("stops a keyboard preview when another card activates so only one can accrue time", () => {
    renderPreview();
    renderPreview({ videoId: "v2", title: "Another" });
    act(() => screen.getByRole("link", { name: BASE_PROPS.title }).focus());
    const first = screen.getByTestId("video-card-preview-media") as HTMLVideoElement;
    fireEvent.playing(first);
    playSeconds(first, 25);
    fireEvent.pointerEnter(screen.getAllByTestId("video-card-preview")[1], { pointerType: "mouse" });
    act(() => vi.advanceTimersByTime(50));
    expect(screen.getAllByTestId("video-card-preview-media")).toHaveLength(1);
    expect(first.isConnected).toBe(false);
    playSeconds(first, 5);
    expect(apiMocks.recordVideoView).not.toHaveBeenCalled();
  });

  it.each(["resume", "clip"] as const)("plays an HLS-only %s card without probing its original", async (mode) => {
    vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("probably");
    apiMocks.getVideo.mockReset().mockResolvedValue({ hls_url: "/hls/master.m3u8?v=123" });
    renderPreview({ mode });
    expect(apiMocks.getVideo).not.toHaveBeenCalled();
    const media = hoverUntilActive();
    await act(async () => {});
    expect(media.getAttribute("src")).toBe("/hls/master.m3u8?v=123");
    Object.defineProperty(media, "duration", { value: 120 });
    await act(async () => { fireEvent.loadedMetadata(media); });
    expect(media.currentTime).toBe(mode === "resume" ? 42 : 30);
    expect(media.play).toHaveBeenCalledTimes(1);
    if (mode === "resume") {
      media.currentTime = 50;
      fireEvent.error(media);
      expect(media.getAttribute("src")).toBe("/video.mp4");
      media.currentTime = 0;
      fireEvent.loadedMetadata(media);
      expect(media.currentTime).toBe(50);
      expect(media.play).toHaveBeenCalledTimes(2);
    }
  });

  it("keeps a manual seek made before the HLS source is attached", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("probably");
    apiMocks.getVideo.mockResolvedValue({ hls_url: "/hls/master.m3u8" });
    renderPreview({ mode: "resume" });
    const media = hoverUntilActive();
    fireEvent.keyDown(screen.getByRole("slider"), { key: "ArrowRight" });
    await act(async () => {});
    Object.defineProperty(media, "duration", { value: 120 });
    media.currentTime = 0; // Simulate a fresh source resetting playback.
    await act(async () => { fireEvent.loadedMetadata(media); });
    expect(media.currentTime).toBe(5);
  });

  it("does not prefetch the watch page it links to", () => {
    renderPreview();
    expect(screen.getByRole("link", { name: BASE_PROPS.title }).getAttribute("data-prefetch")).toBe("false");
  });

  it("marks an above-the-fold poster eager and high priority", () => {
    const { container } = renderPreview({ posterPriority: true });
    const poster = container.querySelector('img[src="/poster.jpg"]');
    expect(poster?.getAttribute("loading")).toBe("eager");
    expect(poster?.getAttribute("fetchpriority")).toBe("high");
  });

  it("gives the poster image its own test id, and no such element when there is no poster", () => {
    // A card or result row holds other images beside the poster (the channel
    // avatar is an <img> until its request fails), so a browser spec that
    // asserts on the poster needs a hook that names it — "the <img> in the
    // row" is two elements for as long as the avatar has not fallen back.
    const { unmount } = renderPreview();
    const poster = screen.getByTestId("video-card-preview-poster");
    expect(poster.tagName).toBe("IMG");
    expect(poster.getAttribute("src")).toBe("/poster.jpg");
    unmount();

    // The fallback must not carry the id: an assertion on the poster has to
    // fail when there is none, not pass against a placeholder.
    renderPreview({ poster: null, fallback: <div>No preview</div> });
    expect(screen.queryByTestId("video-card-preview-poster")).toBeNull();
  });

  it("waits for deliberate hover, cancels incidental hover, and restores the poster on leave", () => {
    const { container } = renderPreview();
    const surface = screen.getByTestId("video-card-preview");

    expect(screen.getByRole("link", { name: "A previewable video" }).getAttribute("href")).toBe(
      "/videos/v1",
    );
    expect(screen.queryByTestId("video-card-preview-media")).toBeNull();
    expect(container.querySelector('img[src="/poster.jpg"]')).not.toBeNull();

    fireEvent.pointerEnter(surface, { pointerType: "mouse" });
    act(() => vi.advanceTimersByTime(49));
    expect(screen.queryByTestId("video-card-preview-media")).toBeNull();
    fireEvent.pointerLeave(surface);
    act(() => vi.advanceTimersByTime(100));
    expect(screen.queryByTestId("video-card-preview-media")).toBeNull();

    const media = hoverUntilActive();
    expect(media.muted).toBe(true);
    expect(window.HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: /play/i })).toBeNull();

    fireEvent.pointerLeave(surface);
    expect(window.HTMLMediaElement.prototype.pause).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("video-card-preview-media")).toBeNull();
    expect(surface.getAttribute("data-preview-active")).toBe("false");
  });

  it("never loads preview media when policy disables it or the pointer is touch", () => {
    const { rerender } = renderPreview({ previewEnabled: false });
    const surface = screen.getByTestId("video-card-preview");

    fireEvent.pointerEnter(surface, { pointerType: "mouse" });
    act(() => vi.advanceTimersByTime(100));
    expect(screen.queryByTestId("video-card-preview-media")).toBeNull();

    rerender(<VideoCardPreview {...BASE_PROPS} />);
    fireEvent.pointerEnter(surface, { pointerType: "touch" });
    act(() => vi.advanceTimersByTime(100));
    expect(screen.queryByTestId("video-card-preview-media")).toBeNull();
  });

  it("keeps optional preview media off Save-Data connections", () => {
    Object.defineProperty(navigator, "connection", {
      configurable: true,
      value: { saveData: true, effectiveType: "4g" },
    });
    renderPreview();

    fireEvent.pointerEnter(screen.getByTestId("video-card-preview"), { pointerType: "mouse" });
    act(() => vi.advanceTimersByTime(100));
    expect(screen.queryByTestId("video-card-preview-media")).toBeNull();
  });

  it("starts muted with captions and remembers an explicit unmute across cards for the session", () => {
    const captions = [{ language: "en", label: "English", src: "/captions/en.vtt" }];
    const first = renderPreview({ captions });
    const firstMedia = hoverUntilActive();
    const firstTrack = firstMedia.querySelector("track") as HTMLTrackElement;

    expect(firstMedia.muted).toBe(true);
    expect(firstTrack.default).toBe(true);
    expect(screen.getByRole("button", { name: "Hide preview captions" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Unmute preview" }).hasAttribute("aria-pressed"))
      .toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Unmute preview" }));
    expect(window.sessionStorage.getItem(VIDEO_CARD_PREVIEW_AUDIO_KEY)).toBe("audible");
    expect(firstMedia.muted).toBe(false);
    expect(firstTrack.default).toBe(false);
    expect(screen.getByRole("button", { name: "Show preview captions" })).toBeTruthy();

    first.unmount();
    renderPreview({ captions });
    const nextMedia = hoverUntilActive();
    expect(nextMedia.muted).toBe(false);
    expect(screen.getByRole("button", { name: "Mute preview" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Show preview captions" })).toBeTruthy();
  });

  it("keeps explicit CC choices across audio changes and different cards", () => {
    const captions = [{ language: "en", label: "English", src: "/captions/en.vtt" }];
    const first = renderPreview({ captions });
    hoverUntilActive();

    fireEvent.click(screen.getByRole("button", { name: "Hide preview captions" }));
    expect(screen.getByRole("button", { name: "Show preview captions" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Unmute preview" }));
    expect(screen.getByRole("button", { name: "Show preview captions" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Mute preview" }));
    first.unmount();
    const second = renderPreview({ captions, videoId: "v2" });
    hoverUntilActive();
    fireEvent.click(screen.getByRole("button", { name: "Show preview captions" }));
    fireEvent.click(screen.getByRole("button", { name: "Unmute preview" }));
    second.unmount();
    renderPreview({ captions, videoId: "v3" });
    expect(hoverUntilActive().muted).toBe(false);
    expect(screen.getByRole("button", { name: "Hide preview captions" })).toBeTruthy();
  });

  it("loops a silent three-second sample without controls, captions or history", () => {
    window.sessionStorage.setItem(VIDEO_CARD_PREVIEW_AUDIO_KEY, "audible");
    renderPreview({ mode: "clip", captions: undefined });
    const media = hoverUntilActive();
    expect(media.muted).toBe(true);
    expect(media.loop).toBe(true);
    expect(screen.queryByTestId("video-card-preview-controls")).toBeNull();
    expect(apiMocks.getCaptions).not.toHaveBeenCalled();
    expect(apiMocks.getWatchProgress).not.toHaveBeenCalled();
    Object.defineProperty(media, "duration", { value: 120 });
    fireEvent.loadedMetadata(media);
    expect(media.currentTime).toBe(30);
    fireEvent.playing(media);
    playSeconds(media, 40);
    expect(apiMocks.recordVideoView).not.toHaveBeenCalled();
    expect(apiMocks.recordWatchProgress).not.toHaveBeenCalled();
    media.currentTime = 33.1;
    fireEvent.timeUpdate(media);
    expect(media.currentTime).toBe(30);
    fireEvent.contextMenu(screen.getByRole("link"));
    expect(screen.getByRole("link").getAttribute("href")).toBe("/videos/v1");
    expect(window.sessionStorage.getItem(VIDEO_CARD_PREVIEW_AUDIO_KEY)).toBe("audible");
  });

  it("hands the preview position to the watch link and preserves its playlist", () => {
    const href = "/videos/v1?playlist=a%2Fb";
    renderPreview({ href });
    const media = hoverUntilActive();
    media.currentTime = 27.9;
    fireEvent.timeUpdate(media);
    expect(screen.getByRole("link").getAttribute("href")).toBe(href + "&t=27.9");
    fireEvent.pointerLeave(screen.getByTestId("video-card-preview"));
    expect(screen.getByRole("link").getAttribute("href")).toBe(href);
  });

  it.each([
    { event: "click", options: { button: 0 }, time: 82.338403 },
    { event: "click", options: { button: 0, detail: 0 }, time: 0.125 },
    { event: "click", options: { button: 0, ctrlKey: true }, time: 27.875 },
    { event: "click", options: { button: 0, metaKey: true }, time: 14.65 },
    { event: "auxclick", options: { button: 1 }, time: 8.625 },
    { event: "contextmenu", options: { button: 2 }, time: 14.25 },
  ])("samples the live playhead at $event ($time), before navigation", ({ event, options, time }) => {
    const href = "/v/abcdefghijk?playlist=a%2Fb";
    renderPreview({ href });
    const media = hoverUntilActive();
    media.currentTime = 12;
    fireEvent.timeUpdate(media);
    media.currentTime = time; // The next timeupdate has not fired.
    const link = screen.getByRole("link");
    const activated = vi.fn();
    link.addEventListener(event, (e) => {
      activated(link.getAttribute("href"), e.defaultPrevented);
      e.preventDefault();
    });
    fireEvent(link, new MouseEvent(event, { bubbles: true, cancelable: true, ...options }));
    expect(activated).toHaveBeenCalledWith(href + "&t=" + time, false);
  });

  it("preserves pending seeks, including an explicit rewind to zero, while a stream attaches", () => {
    renderPreview({ mode: "resume", duration: 121 });
    const media = hoverUntilActive();
    const link = screen.getByRole("link");
    link.addEventListener("click", (event) => event.preventDefault());
    fireEvent.click(link);
    expect(link.getAttribute("href")).toBe(BASE_PROPS.href);
    const timeline = screen.getByRole("slider");
    vi.spyOn(timeline, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 10));
    fireEvent.pointerDown(timeline, { clientX: 25, button: 0, pointerType: "mouse" });
    media.currentTime = 0; // Source reset, metadata still pending.
    fireEvent.click(link);
    expect(link.getAttribute("href")).toBe("/videos/v1?t=30.25");
    fireEvent.keyDown(timeline, { key: "Home" });
    fireEvent.click(link);
    expect(link.getAttribute("href")).toBe("/videos/v1?t=0");
  });

  it.each([[42, 42], [4, 0], [114, 0]])("starts a preview with saved progress %i at %i", async (saved, start) => {
    apiMocks.getWatchProgress.mockResolvedValue({ position_seconds: saved });
    renderPreview({ mode: "resume" });
    expect(apiMocks.getWatchProgress).not.toHaveBeenCalled();
    const media = hoverUntilActive();
    expect(media.play).not.toHaveBeenCalled();
    Object.defineProperty(media, "duration", { value: 120 });
    await act(async () => { fireEvent.loadedMetadata(media); });
    expect(apiMocks.getWatchProgress).toHaveBeenCalledWith("v1", expect.any(AbortSignal));
    expect(media.currentTime).toBe(start);
    expect(media.play).toHaveBeenCalledTimes(1);
  });

  async function startPreview() {
    const media = hoverUntilActive();
    Object.defineProperty(media, "duration", { value: 120 });
    await act(async () => { fireEvent.loadedMetadata(media); });
    return media;
  }

  it("keeps fractional playback on rehover and remount without adding history", async () => {
    apiMocks.getWatchProgress.mockResolvedValue({ position_seconds: 0 });
    const first = renderPreview({ mode: "resume" });
    const media = await startPreview();
    fireEvent.playing(media);
    media.currentTime = 2.75;
    fireEvent.timeUpdate(media);
    fireEvent.pointerLeave(screen.getByTestId("video-card-preview"));
    first.unmount();
    renderPreview({ mode: "resume" });
    expect((await startPreview()).currentTime).toBe(2.75);
    expect(apiMocks.recordWatchProgress).not.toHaveBeenCalled();
    expect(apiMocks.recordVideoView).not.toHaveBeenCalled();
  });

  it("keeps an immediate seek on leave, but a changed server position wins", async () => {
    renderPreview({ mode: "resume" });
    await startPreview();
    fireEvent.keyDown(screen.getByRole("slider"), { key: "ArrowLeft" });
    fireEvent.pointerLeave(screen.getByTestId("video-card-preview"));
    expect((await startPreview()).currentTime).toBe(37);
    fireEvent.pointerLeave(screen.getByTestId("video-card-preview"));
    apiMocks.getWatchProgress.mockResolvedValue({ position_seconds: 15 });
    expect((await startPreview()).currentTime).toBe(15);
    expect(apiMocks.recordWatchProgress).not.toHaveBeenCalled();
  });

  it("keeps an explicit seek to zero even before the stream starts playing", async () => {
    renderPreview({ mode: "resume" });
    expect((await startPreview()).currentTime).toBe(42);
    fireEvent.keyDown(screen.getByRole("slider"), { key: "Home" });
    fireEvent.pointerLeave(screen.getByTestId("video-card-preview"));
    expect((await startPreview()).currentTime).toBe(0);
    expect(apiMocks.recordWatchProgress).not.toHaveBeenCalled();
  });

  it("keeps an immediate seek after a qualified preview saved its previous position", async () => {
    renderPreview({ mode: "resume" });
    const media = await startPreview();
    fireEvent.playing(media);
    playSeconds(media, 30);
    fireEvent.keyDown(screen.getByRole("slider"), { key: "ArrowLeft" });
    fireEvent.pointerLeave(screen.getByTestId("video-card-preview"));
    apiMocks.getWatchProgress.mockResolvedValue({ position_seconds: 72 });
    expect((await startPreview()).currentTime).toBe(67);
  });

  it("does not record disabled history, including temporary positions", async () => {
    viewer.history_enabled = false;
    renderPreview({ mode: "resume" });
    const media = await startPreview();
    fireEvent.playing(media);
    playSeconds(media, 31);
    fireEvent.pointerLeave(screen.getByTestId("video-card-preview"));
    expect((await startPreview()).currentTime).toBe(42);
    expect(apiMocks.recordWatchProgress).not.toHaveBeenCalled();
    expect(apiMocks.recordVideoView).toHaveBeenCalledTimes(1);
  });

  it("aborts a pending resume on leave without starting the old card", async () => {
    renderPreview({ mode: "resume" });
    const media = hoverUntilActive();
    fireEvent.pointerLeave(screen.getByTestId("video-card-preview"));
    await act(async () => {});
    expect(apiMocks.getWatchProgress.mock.calls[0][1].aborted).toBe(true);
    expect(media.play).not.toHaveBeenCalled();
  });

  it("plays from zero if history stalls and ignores a late response", async () => {
    const pending = Promise.withResolvers<{ position_seconds: number }>();
    apiMocks.getWatchProgress.mockReturnValue(pending.promise);
    renderPreview({ mode: "resume" });
    const media = hoverUntilActive();
    fireEvent.loadedMetadata(media);
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(media.play).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve({ position_seconds: 42 }));
    expect(media.currentTime).toBe(0);
  });

  it("retries muted if the browser blocks sound without erasing the choice", async () => {
    window.sessionStorage.setItem(VIDEO_CARD_PREVIEW_AUDIO_KEY, "audible");
    vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(new DOMException("", "NotAllowedError"));
    renderPreview();
    const media = hoverUntilActive();
    await act(async () => {});
    expect(media.play).toHaveBeenCalledTimes(2);
    expect(media.muted).toBe(true);
    expect(window.sessionStorage.getItem(VIDEO_CARD_PREVIEW_AUDIO_KEY)).toBe("audible");
    fireEvent.click(screen.getByRole("button", { name: "Unmute preview" }));
    expect(media.muted).toBe(false);
  });

  it("discovers and blob-loads the first caption only after preview activation", async () => {
    apiMocks.getCaptions.mockResolvedValue({
      captions: [
        { language: "en", label: "English", created_at: "2026-07-13T00:00:00Z" },
        { language: "fr", label: "French", created_at: "2026-07-13T00:00:00Z" },
      ],
    });
    const captionFetch = vi.fn().mockResolvedValue({
      ok: true,
      text: () => Promise.resolve("WEBVTT\n\n00:00.000 --> 00:01.000\nHello"),
    });
    vi.stubGlobal("fetch", captionFetch);
    const view = renderPreview({ captions: undefined });

    expect(apiMocks.getCaptions).not.toHaveBeenCalled();
    hoverUntilActive();
    await act(async () => {
      // Caption list -> VTT text -> blob URL -> React state.
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(apiMocks.getCaptions).toHaveBeenCalledTimes(1);
    expect(captionFetch).toHaveBeenCalledTimes(1);
    expect(captionFetch.mock.calls[0][0]).toBe(
      "http://api.test/api/v1/videos/v1/captions/en",
    );
    const track = screen.getByTestId("video-card-preview-media").querySelector("track");
    expect(track?.getAttribute("src")).toBe("blob:preview-caption");
    expect(track?.getAttribute("srclang")).toBe("en");
    expect((track as HTMLTrackElement | null)?.default).toBe(true);
    expect(window.URL.createObjectURL).toHaveBeenCalledTimes(1);

    view.unmount();
    expect(window.URL.revokeObjectURL).toHaveBeenCalledWith("blob:preview-caption");
  });

  it("seeks inside the card and shows the exact hovered time without faking a storyboard", () => {
    const parentClick = vi.fn();
    render(
      <div onClick={parentClick}>
        <VideoCardPreview {...BASE_PROPS} />
      </div>,
    );
    const media = hoverUntilActive();
    const timeline = screen.getByRole("slider", { name: "Preview timeline" });
    vi.spyOn(timeline, "getBoundingClientRect").mockReturnValue({
      x: 10,
      y: 0,
      left: 10,
      top: 0,
      right: 210,
      bottom: 36,
      width: 200,
      height: 36,
      toJSON: () => ({}),
    });

    fireEvent.pointerMove(timeline, { clientX: 110, pointerType: "mouse" });
    expect(screen.getByText("1:00")).toBeTruthy();
    expect(screen.queryByTestId("video-card-preview-storyboard")).toBeNull();

    fireEvent.pointerDown(timeline, { clientX: 160, pointerType: "mouse", button: 0 });
    expect(media.currentTime).toBe(90);
    expect(screen.getByRole("link").getAttribute("href")).toBe("/videos/v1?t=90");
    expect(timeline.getAttribute("aria-valuenow")).toBe("90");
    fireEvent.click(timeline);
    expect(parentClick).not.toHaveBeenCalled();
  });

  it("uses the exact storyboard tile under the timeline pointer when one is available", () => {
    const activate = vi.fn();
    const cueAt = vi.fn(() => ({ start: 50, end: 70, x: 160, y: 90, w: 160, h: 90 }));
    storyboardState.current = {
      activate,
      cueAt,
      spriteUrl: "/storyboard.jpg",
    };
    renderPreview({ hasStoryboard: true });
    hoverUntilActive();
    const timeline = screen.getByRole("slider", { name: "Preview timeline" });
    vi.spyOn(timeline, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 200,
      bottom: 36,
      width: 200,
      height: 36,
      toJSON: () => ({}),
    });

    fireEvent.pointerMove(timeline, { clientX: 100, pointerType: "mouse" });
    expect(activate).toHaveBeenCalled();
    expect(cueAt).toHaveBeenCalledWith(60);
    const tile = screen.getByTestId("video-card-preview-storyboard");
    expect(tile.style.backgroundImage).toContain("/storyboard.jpg");
    expect(tile.style.backgroundPosition).toBe("-160px -90px");
  });

  it("counts down the seconds remaining while playing and scrubbing", () => {
    renderPreview();
    const media = hoverUntilActive();
    const remaining = screen.getByTestId("preview-remaining");
    expect(remaining.textContent).toBe("2:00");
    media.currentTime = 4.2;
    fireEvent.timeUpdate(media);
    expect(remaining.textContent).toBe("1:56");
    fireEvent.keyDown(screen.getByRole("slider"), { key: "ArrowRight" });
    expect(remaining.textContent).toBe("1:51");
    fireEvent.pointerLeave(screen.getByTestId("video-card-preview"));
    expect(screen.queryByTestId("preview-remaining")).toBeNull();
  });

  it("supports keyboard seeking without bubbling a card activation", () => {
    const parentKeyDown = vi.fn();
    render(
      <div onKeyDown={parentKeyDown}>
        <VideoCardPreview {...BASE_PROPS} />
      </div>,
    );
    const media = hoverUntilActive();
    media.currentTime = 20;
    fireEvent.timeUpdate(media);
    const timeline = screen.getByRole("slider", { name: "Preview timeline" });

    fireEvent.keyDown(timeline, { key: "ArrowRight" });
    expect(media.currentTime).toBe(25);
    expect(parentKeyDown).not.toHaveBeenCalled();
  });

  it("activates from keyboard focus and stays mounted while focus moves through its controls", () => {
    render(
      <div>
        <VideoCardPreview {...BASE_PROPS} />
        <button type="button">Outside</button>
      </div>,
    );
    const surface = screen.getByTestId("video-card-preview");
    fireEvent.focus(screen.getByRole("link", { name: "A previewable video" }));
    expect(screen.getByTestId("video-card-preview-media")).toBeTruthy();

    act(() => screen.getByRole("slider", { name: "Preview timeline" }).focus());
    fireEvent.pointerLeave(surface, { pointerType: "mouse" });
    expect(screen.getByTestId("video-card-preview-media")).toBeTruthy();

    act(() => screen.getByRole("button", { name: "Outside" }).focus());
    expect(screen.queryByTestId("video-card-preview-media")).toBeNull();
  });
});
