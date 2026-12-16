import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createHistoryExchange } from "./history-exchange";
import { setE2EEUser } from "./session";

const mock = vi.hoisted(() => ({
  list: vi.fn(), collect: vi.fn(), open: vi.fn(), seal: vi.fn(), create: vi.fn(), verify: vi.fn(),
  engine: { importHistory: vi.fn(), historyBefore: vi.fn(), currentDevice: vi.fn() },
}));
vi.mock("@/lib/api", () => ({ api: { listMyE2EEDevices: mock.list } }));
vi.mock("./engine", () => ({ getEngine: async () => mock.engine }));
vi.mock("./collect-history", () => ({ collectHistory: mock.collect }));
vi.mock("./sync-crypto", () => ({
  createSyncRequest: mock.create, verifySyncRequest: mock.verify, sealSync: mock.seal, openSync: mock.open,
}));

const device = (n: number) => ({
  id: "d" + n, user_id: "u", identity_key: "i" + n, signing_key: "s" + n, created_at: `2026-01-0${n}T00:00:00Z`,
});
const [first, second, third] = [device(1), device(2), device(3)];
const local = { device_id: second.id, device_name: "b", fingerprint: second.signing_key };
const rows = [{ id: "m", conversationId: "c", text: "private", mine: false, created_at: first.created_at }];
const refreshed = vi.fn();
const start = (signal = new AbortController().signal) => createHistoryExchange("u", local, signal, refreshed);
beforeEach(() => {
  setE2EEUser("u");
  mock.list.mockResolvedValue({ devices: [first, second, third] });
  mock.engine.currentDevice.mockResolvedValue(local);
  mock.engine.historyBefore.mockResolvedValue(null);
  mock.create.mockResolvedValue({ request: "mine", expiresAt: Date.now() + 60000, privateKey: {} });
  mock.open.mockResolvedValue(rows);
  mock.verify.mockResolvedValue({ key: {}, before: third.created_at });
  mock.collect.mockResolvedValue({ rows, skipped: 0 });
  mock.seal.mockResolvedValue("sealed");
});
afterEach(() => { setE2EEUser(null); vi.resetAllMocks(); });

it("reuses an outstanding key, consumes only a matching reply and wakes readers after persistence", async () => {
  const sync = start();
  expect(await sync.request()).toBe("mine");
  expect(await sync.request()).toBe("mine");
  expect(mock.create).toHaveBeenCalledTimes(1);
  await sync.receive(first.id, "stale", "bogus");
  expect(mock.open).not.toHaveBeenCalled();
  await sync.receive(first.id, "mine", "body");
  expect(mock.engine.importHistory).toHaveBeenCalledExactlyOnceWith("d2", rows, first.created_at);
  expect(refreshed).toHaveBeenCalledOnce();
  expect(mock.engine.importHistory.mock.invocationCallOrder[0]).toBeLessThan(refreshed.mock.invocationCallOrder[0]);
  mock.engine.historyBefore.mockResolvedValue(first.created_at);
  expect(await sync.request()).toBeUndefined();
  expect(mock.create).toHaveBeenCalledTimes(1);
});

it("covers delayed initial key publication but never requests from itself", async () => {
  const activatedAt = Date.parse(second.created_at) + 600_000;
  mock.engine.currentDevice.mockResolvedValue({ ...local, activatedAt });
  await start().request();
  const before = Date.parse(mock.create.mock.calls[0][3]);
  expect(before).toBeGreaterThan(activatedAt);
  expect(before).toBeLessThanOrEqual(activatedAt + 30_000);
  mock.list.mockResolvedValue({ devices: [second, third] });
  expect(await start().request()).toBeUndefined();
});

it("only collects a verified request from a later device and throttles duplicate polls", async () => {
  const sync = start();
  expect(await sync.answer(first.id, "earlier")).toBeUndefined();
  expect(mock.collect).not.toHaveBeenCalled();
  expect(await sync.answer(third.id, "later")).toBe("sealed");
  expect(mock.collect).toHaveBeenCalledExactlyOnceWith(mock.engine, second.id, expect.anything(), second.created_at, third.created_at);
  expect(await sync.answer(third.id, "later")).toBeUndefined();
  expect(mock.seal).toHaveBeenCalledOnce();
});

it.each(["logout", "abort", "removed", "replacement"])("stops before publishing on %s", async (reason) => {
  const controller = new AbortController();
  mock.collect.mockImplementationOnce(async () => {
    if (reason === "logout") setE2EEUser("someone-else");
    if (reason === "abort") controller.abort();
    if (reason === "removed") mock.list.mockResolvedValue({ devices: [second] });
    if (reason === "replacement") mock.engine.currentDevice.mockResolvedValue({ ...local, fingerprint: "changed" });
    return { rows };
  });
  await expect(start(controller.signal).answer(third.id, "later")).rejects.toThrow();
});

it("will not use another account's device or persist after a device removal during decryption", async () => {
  const sync = start();
  mock.list.mockResolvedValueOnce({ devices: [second, { ...third, user_id: "other" }] });
  await expect(sync.answer(third.id, "invalid")).rejects.toThrow();
  expect(mock.verify).not.toHaveBeenCalled();
  await sync.request();
  mock.open.mockImplementationOnce(async () => {
    mock.list.mockResolvedValue({ devices: [second] });
    return rows;
  });
  await expect(sync.receive(first.id, "mine", "body")).rejects.toThrow();
  expect(mock.engine.importHistory).not.toHaveBeenCalled();
  expect(refreshed).not.toHaveBeenCalled();
});
