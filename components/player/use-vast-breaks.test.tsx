// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { loadVast } from "@/lib/vast-client";
import { canPlayVast } from "@/lib/vast-cooldown";
import { useVastBreaks } from "./use-vast-breaks";

vi.mock("@/lib/vast-client", () => ({ loadVast: vi.fn() }));
vi.mock("@/lib/vast-cooldown", () => ({ canPlayVast: vi.fn(() => true) }));
afterEach(() => vi.restoreAllMocks());

function setup(offsetPercent = 0, stopAt: number | null = null, post: string | null = "https://ads.test/post") {
  const el = document.createElement("video");
  Object.defineProperty(el, "paused", { configurable: true, value: false });
  Object.defineProperty(el, "duration", { configurable: true, value: 120 });
  vi.spyOn(el, "pause").mockImplementation(() => {});
  vi.spyOn(el, "play").mockResolvedValue();
  const ref = { current: el };
  const hook = renderHook(() => useVastBreaks(ref, "v1", "https://ads.test/mid", 30, post, 0, 0, offsetPercent, stopAt));
  return { el, ...hook };
}

it("pauses mid-roll at its configured position and resumes once after failure", async () => {
  let resolve!: (ad: null) => void;
  vi.mocked(loadVast).mockImplementation(() => new Promise(r => { resolve = r; }));
  const { el, result } = setup();
  act(() => { el.currentTime = 31; el.dispatchEvent(new Event("timeupdate")); });
  expect(result.current.active).toBe(true);
  expect(el.pause).toHaveBeenCalled();
  act(() => { el.currentTime = 70; el.dispatchEvent(new Event("seeking")); });
  expect(el.currentTime).toBe(31);
  await act(async () => resolve(null));
  expect(result.current.active).toBe(false);
  expect(el.play).toHaveBeenCalledTimes(1);
  act(() => el.dispatchEvent(new Event("timeupdate")));
  expect(loadVast).toHaveBeenCalledTimes(1);
});

it("holds content-ended listeners until the post-roll finishes", async () => {
  vi.mocked(loadVast).mockResolvedValue({ mediaUrl: "https://ads.test/ad.mp4" } as never);
  const { el, result } = setup();
  const ended = vi.fn();
  el.addEventListener("ended", ended);
  act(() => el.dispatchEvent(new Event("ended")));
  await waitFor(() => expect(result.current.ad).not.toBeNull());
  expect(ended).not.toHaveBeenCalled();
  act(() => result.current.finish());
  expect(ended).toHaveBeenCalledTimes(1);
  expect(el.play).not.toHaveBeenCalled();
});

it("keeps an active break finishable after settings change and honors explicit pause", async () => {
  vi.mocked(loadVast).mockResolvedValue({ mediaUrl: "https://ads.test/ad.mp4" } as never);
  const el = document.createElement("video");
  Object.defineProperty(el, "paused", { value: false });
  Object.defineProperty(el, "duration", { value: 120 });
  vi.spyOn(el, "pause").mockImplementation(() => {});
  vi.spyOn(el, "play").mockResolvedValue();
  const ref = { current: el };
  const { result, rerender } = renderHook(({ url }) => useVastBreaks(ref, "v1", url, 30, null),
    { initialProps: { url: "https://ads.test/mid" as string | null } });
  act(() => { el.currentTime = 40; el.dispatchEvent(new Event("timeupdate")); });
  await waitFor(() => expect(result.current.ad).not.toBeNull());
  rerender({ url: null });
  act(() => { el.currentTime = 90; el.dispatchEvent(new Event("vidra:pause-request")); result.current.finish(); });
  expect(result.current.active).toBe(false);
  expect(el.currentTime).toBe(40);
  expect(el.play).not.toHaveBeenCalled();
});

it("does not request a mid-roll for a video below the configured minimum", () => {
  vi.mocked(loadVast).mockClear();
  const el = document.createElement("video");
  Object.defineProperty(el, "paused", { value: false });
  Object.defineProperty(el, "duration", { value: 120 });
  const ref = { current: el };
  renderHook(() => useVastBreaks(ref, "short", "https://ads.test/mid", 30, null, 600));
  act(() => { el.currentTime = 60; el.dispatchEvent(new Event("timeupdate")); });
  expect(loadVast).not.toHaveBeenCalled();
});

