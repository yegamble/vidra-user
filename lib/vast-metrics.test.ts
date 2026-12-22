// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { loadVast } from "./vast-client";
import { sendVastMetric } from "./google-analytics";
import { allowBreak, requestAd, reportBreak } from "./vast-metrics";

vi.mock("./google-analytics", () => ({ sendVastMetric: vi.fn() }));
vi.mock("./vast-client", () => ({ loadVast: vi.fn() }));
afterEach(() => { vi.clearAllMocks(); vi.restoreAllMocks(); });
const events = () => vi.mocked(sendVastMetric).mock.calls;
it("checks privacy and visibility before reading time limits or requesting a tag", () => {
  window.addEventListener("vidra:vast-policy", e => e.preventDefault(), { once: true });
  expect(allowBreak("pre", "watch")).toBe(false);
  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  expect(allowBreak("mid", "watch")).toBe(false);
  expect(events()).toEqual([["pre", "opportunity"], ["pre", "policy"], ["mid", "opportunity"], ["mid", "hidden"]]);
});
it("keeps the local event anonymous and embedded playback out of analytics", () => {
  const sink = vi.fn();
  window.addEventListener("vidra:vast", e => sink((e as CustomEvent).detail), { once: true });
  reportBreak("post", "embed", "ad_playing");
  expect(sink).toHaveBeenCalledWith({ placement: "post", surface: "embed", stage: "ad_playing" });
  expect(events()).toEqual([]);
});
it("records one terminal result, with no tag parameters in the report", async () => {
  vi.spyOn(performance, "now").mockReturnValueOnce(100).mockReturnValueOnce(6100);
  vi.mocked(loadVast).mockImplementation(async (_, __, report) => { report?.("tag_timeout"); return null; });
  const controller = new AbortController();
  await requestAd("pre", "watch", "/tag?key=secret", controller.signal);
  controller.abort();
  expect(events()).toEqual([["pre", "request"], ["pre", "tag_timeout"], ["pre", "wait_ge_3s"]]);
});
it("separates cancellation from no fill and counts a recovered ad", async () => {
  vi.spyOn(performance, "now").mockReturnValue(10);
  const controller = new AbortController();
  vi.mocked(loadVast).mockImplementationOnce(async () => { controller.abort(); return null; })
    .mockImplementationOnce(async (_, __, report) => { report?.("wrapper_recovered"); return {} as never; });
  await requestAd("mid", "watch", "/test", controller.signal);
  await requestAd("mid", "watch", "/test", new AbortController().signal);
  expect(events()).toEqual([
    ["mid", "request"], ["mid", "cancelled"],
    ["mid", "request"], ["mid", "wrapper_recovered"], ["mid", "playable"], ["mid", "wait_lt_250ms"],
  ]);
});

it.each([
  ["pre", 249, "wait_lt_250ms"],
  ["mid", 250, "wait_250_999ms"],
  ["post", 1000, "wait_1000_2999ms"],
  ["mid", 3000, "wait_ge_3s"],
] as const)("reports only a coarse %s request wait for %d ms", async (placement, ms, stage) => {
  vi.spyOn(performance, "now").mockReturnValueOnce(100).mockReturnValueOnce(100 + ms);
  vi.mocked(loadVast).mockRejectedValueOnce(new Error("private"));
  await requestAd(placement, "watch", "/test", new AbortController().signal);
  expect(events()).toEqual([[placement, "request"], [placement, "tag_error"], [placement, stage]]);
});

it("returns a playable ad even if request timing is unavailable", async () => {
  vi.spyOn(performance, "now").mockImplementation(() => { throw new Error("unavailable"); });
  const ad = { mediaUrl: "/ad.mp4" } as never;
  vi.mocked(loadVast).mockResolvedValueOnce(ad);
  expect(await requestAd("pre", "watch", "/test", new AbortController().signal)).toBe(ad);
  expect(events()).toEqual([["pre", "request"], ["pre", "playable"]]);
});

it("allows the fixed delay and duration stages through the active watch tag", async () => {
  const { syncGoogleAnalytics, sendVastMetric } = await vi.importActual<typeof import("./google-analytics")>("./google-analytics");
  history.replaceState(null, "", "/videos/one");
  window.dataLayer = [];
  const stages = ["retry_delay", "wait_lt_250ms", "wait_250_999ms", "wait_1000_2999ms", "wait_ge_3s"];
  try {
    syncGoogleAnalytics("G-VAST123", location.pathname, "nonce");
    for (const stage of [...stages, "wait_812ms"]) sendVastMetric("mid", stage);
    const queued = window.dataLayer.map(row => Array.from(row as ArrayLike<unknown>)).filter(row => row[0] === "event");
    expect(queued.map(row => row[1])).toEqual(stages.map(stage => `vast_mid_${stage}`));
  } finally {
    syncGoogleAnalytics(null, "/", "nonce");
    history.replaceState(null, "", "/");
  }
});
