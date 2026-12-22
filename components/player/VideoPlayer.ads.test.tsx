// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef, type ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { InstanceAdsProvider } from "@/components/InstanceAdsProvider";
import { EmbedVideo } from "@/components/EmbedPlayer";
import { parseEmbedParams } from "@/lib/embed-params";
import { setInstanceDefaultsForTests } from "@/lib/instance-defaults";
import { StaffDocumentBoundary } from "@/components/StaffDocumentBoundary";
import type { Video } from "@/lib/api";
import type { InstanceResponse } from "@/lib/api/types";
import type { VastDocument } from "@/lib/vast";
import { resetPlayerSettings } from "@/lib/player-settings";
import { VideoPlayer } from "./VideoPlayer";
const mocks = vi.hoisted(() => ({ pathname: "/", loadVast: vi.fn(), trackVast: vi.fn(), markVastPlayed: vi.fn(), engine: vi.fn(),
  onPlay: vi.fn(), onPause: vi.fn(), onTimeUpdate: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {} }), usePathname: () => mocks.pathname }));
vi.mock("@/lib/instance-defaults", async original => ({ ...await original<typeof import("@/lib/instance-defaults")>(), primeInstanceDefaults() {} }));
vi.mock("@/lib/vast-client", () => ({ loadVast: mocks.loadVast, trackVast: mocks.trackVast }));
vi.mock("@/lib/vast-cooldown", () => ({ canPlayVast: () => true, markVastPlayed: mocks.markVastPlayed }));
vi.mock("@/lib/use-playback-engine", () => ({ useHlsPlayback: (...args: unknown[]) => {
  mocks.engine(...args);
  return { src: args[6] ? undefined : "/content.mp4", mode: "progressive", levels: [],
    audioTracks: [], setAudioTrack() {}, currentAudioTrack: "", currentQuality: "auto", setQuality() {}, retry() {} };
} }));
const VIDEO = { id: "one", title: "Content", privacy: "public", state: "published" } as Video;
const AD: VastDocument = { mediaUrl: "https://ads.test/ad.mp4", duration: 10, skipAfter: null,
  impressions: [], errors: [], tracking: {}, clickTracking: [] };
type Options = Pick<ComponentProps<typeof VideoPlayer>, "adBreaks" | "variant" | "autoplay">;
function Harness(props: Options) {
  const ref = useRef<HTMLVideoElement | null>(null);
  return <VideoPlayer video={VIDEO} videoRef={ref} startAt={null} {...props}
    onPlay={mocks.onPlay} onPause={mocks.onPause} onTimeUpdate={mocks.onTimeUpdate} />;
}
it.each(["/admin", "/admin/videos", "/moderation/quarantine", "/mod/reports"])(
  "keeps preroll, midroll and postroll off on %s even with explicit tags", (pathname) => {
    mocks.pathname = pathname;
    const { container } = render(
      <StaffDocumentBoundary isolateScripts={false}>
        <Harness variant="embed" autoplay adBreaks={{ before: "/before", mid: "/mid", midAt: 1, after: "/after" }} />
      </StaffDocumentBoundary>,
    );
    const video = container.querySelector("video")!;
    fireEvent.play(video);
    Object.defineProperty(video, "currentTime", { configurable: true, value: 2 });
    fireEvent.timeUpdate(video);
    fireEvent.ended(video);
    expect(mocks.loadVast).not.toHaveBeenCalled();
    expect(mocks.trackVast).not.toHaveBeenCalled();
  },
);
it("advertises API transport readiness before preroll loads content metadata", () => {
  const { container } = render(<Harness variant="embed" adBreaks={{ before: "/tag.xml" }} />);
  const content = container.querySelector("video")!;
  expect(content.readyState).toBe(0);
  expect(content.dataset.adTransportReady).toBe("true");
  expect(mocks.loadVast).not.toHaveBeenCalled();
});
let resolveAd: (ad: VastDocument | null) => void;
beforeEach(() => {
  mocks.pathname = "/";
  vi.useFakeTimers(); localStorage.clear();
  mocks.loadVast.mockImplementation(() => new Promise(resolve => { resolveAd = resolve; }));
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) {
    Object.defineProperty(this, "paused", { configurable: true, value: false });
    this.dispatchEvent(new Event("play")); return Promise.resolve();
  });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (this: HTMLMediaElement) {
    Object.defineProperty(this, "paused", { configurable: true, value: true });
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks(); vi.useRealTimers(); resetPlayerSettings();
  setInstanceDefaultsForTests(null);
  Reflect.deleteProperty(document, "pictureInPictureElement"); Reflect.deleteProperty(document, "exitPictureInPicture"); });