it("cancels an abandoned break without resuming or ending content", async () => {
  vi.mocked(loadVast).mockImplementation(() => new Promise(() => {}));
  const { el, unmount } = setup();
  act(() => el.dispatchEvent(new Event("ended")));
  const signal = vi.mocked(loadVast).mock.calls.at(-1)![1];
  unmount();
  expect(signal.aborted).toBe(true);
  expect(el.play).not.toHaveBeenCalled();
});

it("preserves embed looping after a post-roll without emitting content-ended", async () => {
  vi.mocked(loadVast).mockResolvedValue({ mediaUrl: "https://ads.test/ad.mp4" } as never);
  const { el, result } = setup();
  el.loop = true;
  act(() => el.dispatchEvent(new Event("loadedmetadata")));
  expect(el.loop).toBe(false);
  const ended = vi.fn();
  el.addEventListener("ended", ended);
  act(() => el.dispatchEvent(new Event("ended")));
  await waitFor(() => expect(result.current.ad).not.toBeNull());
  act(() => result.current.finish());
  expect(el.loop).toBe(true);
  expect(el.currentTime).toBe(0);
  expect(ended).not.toHaveBeenCalled();
  expect(el.play).toHaveBeenCalledTimes(1);
  act(() => el.dispatchEvent(new Event("timeupdate")));
  expect(el.loop).toBe(true);
});

it("uses the actual media duration for a percentage rather than metadata-derived seconds", () => {
  vi.mocked(loadVast).mockClear().mockImplementation(() => new Promise(() => {}));
  const { el, result } = setup(50);
  act(() => { el.currentTime = 30; el.dispatchEvent(new Event("timeupdate")); });
  expect(loadVast).not.toHaveBeenCalled();
  Object.defineProperty(el, "duration", { value: 240 });
  act(() => { el.currentTime = 60; el.dispatchEvent(new Event("timeupdate")); });
  expect(loadVast).not.toHaveBeenCalled();
  act(() => { el.currentTime = 120; el.dispatchEvent(new Event("timeupdate")); });
  expect(result.current.active).toBe(true);
  expect(loadVast).toHaveBeenCalledExactlyOnceWith("https://ads.test/mid", expect.any(AbortSignal), expect.any(Function));
});

it("leaves 100 percent to the post-roll without requesting a duplicate mid-roll", async () => {
  vi.mocked(loadVast).mockClear().mockResolvedValue({ mediaUrl: "https://ads.test/ad.mp4" } as never);
  const { el, result } = setup(100);
  act(() => { el.currentTime = 120; el.dispatchEvent(new Event("timeupdate")); });
  expect(loadVast).not.toHaveBeenCalled();
  const ended = vi.fn();
  el.addEventListener("ended", ended);
  act(() => el.dispatchEvent(new Event("ended")));
  await waitFor(() => expect(result.current.ad).not.toBeNull());
  expect(loadVast).toHaveBeenCalledExactlyOnceWith("https://ads.test/post", expect.any(AbortSignal), expect.any(Function));
  expect(ended).not.toHaveBeenCalled();
  act(() => result.current.finish());
  expect(ended).toHaveBeenCalledOnce();
});

it.each([[20, 30], [30, 30], [40, 45]])("leaves clip stop %s visible to the embed at content time %s", (stopAt, at) => {
  vi.mocked(loadVast).mockClear().mockImplementation(() => new Promise(() => {}));
  const { el, result } = setup(0, stopAt);
  const onTime = vi.fn();
  el.addEventListener("timeupdate", onTime);
  act(() => { el.currentTime = at; el.dispatchEvent(new Event("timeupdate")); });
  expect(loadVast).not.toHaveBeenCalled();
  expect(result.current.active).toBe(false);
  expect(onTime).toHaveBeenCalledOnce();
});

it("still requests a mid-roll before the clip stop", () => {
  vi.mocked(loadVast).mockClear().mockImplementation(() => new Promise(() => {}));
  const { el, result } = setup(0, 40);
  act(() => { el.currentTime = 30; el.dispatchEvent(new Event("timeupdate")); });
  expect(result.current.active).toBe(true);
  expect(loadVast).toHaveBeenCalledExactlyOnceWith("https://ads.test/mid", expect.any(AbortSignal), expect.any(Function));
});

