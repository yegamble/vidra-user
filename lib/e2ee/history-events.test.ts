import { expect, it, vi } from "vitest";
import { notifyHistoryImported, onHistoryImported } from "./history-events";

it("invalidates only the matching account across tabs and sends no history", async () => {
  vi.resetModules();
  const otherTab = await import("./history-events");
  const send = vi.spyOn(BroadcastChannel.prototype, "postMessage");
  const local = vi.fn(), remote = vi.fn(), otherUser = vi.fn();
  const stop = [onHistoryImported("a", local), otherTab.onHistoryImported("a", remote), otherTab.onHistoryImported("b", otherUser)];
  try {
    notifyHistoryImported("a");
    expect(local).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith(null);
    await vi.waitFor(() => expect(remote).toHaveBeenCalledOnce());
    expect(otherUser).not.toHaveBeenCalled();
    expect(local).toHaveBeenCalledOnce();
    stop.shift()!();
    notifyHistoryImported("a"); // The importing tab has navigated away from Messages.
    await vi.waitFor(() => expect(remote).toHaveBeenCalledTimes(2));
    expect(local).toHaveBeenCalledOnce();
  } finally {
    stop.forEach((dispose) => dispose());
    send.mockRestore();
  }
});

it("refreshes local threads without BroadcastChannel", () => {
  vi.stubGlobal("BroadcastChannel", undefined);
  const local = vi.fn();
  const stop = onHistoryImported("a", local);
  try {
    notifyHistoryImported("a");
    expect(local).toHaveBeenCalledOnce();
  } finally {
    stop();
    vi.unstubAllGlobals();
  }
});