const content = () => screen.getByTestId("content-video") as HTMLVideoElement;
const adMedia = () => screen.getByRole("region", { name: "Advertisement" }).querySelector("video")!;
const deliver = () => act(async () => { resolveAd(AD); });

it("keeps default playback unchanged, without an ad fetch or extra media element", () => {
  const { container } = render(<Harness />);
  expect(content().getAttribute("src")).toBe("/content.mp4");
  expect(container.querySelectorAll("video")).toHaveLength(1); expect(mocks.loadVast).not.toHaveBeenCalled();
});

it("isolates native external play and ad events from content history until handoff", async () => {
  render(<Harness adBreaks={{ before: "/vast" }} />);
  const video = content(); expect(video.hasAttribute("src")).toBe(false);
  expect(screen.queryByRole("status", { name: "Loading video" })).toBeNull();
  video.currentTime = 75; act(() => { void video.play(); });
  fireEvent.pause(video); // the browser queues the gate's internal pause event
  fireEvent.timeUpdate(video);
  expect(video.paused).toBe(true); expect(mocks.onPlay).not.toHaveBeenCalled();
  expect(mocks.onPause).not.toHaveBeenCalled(); expect(mocks.onTimeUpdate).not.toHaveBeenCalled();
  await deliver(); const ad = adMedia(); fireEvent.playing(ad); ad.currentTime = 5; fireEvent.timeUpdate(ad);
  expect(mocks.markVastPlayed).toHaveBeenCalledOnce(); expect(mocks.onPlay).not.toHaveBeenCalled();
  expect(mocks.onTimeUpdate).not.toHaveBeenCalled(); expect(screen.queryByTestId("player-end-card")).toBeNull();
  fireEvent.ended(ad); expect(content()).toBe(video); expect(video.getAttribute("src")).toBe("/content.mp4");
  video.currentTime = 0; fireEvent.loadStart(video); fireEvent.loadedMetadata(video);
  expect(video.currentTime).toBe(75); expect(mocks.onPlay).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(screen.getByTestId("video-player"));
  fireEvent.ended(video); expect(screen.getByTestId("player-end-card")).toBeTruthy();
});

it("makes content inert during ads, blocks global seeking, and inherits content sound", async () => {
  render(<Harness adBreaks={{ before: "/vast" }} />);
  const video = content(); video.volume = 0.25; video.muted = true; fireEvent.volumeChange(video);
  fireEvent.click(screen.getByRole("button", { name: "Play" })); await deliver();
  const ad = adMedia(); expect(ad.volume).toBe(0.25); expect(ad.muted).toBe(true);
  expect(screen.getByTestId("player-content").hasAttribute("inert")).toBe(true);
  expect(screen.getByTestId("player-content").getAttribute("aria-hidden")).toBe("true");
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Play advertisement");
  const calls = vi.mocked(video.play).mock.calls.length;
  for (const key of ["j", "5", " "]) fireEvent.keyDown(document.body, { key });
  expect(video.currentTime).toBe(0); expect(vi.mocked(video.play).mock.calls).toHaveLength(calls);
});

it("holds embed autoplay through pending config until an explicit start", async () => {
  const view = render(<Harness variant="embed" autoplay adBreaks={{ pending: true }} />);
  expect(content().hasAttribute("src")).toBe(false); expect(mocks.loadVast).not.toHaveBeenCalled();
  view.rerender(<Harness variant="embed" autoplay adBreaks={{ before: "/vast" }} />);
  expect(mocks.loadVast).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Play" }));
  expect(mocks.loadVast).toHaveBeenCalledOnce(); await deliver();
  expect(adMedia()).toBeTruthy(); expect(mocks.onPlay).not.toHaveBeenCalled();
});

it("requires a fresh play action even when start-on-open is enabled", () => {
  resetPlayerSettings();
  setInstanceDefaultsForTests({ player_autoplay: true });
  render(<Harness adBreaks={{ before: "/ad" }} />);
  expect(mocks.loadVast).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Play" }));
  expect(mocks.loadVast).toHaveBeenCalledOnce();
});

