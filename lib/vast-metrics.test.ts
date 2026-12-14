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
  vi.mocked(loadVast).mockImplementation(async (_, __, report) => { report?.("tag_timeout"); return null; });
  const controller = new AbortController();
  await requestAd("pre", "watch", "/tag?key=secret", controller.signal);
  controller.abort();
  expect(events()).toEqual([["pre", "request"], ["pre", "tag_timeout"]]);
});
it("separates cancellation from no fill and counts a recovered ad", async () => {
  const controller = new AbortController();
  vi.mocked(loadVast).mockImplementationOnce(async () => { controller.abort(); return null; })
    .mockImplementationOnce(async (_, __, report) => { report?.("wrapper_recovered"); return {} as never; });
  await requestAd("mid", "watch", "/test", controller.signal);
  await requestAd("mid", "watch", "/test", new AbortController().signal);
  expect(events()).toEqual([["mid", "request"], ["mid", "cancelled"], ["mid", "request"], ["mid", "wrapper_recovered"], ["mid", "playable"]]);
});
