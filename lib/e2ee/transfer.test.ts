import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setE2EEUser } from "./session";
import { historyVerifier, sealHistory } from "./transfer-crypto";
import { createTransfer, importTransfer } from "./transfer";

const { engine, api, collect } = vi.hoisted(() => ({
  engine: { ensureDevice: vi.fn(), importHistory: vi.fn() },
  api: { createHistoryTransfer: vi.fn(), claimHistoryTransfer: vi.fn() },
  collect: vi.fn(),
}));
vi.mock("./engine", () => ({ getEngine: async () => engine }));
vi.mock("./collect-history", () => ({ collectHistory: collect }));
vi.mock("@/lib/api", () => ({ api }));

const rows = [{ id: "m", conversationId: "c", text: "private message", mine: false, created_at: "2026-01-01T01:23:45Z" }];
const target = { device_id: "new", registeredAt: "2026-04-01T01:23:45Z" };
beforeEach(() => {
  vi.stubGlobal("location", { origin: "https://example.com" });
  setE2EEUser("me");
  engine.ensureDevice.mockResolvedValue({ device_id: "old" });
  collect.mockResolvedValue({ rows, skipped: 2 });
});
afterEach(() => { setE2EEUser(null); vi.unstubAllGlobals(); vi.resetAllMocks(); });

it("moves history between devices without uploading the code, keys or messages", async () => {
  const { signal } = new AbortController();
  const { code, count, skipped } = await createTransfer(signal);
  expect({ count, skipped }).toEqual({ count: 1, skipped: 2 });
  const verifier = await historyVerifier(code);
  const { ciphertext } = api.createHistoryTransfer.mock.calls[0][0];
  expect(api.createHistoryTransfer).toHaveBeenCalledExactlyOnceWith({ device_id: "old", verifier, ciphertext }, signal);
  engine.ensureDevice.mockResolvedValue(target);
  api.claimHistoryTransfer.mockResolvedValue({ source_device_id: "old", ciphertext });
  engine.importHistory.mockResolvedValue(1);
  expect(await importTransfer(code, signal)).toBe(1);
  expect(api.claimHistoryTransfer).toHaveBeenCalledExactlyOnceWith({ device_id: "new", verifier }, signal);
  expect(engine.importHistory).toHaveBeenCalledExactlyOnceWith("new", rows);
});

it("rejects an empty history and stops if the source device changes during collection", async () => {
  const { signal } = new AbortController();
  collect.mockResolvedValueOnce({ rows: [], skipped: 0 });
  await expect(createTransfer(signal)).rejects.toThrow("empty");
  engine.ensureDevice.mockResolvedValueOnce({ device_id: "old" }).mockResolvedValue(target);
  await expect(createTransfer(signal)).rejects.toThrow();
  expect(api.createHistoryTransfer).not.toHaveBeenCalled();
});

it("stops after cancellation, account change or target replacement during a claim", async () => {
  const { code, ciphertext } = await sealHistory(rows, "me", "old");
  for (const reason of ["cancel", "device", "account"]) {
    const controller = new AbortController();
    engine.ensureDevice.mockResolvedValue(target);
    api.claimHistoryTransfer.mockImplementationOnce(() => {
      if (reason === "cancel") controller.abort();
      if (reason === "device") engine.ensureDevice.mockResolvedValue({ device_id: "replacement" });
      if (reason === "account") setE2EEUser("other");
      return { source_device_id: "old", ciphertext };
    });
    await expect(importTransfer(code, controller.signal)).rejects.toThrow();
  }
  expect(api.claimHistoryTransfer).toHaveBeenCalledTimes(3);
  expect(engine.importHistory).not.toHaveBeenCalled();
});
