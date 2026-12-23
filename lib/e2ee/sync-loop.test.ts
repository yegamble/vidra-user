// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { setE2EEUser } from "./session";
import { runSyncLoop } from "./sync-loop";

vi.mock("@/lib/api", () => ({ api: { syncHistory: vi.fn() } }));
const relay = vi.mocked(api.syncHistory);
const sync = { request: vi.fn(), answer: vi.fn(), receive: vi.fn() };
const item = { device_id: "new", request: "signed" };
beforeEach(() => {
  vi.useFakeTimers();
  setE2EEUser("me");
  sync.request.mockResolvedValue("local");
  relay.mockResolvedValue({ pending: [] });
});
afterEach(() => { setE2EEUser(null); vi.resetAllMocks(); vi.useRealTimers(); });

it("receives one delivery and answers pending peers independently", async () => {
  const delivery = { device_id: "source", request: "local", ciphertext: "sealed" };
  relay.mockResolvedValueOnce({ pending: [{ ...item, device_id: "bad" }, item], delivery });
  sync.answer.mockRejectedValueOnce(new Error()).mockResolvedValueOnce("reply");
  const stop = runSyncLoop("me", "here", () => sync);
  await vi.advanceTimersByTimeAsync(1);
  expect(sync.receive).toHaveBeenCalledWith("source", "local", "sealed");
  expect(relay).toHaveBeenLastCalledWith({
    device_id: "here", target_device_id: "new", request: "signed", ciphertext: "reply",
  }, expect.any(AbortSignal));
  stop();
  await vi.advanceTimersByTimeAsync(60000);
  expect(relay).toHaveBeenCalledTimes(2);
});

it("retries a missed poll, never overlaps and cancels work on sign-out", async () => {
  let done!: (payload: string) => void;
  relay.mockRejectedValueOnce(new Error()).mockResolvedValueOnce({ pending: [item] });
  sync.answer.mockImplementation(() => new Promise<string>(resolve => { done = resolve; }));
  runSyncLoop("me", "here", () => sync);
  await vi.advanceTimersByTimeAsync(90000);
  expect(relay).toHaveBeenCalledTimes(2);
  setE2EEUser("other");
  done("reply");
  await vi.advanceTimersByTimeAsync(90000);
  expect(relay).toHaveBeenCalledTimes(2);
  expect(relay.mock.calls[0][1]?.aborted).toBe(true);
});
