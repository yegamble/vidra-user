import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setE2EEUser } from "./session";
import { createBackup, restoreBackup, recoveryAvailable } from "./recovery";
import { sendEncrypted } from "./send";

const { api, collect, engine, notify } = vi.hoisted(() => ({
  api: { messageRecovery: vi.fn(), sendEncryptedMessage: vi.fn() },
  engine: { ensureDevice: vi.fn(), encryptMessage: vi.fn(), recordOwnMessage: vi.fn(), importHistory: vi.fn() },
  collect: vi.fn(), notify: vi.fn(),
}));
vi.mock("@/lib/api", () => ({ api }));
vi.mock("./collect-history", () => ({ collectHistory: collect }));
vi.mock("./engine", () => ({ getEngine: async () => engine }));
vi.mock("./history-events", () => ({ notifyHistoryImported: notify }));

const pass = "wandering horses 83";
const signal = new AbortController().signal;
const first = { id: "old", conversationId: "dm", mine: false, text: "private text", created_at: "2026-10-01T00:00:00Z" };
beforeEach(() => {
  vi.stubGlobal("location", { origin: "https://example.com" });
  setE2EEUser("b");
  engine.ensureDevice.mockResolvedValue({ device_id: "old" });
  collect.mockResolvedValue({ rows: [first], skipped: 0 });
  engine.encryptMessage.mockResolvedValue({ envelopes: [{}], skipped: [] });
  engine.recordOwnMessage.mockResolvedValue(undefined);
  api.sendEncryptedMessage.mockResolvedValue({});
});
afterEach(() => { setE2EEUser(null); vi.unstubAllGlobals(); vi.resetAllMocks(); });

it("restores existing and offline messages once on a fresh device without giving the server the passcode", async () => {
  api.messageRecovery.mockResolvedValue({ public_key: "" });
  expect(await recoveryAvailable(signal)).toBe(false);
  expect(await createBackup(pass, signal)).toBe(1);
  const { public_key, wrapped_key, archive } = api.messageRecovery.mock.calls.at(-1)![0];
  expect(JSON.stringify(api.messageRecovery.mock.calls)).not.toContain(pass);
  expect(archive).not.toContain(first.text);
  setE2EEUser("a");
  api.messageRecovery.mockResolvedValue({ public_key: "", peer_key: public_key });
  await sendEncrypted("dm", "b", "a", "while offline");
  const { recipient_recovery: ciphertext } = api.sendEncryptedMessage.mock.calls[0][1];
  expect(ciphertext).not.toContain("while offline");
  setE2EEUser("b");
  engine.ensureDevice.mockResolvedValue({ device_id: "fresh" });
  const item = { user_id: "b", sender_id: "a", conversation_id: "dm", id: "later",
    created_at: "2026-10-03T00:00:00Z", ciphertext };
  api.messageRecovery.mockResolvedValue({ public_key, wrapped_key, archive, items: [item] });
  await expect(restoreBackup("wrong passphrase", signal)).rejects.toThrow();
  expect(engine.importHistory).not.toHaveBeenCalled();
  expect(await restoreBackup(pass, signal)).toBe(2);
  expect(engine.importHistory).toHaveBeenCalledExactlyOnceWith("fresh",
    [first, expect.objectContaining({ text: "while offline", id: "later", mine: false })], first.created_at);
  expect(notify).toHaveBeenCalledWith("b");
  api.messageRecovery.mockResolvedValue({ public_key, wrapped_key, archive,
    items: [{ ...item, ciphertext: "damaged" }] });
  await expect(restoreBackup(pass, signal)).rejects.toThrow("Partial history");
  expect(engine.importHistory).toHaveBeenLastCalledWith("fresh", [first], undefined);
}, 15000);

it("never looks up keys or includes copies on expiring sends", async () => {
  await sendEncrypted("dm", "a", "b", "gone soon", 60);
  expect(api.messageRecovery).not.toHaveBeenCalled();
  expect(api.sendEncryptedMessage.mock.calls[0][1]).not.toHaveProperty("recipient_recovery");
});

it("stops before sending copies on an account change", async () => {
  api.messageRecovery.mockImplementation(async () => { setE2EEUser("a"); return { public_key: "" }; });
  await expect(sendEncrypted("dm", "a", "b", "private")).rejects.toThrow();
  expect(api.sendEncryptedMessage).not.toHaveBeenCalled();
});

it.each([{ skipped: 1 }, { missing: true }])("prevents enrollment with unreadable history %j", async reason => {
  collect.mockResolvedValue({ rows: [first], ...reason });
  await expect(createBackup(pass, signal)).rejects.toThrow();
  expect(api.messageRecovery).not.toHaveBeenCalled();
});