function repeating(interval = 900, cooldown = 0) {
  vi.mocked(loadVast).mockClear().mockResolvedValue(null);
  const el = document.createElement("video");
  Object.defineProperty(el, "paused", { configurable: true, value: false });
  Object.defineProperty(el, "duration", { configurable: true, value: 3600 });
  vi.spyOn(el, "pause").mockImplementation(() => {});
  vi.spyOn(el, "play").mockResolvedValue();
  const ref = { current: el };
  const hook = renderHook(({ id }) => useVastBreaks(ref, id, "https://ads.test/mid", 300, null, 0, cooldown, 0, null, interval),
    { initialProps: { id: "long" } });
  const playTo = async (time: number) => { await act(async () => { el.currentTime = time; el.dispatchEvent(new Event("timeupdate")); }); };
  return { el, playTo, ...hook };
}

it.each(["empty", "failed"])("waits five minutes after the %s mid-roll request before pausing for a new slot", async (outcome) => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(0);
  const { el, playTo } = repeating(60);
  if (outcome === "failed") vi.mocked(loadVast).mockRejectedValueOnce(new Error());
  const suppressed: unknown[] = [];
  const record = (e: Event) => {
    const detail = (e as CustomEvent).detail;
    if (detail.stage === "retry_delay") suppressed.push(detail);
  };
  window.addEventListener("vidra:vast", record);
  try {
    await playTo(300);
    await playTo(360);
    clock.mockReturnValue(299_999);
    await playTo(1_200); // seeking ahead cannot bypass the delay
    expect(el.pause).toHaveBeenCalledOnce();
    expect(el.play).toHaveBeenCalledOnce();
    clock.mockReturnValue(300_000);
    await playTo(420);
    await playTo(1_201); // no deferred break
    expect(loadVast).toHaveBeenCalledOnce();
    await playTo(1_260);
    expect(loadVast).toHaveBeenCalledTimes(2);
    expect(suppressed).toEqual(Array(2).fill({ placement: "mid", surface: "watch", stage: "retry_delay" }));
  } finally { window.removeEventListener("vidra:vast", record); }
});

it("leaves the next video and post-roll eligible during a mid-roll retry delay", async () => {
  const { playTo, rerender, unmount } = repeating(60);
  await playTo(300);
  rerender({ id: "another" });
  await playTo(300);
  expect(loadVast).toHaveBeenCalledTimes(2);
  unmount();
  const { el } = setup();
  await act(async () => { el.currentTime = 31; el.dispatchEvent(new Event("timeupdate")); });
  await act(async () => { el.dispatchEvent(new Event("ended")); });
  expect(loadVast).toHaveBeenLastCalledWith("https://ads.test/post", expect.any(AbortSignal), expect.any(Function));
});

it("does not apply the retry delay after a playable mid-roll", async () => {
  const { playTo, result } = repeating(60);
  vi.mocked(loadVast).mockResolvedValueOnce({ mediaUrl: "https://ads.test/ad.mp4" } as never);
  await playTo(300);
  act(() => result.current.finish());
  await playTo(360);
  expect(loadVast).toHaveBeenCalledTimes(2);
});

it("requests the mid-roll tag again at every interval after the first position", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(0);
  const { playTo } = repeating();
  await playTo(299);
  expect(loadVast).not.toHaveBeenCalled();
  await playTo(300);
  expect(loadVast).toHaveBeenCalledTimes(1);
  await playTo(1199);
  expect(loadVast).toHaveBeenCalledTimes(1);
  clock.mockReturnValue(900_000);
  await playTo(1200);
  expect(loadVast).toHaveBeenCalledTimes(2);
  clock.mockReturnValue(1_800_000);
  await playTo(2100);
  expect(loadVast).toHaveBeenCalledTimes(3);
  await playTo(2100);
  expect(loadVast).toHaveBeenCalledTimes(3);
});

it("keeps a single mid-roll when the interval is 0", async () => {
  const { playTo } = repeating(0);
  await playTo(300);
  await playTo(1200);
  await playTo(3000);
  expect(loadVast).toHaveBeenCalledTimes(1);
});

