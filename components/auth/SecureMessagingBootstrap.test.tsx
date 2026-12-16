// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
const { prepare, session, features, sync, invalidate } = vi.hoisted(() => ({
  sync: vi.fn(), invalidate: vi.fn(),
  prepare: vi.fn(), session: { status: "authed", user: { id: "a" } },
  features: { value: { messaging: true, messaging_e2ee: true } as Record<string, boolean | undefined> | null },
}));
vi.mock("@/lib/e2ee/auto-sync", () => ({ startHistorySync: sync }));
vi.mock("@/lib/e2ee/history-events", () => ({ notifyHistoryImported: invalidate }));
vi.mock("./AuthProvider", () => ({ useSession: () => session }));
vi.mock("@/lib/instance-features", () => ({ useInstanceFeatures: () => features.value }));
vi.mock("@/lib/e2ee/prepare", () => ({ prepareDevice: prepare }));
import { SecureMessagingBootstrap } from "./SecureMessagingBootstrap";
afterEach(() => { cleanup(); session.user.id = "a"; vi.clearAllMocks(); });
it("prepares encryption while a signed-in user browses anywhere", async () => {
  prepare.mockResolvedValue({ device_id: "first" });
  sync.mockReturnValue(vi.fn());
  render(<SecureMessagingBootstrap />);
  await waitFor(() => expect(prepare).toHaveBeenCalledOnce());
});
it.each(["anon", "restoring"])("does not prepare for a %s session", (status) => {
  session.status = status;
  render(<SecureMessagingBootstrap />);
  expect(prepare).not.toHaveBeenCalled();
  session.status = "authed";
});
it.each([null, {}, { messaging: false, messaging_e2ee: true }, { messaging_e2ee: false }])("does not register when disabled or undisclosed: %j", (value) => {
  features.value = value;
  render(<SecureMessagingBootstrap />);
  expect(prepare).not.toHaveBeenCalled();
  features.value = { messaging: true, messaging_e2ee: true };
});

it("starts one sync per device, replacing it on key or account change", async () => {
  const first = { device_id: "first" };
  prepare.mockResolvedValue(first);
  const stop = vi.fn();
  sync.mockReturnValue(stop);
  const { rerender, unmount } = render(<SecureMessagingBootstrap />);
  await waitFor(() => expect(sync).toHaveBeenCalledWith("a", first, expect.any(Function)));
  sync.mock.calls[0][2]();
  expect(invalidate).toHaveBeenCalledWith("a");
  await act(async () => { window.dispatchEvent(new Event("online")); });
  expect(sync).toHaveBeenCalledOnce();
  const other = { device_id: "other" };
  prepare.mockResolvedValue(other);
  await act(async () => { window.dispatchEvent(new Event("online")); });
  expect(stop).toHaveBeenCalledOnce();
  expect(sync).toHaveBeenLastCalledWith("a", other, expect.any(Function));
  session.user.id = "b";
  rerender(<SecureMessagingBootstrap />);
  await waitFor(() => expect(sync).toHaveBeenLastCalledWith("b", other, expect.any(Function)));
  expect(stop).toHaveBeenCalledTimes(2);
  sync.mock.calls[1][2]();
  expect(invalidate).toHaveBeenCalledOnce();
  unmount();
  expect(stop).toHaveBeenCalledTimes(3);
});

it("recovers in an open tab after registration fails without needing another focus event", async () => {
  vi.useFakeTimers();
  try {
    prepare.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ device_id: "recovered" });
    sync.mockReturnValue(vi.fn());
    const { unmount } = render(<SecureMessagingBootstrap />);
    await act(async () => vi.advanceTimersByTimeAsync(31_000));
    expect(sync).toHaveBeenCalledWith("a", { device_id: "recovered" }, expect.any(Function));
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it("never starts after failed preparation or a late result after logout", async () => {
  prepare.mockRejectedValueOnce(new Error("offline"));
  const { unmount } = render(<SecureMessagingBootstrap />);
  const late = Promise.withResolvers<{ device_id: string }>();
  prepare.mockReturnValueOnce(late.promise);
  await waitFor(() => expect(prepare).toHaveBeenCalledOnce());
  window.dispatchEvent(new Event("online"));
  expect(prepare).toHaveBeenCalledTimes(2);
  unmount();
  await act(async () => late.resolve({ device_id: "late" }));
  expect(sync).not.toHaveBeenCalled();
});
