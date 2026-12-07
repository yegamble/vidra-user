// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef, type ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Video } from "@/lib/api";
import type { VastDocument } from "@/lib/vast";
import { resetPlayerSettings } from "@/lib/player-settings";
import { VideoPlayer } from "@/components/player/VideoPlayer";
const mocks = vi.hoisted(() => ({ loadVast: vi.fn(), trackVast: vi.fn(), markVastPlayed: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {} }), usePathname: () => "/" }));
vi.mock("@/lib/instance-defaults", async original => ({ ...await original<typeof import("@/lib/instance-defaults")>(), primeInstanceDefaults() {} }));
vi.mock("@/lib/vast-client", () => ({ loadVast: mocks.loadVast, trackVast: mocks.trackVast }));
vi.mock("@/lib/vast-cooldown", () => ({ canPlayVast: () => true, markVastPlayed: mocks.markVastPlayed }));
vi.mock("@/lib/use-playback-engine", () => ({ useHlsPlayback: (...args: unknown[]) => ({ src: args[6] ? undefined : "/content.mp4", mode: "progressive", levels: [],
  audioTracks: [], setAudioTrack() {}, currentAudioTrack: "", currentQuality: "auto", setQuality() {}, retry() {} }) }));
const VIDEO = { id: "one", title: "Content", privacy: "public", state: "published", duration_seconds: 120 } as Video;
const AD: VastDocument = { mediaUrl: "https://ads.test/ad.mp4", duration: 10, skipAfter: null, impressions: [], errors: [], tracking: {}, clickTracking: [] };
function Harness(props: Pick<ComponentProps<typeof VideoPlayer>, "adBreaks">) {
  const ref = useRef<HTMLVideoElement | null>(null);
  return <VideoPlayer video={VIDEO} videoRef={ref} startAt={null} {...props} />;
}
let resolveAd: (ad: VastDocument | null) => void;
beforeEach(() => {
  vi.useFakeTimers(); localStorage.clear();
  mocks.loadVast.mockImplementation(() => new Promise(resolve => { resolveAd = resolve; }));
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) {
    Object.defineProperty(this, "paused", { configurable: true, value: false }); this.dispatchEvent(new Event("play")); return Promise.resolve(); });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (this: HTMLMediaElement) { Object.defineProperty(this, "paused", { configurable: true, value: true }); });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks(); vi.useRealTimers(); resetPlayerSettings(); });

// The engine is withheld until the pre-roll is over, so the element has no duration when this click lands.
it("keeps a seek-bar click made before first play through a pre-roll", async () => {
  render(<Harness adBreaks={{ before: "/vast" }} />);
  const video = screen.getByTestId("content-video") as HTMLVideoElement;
  expect(video.hasAttribute("src")).toBe(false);
  // Safari's fastSeek is dropped on an element with no media; only a currentTime write survives as the start position.
  const fastSeek = vi.fn();
  Object.assign(video, { fastSeek });
  const slider = screen.getByRole("slider", { name: "Seek" });
  Object.assign(slider, { getBoundingClientRect: () => ({ left: 0, width: 200 }), setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() });
  const pointer = (type: string) => {
    const event = new Event(type, { bubbles: true });
    Object.assign(event, { button: 0, pointerId: 1, pointerType: "mouse", clientX: 150 });
    fireEvent(slider, event);
  };
  pointer("pointerdown"); pointer("pointerup");
  expect(fastSeek).not.toHaveBeenCalled();
  expect(video.currentTime).toBe(90);
  fireEvent.click(screen.getByRole("button", { name: "Play" }));
  await act(async () => { resolveAd(AD); });
  fireEvent.ended(screen.getByRole("region", { name: "Advertisement" }).querySelector("video")!);
  video.currentTime = 0; // a fresh source starts at 0
  fireEvent.loadStart(video); fireEvent.loadedMetadata(video);
  expect(video.currentTime).toBe(90);
});

it("bounds arrow-key seeks and shows the total before the element knows its duration", () => {
  render(<Harness adBreaks={{ before: "/vast" }} />);
  const video = screen.getByTestId("content-video") as HTMLVideoElement;
  const slider = screen.getByRole("slider", { name: "Seek" });
  expect(screen.getByText("2:00")).toBeTruthy();
  for (let i = 0; i < 40; i++) fireEvent.keyDown(slider, { key: "ArrowRight" });
  expect(video.currentTime).toBe(120);
});