it("skips a break inside the cooldown instead of deferring it, and plays the next one", async () => {
  vi.mocked(canPlayVast).mockReturnValueOnce(false);
  const { playTo, result } = repeating(900, 300);
  await playTo(300);
  expect(canPlayVast).toHaveBeenLastCalledWith(300);
  expect(loadVast).not.toHaveBeenCalled();
  await playTo(600);
  expect(loadVast).not.toHaveBeenCalled();
  expect(result.current.active).toBe(false);
  await playTo(1200);
  expect(loadVast).toHaveBeenCalledTimes(1);
});

it("plays one break after a seek past several points and none after seeking back", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(0);
  const { playTo } = repeating();
  await playTo(2500);
  expect(loadVast).toHaveBeenCalledTimes(1);
  await playTo(400);
  await playTo(1300);
  await playTo(2600);
  expect(loadVast).toHaveBeenCalledTimes(1);
  clock.mockReturnValue(500_000);
  await playTo(3000);
  expect(loadVast).toHaveBeenCalledTimes(2);
});

it("places no repeat inside the last 60 seconds", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(0);
  const { el, playTo } = repeating();
  Object.defineProperty(el, "duration", { configurable: true, value: 3050 });
  await playTo(2100);
  expect(loadVast).toHaveBeenCalledTimes(1);
  clock.mockReturnValue(940_000);
  await playTo(3040);
  expect(loadVast).toHaveBeenCalledTimes(1);
});

// play() on an ended element restarts it from 0, so a seek to the end that crosses a mid-roll must not resume.
it.each([["https://ads.test/post", 2], [null, 1]])(
  "ends instead of restarting when a seek to the end crosses a mid-roll (post-roll %s)", async (post, requests) => {
    vi.mocked(loadVast).mockResolvedValue({ mediaUrl: "https://ads.test/ad.mp4" } as never);
    const { el, result } = setup(0, null, post);
    const ended = vi.fn();
    el.addEventListener("ended", ended);
    act(() => { el.currentTime = 120; el.dispatchEvent(new Event("timeupdate")); });
    await waitFor(() => expect(result.current.ad).not.toBeNull());
    act(() => el.dispatchEvent(new Event("ended")));
    expect(ended).not.toHaveBeenCalled();
    act(() => result.current.finish());
    expect(loadVast).toHaveBeenCalledTimes(requests);
    if (post) {
      await waitFor(() => expect(result.current.ad).not.toBeNull());
      expect(ended).not.toHaveBeenCalled();
      act(() => result.current.finish());
    }
    expect(ended).toHaveBeenCalledTimes(1);
    expect(el.currentTime).toBe(120);
    expect(el.play).not.toHaveBeenCalled();
  });

it("still resumes a looping element held at its end, and a mid-roll short of the end", async () => {
  vi.mocked(loadVast).mockResolvedValue({ mediaUrl: "https://ads.test/ad.mp4" } as never);
  for (const [time, loop] of [[120, true], [119, false]] as const) {
    const { el, result, unmount } = setup(0, null, null);
    el.loop = loop;
    const ended = vi.fn();
    el.addEventListener("ended", ended);
    act(() => { el.currentTime = time; el.dispatchEvent(new Event("timeupdate")); });
    await waitFor(() => expect(result.current.ad).not.toBeNull());
    act(() => result.current.finish());
    expect(el.play).toHaveBeenCalledTimes(1);
    expect(ended).not.toHaveBeenCalled();
    unmount();
  }
});

it("does not pause or request ads in a hidden tab", () => {
  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  vi.mocked(loadVast).mockClear();
  const { el } = setup();
  act(() => { el.currentTime = 31; el.dispatchEvent(new Event("timeupdate")); el.dispatchEvent(new Event("ended")); });
  expect(loadVast).not.toHaveBeenCalled();
  expect(el.pause).not.toHaveBeenCalled();
});

it("tracks the return to content separately from the initial mid-roll play promise", async () => {
  vi.mocked(loadVast).mockResolvedValue(null);
  const { el, unmount } = setup();
  const events: string[] = [];
  const record = (e: Event) => events.push((e as CustomEvent).detail.stage);
  window.addEventListener("vidra:vast", record);
  try {
    await act(async () => { el.currentTime = 31; el.dispatchEvent(new Event("timeupdate")); });
    expect(events.slice(-2)).toEqual(["handoff", "resume"]);
    el.dispatchEvent(new Event("playing"));
    expect(events.at(-1)).toBe("frame_5s");
  } finally { unmount(); window.removeEventListener("vidra:vast", record); }
});