it("renders mid/post ads without an early end card and releases the real content end afterward", async () => {
  render(<Harness adBreaks={{ mid: "/mid", midAt: 60, after: "/after" }} />);
  const video = content(); Object.defineProperty(video, "duration", { value: 120 });
  act(() => { void video.play(); }); video.currentTime = 60; fireEvent.timeUpdate(video); await deliver();
  expect(video.paused).toBe(true); fireEvent.ended(adMedia()); expect(video.paused).toBe(false);
  expect(screen.queryByTestId("player-end-card")).toBeNull();
  fireEvent.ended(video); expect(screen.queryByTestId("player-end-card")).toBeNull(); await deliver();
  expect(mocks.loadVast.mock.calls.map(([url]) => url)).toEqual(["/mid", "/after"]);
  fireEvent.ended(adMedia()); expect(screen.getByTestId("player-end-card")).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Replay" }));
});

it.each(["standard", "Safari"])("exits content picture-in-picture before showing an ad (%s)", async mode => {
  render(<Harness adBreaks={{ before: "/vast" }} />);
  const video = content(), exit = vi.fn().mockResolvedValue(undefined);
  if (mode === "standard") {
    Object.defineProperty(document, "pictureInPictureElement", { configurable: true, value: video });
    Object.defineProperty(document, "exitPictureInPicture", { configurable: true, value: exit });
  } else Object.assign(video, { webkitPresentationMode: "picture-in-picture", webkitSetPresentationMode: exit });
  fireEvent.click(screen.getByRole("button", { name: "Play" })); await deliver();
  if (mode === "standard") expect(exit).toHaveBeenCalledOnce(); else expect(exit).toHaveBeenCalledWith("inline");
  Reflect.deleteProperty(document, "pictureInPictureElement"); Reflect.deleteProperty(document, "exitPictureInPicture");
});

type Ads = NonNullable<InstanceResponse["ads"]>;
const INSTANCE_ADS: Ads = { enabled: true, vast_tag_url: "/pre", midroll_tag_url: "", midroll_offset_seconds: 300,
  postroll_tag_url: "", midroll_min_duration_seconds: 0, cooldown_seconds: 0, embed_enabled: true, controls: true,
  skip_after_seconds: 5, midroll_offset_percent: 0, midroll_interval_seconds: 0, skip_countdown: "Skip in {seconds}…",
  skip_label: "Skip ad", remaining_message: "This ad will end in {seconds}" };
const withInstanceAds = (ads: Partial<Ads>, props: Options = {}) =>
  render(<InstanceAdsProvider ads={{ ...INSTANCE_ADS, ...ads }}><Harness {...props} /></InstanceAdsProvider>);
async function startPreroll(ad: Partial<VastDocument> = {}) {
  fireEvent.click(screen.getByRole("button", { name: "Play" }));
  await act(async () => { resolveAd({ ...AD, ...ad }); });
  const media = adMedia(); fireEvent.playing(media);
  return (time: number) => { media.currentTime = time; fireEvent.timeUpdate(media); };
}
function playContent(duration: number) {
  const video = content(); Object.defineProperty(video, "duration", { configurable: true, value: duration });
  act(() => { void video.play(); });
  return async (time: number) => {
    video.currentTime = time; fireEvent.timeUpdate(video);
    // No fill: the break ends at once and content resumes.
    if (mocks.loadVast.mock.calls.length && video.paused) await act(async () => { resolveAd(null); });
  };
}
const MID = { vast_tag_url: "", midroll_tag_url: "/mid" };

it("places the instance mid-roll by percentage, not by the seconds offset", async () => {
  withInstanceAds({ ...MID, midroll_offset_percent: 50 });
  const playTo = playContent(1000);
  await playTo(300); expect(mocks.loadVast).not.toHaveBeenCalled();
  await playTo(499); expect(mocks.loadVast).not.toHaveBeenCalled();
  await playTo(500); expect(mocks.loadVast.mock.calls.map(([url]) => url)).toEqual(["/mid"]);
});

it("repeats the instance mid-roll at the configured interval", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(0);
  withInstanceAds({ ...MID, midroll_interval_seconds: 900 });
  const playTo = playContent(3600);
  await playTo(300); expect(mocks.loadVast).toHaveBeenCalledTimes(1);
  // Let wall time pass after each empty response, as in uninterrupted playback.
  clock.mockReturnValue(899_000);
  await playTo(1199); expect(mocks.loadVast).toHaveBeenCalledTimes(1);
  await playTo(1200); expect(mocks.loadVast).toHaveBeenCalledTimes(2);
  clock.mockReturnValue(2_700_000);
  await playTo(3000); expect(mocks.loadVast).toHaveBeenCalledTimes(3);
});

it("keeps one instance mid-roll when the server sends no interval", async () => {
  const legacy: Partial<Ads> = { ...INSTANCE_ADS, ...MID }; delete legacy.midroll_interval_seconds;
  render(<InstanceAdsProvider ads={legacy as Ads}><Harness /></InstanceAdsProvider>);
  const playTo = playContent(3600);
  await playTo(300); await playTo(1200); await playTo(3000);
  expect(mocks.loadVast).toHaveBeenCalledTimes(1);
});

it("applies the instance skip delay to an ad that carries no skip offset", async () => {
  withInstanceAds({ skip_after_seconds: 3 });
  const adTo = await startPreroll();
  adTo(2); expect(screen.queryByRole("button", { name: "Skip ad" })).toBeNull();
  adTo(3); expect(screen.getByRole("button", { name: "Skip ad" })).toBeTruthy();
});

it("disables skipping when the instance skip delay is 0, even for a skippable ad", async () => {
  withInstanceAds({ skip_after_seconds: 0 });
  const adTo = await startPreroll({ skipAfter: 1 });
  adTo(8); expect(screen.queryByRole("button", { name: "Skip ad" })).toBeNull();
});

it("hides the ad transport while playing when instance controls are off", async () => {
  withInstanceAds({ controls: false });
  await startPreroll();
  expect(screen.queryByRole("button", { name: "Mute advertisement" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Pause advertisement" })).toBeNull();
});

it("shows the ad transport by default", async () => {
  withInstanceAds({});
  await startPreroll();
  expect(screen.getByRole("button", { name: "Mute advertisement" })).toBeTruthy();
});

it("renders the instance's custom ad labels", async () => {
  withInstanceAds({ skip_after_seconds: 2, skip_countdown: "Wait {seconds}", skip_label: "Jump ahead", remaining_message: "Back in {seconds}" });
  const adTo = await startPreroll();
  adTo(1); expect(screen.getByText("Wait 1")).toBeTruthy(); expect(screen.getByText("Back in 9")).toBeTruthy();
  adTo(2); expect(screen.getByRole("button", { name: "Jump ahead" })).toBeTruthy();
});

it("requests no tag in an embed when the instance turns embed ads off", () => {
  withInstanceAds({ embed_enabled: false }, { variant: "embed", autoplay: true });
  expect(mocks.loadVast).not.toHaveBeenCalled();
  expect(content().play).toHaveBeenCalledOnce();
  expect(content().getAttribute("src")).toBe("/content.mp4");
});

it("does not let an embed's canplay event auto-start a mid/post-only placement", () => {
  render(<InstanceAdsProvider ads={{ ...INSTANCE_ADS, ...MID, postroll_tag_url: "/post" }}>
    <EmbedVideo video={VIDEO} params={parseEmbedParams("?autoplay=1")} playbackToken={null} />
  </InstanceAdsProvider>);
  fireEvent.canPlay(content());
  expect(content().play).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Play" }));
  expect(content().play).toHaveBeenCalledOnce();
});

it("still runs ads on the watch page when embed ads are off, and in embeds when they are on", () => {
  withInstanceAds({ embed_enabled: false });
  fireEvent.click(screen.getByRole("button", { name: "Play" }));
  expect(mocks.loadVast).toHaveBeenCalledOnce();
  cleanup(); mocks.loadVast.mockClear();
  withInstanceAds({ embed_enabled: true }, { variant: "embed", autoplay: true });
  expect(mocks.loadVast).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Play" }));
  expect(mocks.loadVast).toHaveBeenCalledOnce();
});

it("retains a single impression across embed transport pause and resume", async () => {
  render(<Harness variant="embed" adBreaks={{ before: "/vast" }} />);
  const command = (action: string) => act(() => {
    content().dispatchEvent(new Event(`vidra:${action}-request`, { cancelable: true }));
  });
  command("play"); await deliver();
  const video = adMedia();
  fireEvent.playing(video);
  command("pause");
  expect(video.paused).toBe(true);
  command("play");
  expect(adMedia()).toBe(video);
  expect(video.paused).toBe(false);
  fireEvent.playing(video);
  expect(mocks.loadVast).toHaveBeenCalledOnce();
  expect(mocks.markVastPlayed).toHaveBeenCalledOnce();
});
