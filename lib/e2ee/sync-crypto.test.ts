import Olm from "@matrix-org/olm";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { E2EEEngine } from "./engine";
import { OlmCryptoProvider } from "./olm-crypto";
import { IndexedDBStore } from "./store";
import { createSyncRequest, openSync, sealSync, verifySyncRequest } from "./sync-crypto";

// Real Olm accounts and WebCrypto, with only the browser script loader and storage replaced.
vi.mock("./olm-loader", () => ({ loadOlm: async () => Olm }));
const user = "me";
const before = "2026-12-02T00:00:00Z";
const rows = [{ id: "m", conversationId: "c", created_at: "2026-12-01T12:00:00Z", text: "first message", mine: false }];

async function browser(id: string) {
  const provider = new OlmCryptoProvider();
  const account = await provider.create();
  const device = { id, user_id: user, device_name: id, created_at: before, last_seen_at: before,
    signing_key: account.signingKey, identity_key: account.identityKey };
  const store = new IndexedDBStore();
  const pickle = account.serialize("local");
  account.dispose();
  vi.spyOn(store, "load").mockResolvedValue({ deviceId: id, deviceName: id, pickle, pickleKey: "local" });
  return { engine: new E2EEEngine(provider, store), device };
}

let source: Awaited<ReturnType<typeof browser>>;
let target: typeof source;
let pending: Awaited<ReturnType<typeof createSyncRequest>>;
let key: CryptoKey;
let reply: string;
beforeAll(async () => {
  vi.stubGlobal("location", { origin: "https://example.com" });
  await Olm.init();
  source = await browser("source");
  target = await browser("target");
  pending = await createSyncRequest(target.engine, user, target.device, before);
  ({ key } = await verifySyncRequest(user, target.device, pending.request));
  reply = await sealSync(source.engine, user, source.device, target.device, pending.request, key, rows);
}, 20000);
afterAll(() => { source?.engine.reset(); target?.engine.reset(); vi.unstubAllGlobals(); });

it("authenticates both devices and wraps only the code for a non-exportable recipient key", async () => {
  expect(pending.privateKey.extractable).toBe(false);
  expect(key.algorithm).toMatchObject({ name: "RSA-OAEP", modulusLength: 3072, hash: { name: "SHA-256" } });
  expect(pending.request.length).toBeLessThanOrEqual(2048);
  expect((await verifySyncRequest(user, target.device, pending.request)).before).toBe(before);
  expect(reply).not.toContain(rows[0].text);
  expect(await openSync(user, source.device, target.device, pending.request, pending.privateKey, reply)).toEqual(rows);
});

it("rejects a request replayed for a different origin, account, or device", async () => {
  const verify = (device: typeof target.device) => verifySyncRequest(user, device, pending.request);
  await expect(verify({ ...target.device, id: "other" })).rejects.toThrow();
  await expect(verify({ ...target.device, created_at: rows[0].created_at })).rejects.toThrow();
  await expect(verifySyncRequest(user, target.device, pending.request.replace(before, rows[0].created_at))).rejects.toThrow();
  await expect(verify({ ...target.device, signing_key: source.device.signing_key })).rejects.toThrow();
  await expect(verifySyncRequest("other", { ...target.device, user_id: "other" }, pending.request)).rejects.toThrow();
  vi.stubGlobal("location", { origin: "https://other.example.com" });
  try { await expect(verify(target.device)).rejects.toThrow(); }
  finally { vi.unstubAllGlobals(); vi.stubGlobal("location", { origin: "https://example.com" }); }
});

it("rejects an altered archive, wrapped key, signature or sender", async () => {
  const open = (data: string, device = source.device) => openSync(user, device, target.device, pending.request, pending.privateKey, data);
  await expect(open(reply, { ...source.device, id: "other" })).rejects.toThrow();
  await expect(open(reply, { ...source.device, signing_key: target.device.signing_key })).rejects.toThrow();
  const fields: string[] = JSON.parse(reply);
  for (const [index, field] of fields.entries()) {
    const changed = fields.with(index, (field[0] === "A" ? "B" : "A") + field.slice(1));
    await expect(open(JSON.stringify(changed))).rejects.toThrow();
  }
});

it("refuses to sign on behalf of a different local device", async () => {
  await expect(sealSync(target.engine, user, source.device, target.device, pending.request, key, rows)).rejects.toThrow();
});

it("binds each response to one request from the same device", async () => {
  const other = await createSyncRequest(target.engine, user, target.device, before);
  const { key: wrongKey } = await verifySyncRequest(user, target.device, other.request);
  await expect(sealSync(source.engine, user, source.device, target.device, pending.request, wrongKey, rows)).rejects.toThrow();
  await expect(openSync(user, source.device, target.device, other.request, pending.privateKey, reply)).rejects.toThrow();
  await expect(openSync(user, source.device, target.device, pending.request, other.privateKey, reply)).rejects.toThrow();
}, 20000);

it("excludes rows on the cutoff and rejects malformed dates, signatures and oversized requests", async () => {
  const recent = [{ ...rows[0], created_at: before }];
  await expect(sealSync(source.engine, user, source.device, target.device, pending.request, key, recent)).rejects.toThrow();
  await expect(createSyncRequest(target.engine, user, target.device, "1")).rejects.toThrow();
  await expect(verifySyncRequest(user, target.device, "x".repeat(2049))).rejects.toThrow(RangeError);
  const [issued, date, spki, signature] = JSON.parse(pending.request);
  const altered = JSON.stringify([issued, date, spki, signature.slice(0, -1) + "B"]);
  await expect(verifySyncRequest(user, target.device, altered)).rejects.toThrow();
});

it("binds late activation to the signed window and rejects future exports", async () => {
  const activation = new Date(Date.now()).toISOString();
  const { request } = await createSyncRequest(target.engine, user, target.device, activation);
  expect((await verifySyncRequest(user, target.device, request)).before).toBe(activation);
  const future = new Date(Date.now() + 60_000).toISOString();
  await expect(createSyncRequest(target.engine, user, target.device, future)).rejects.toThrow();
}, 20000);

it("rejects stale requests before export and after a reply arrives", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(pending.expiresAt);
  try {
    await expect(verifySyncRequest(user, target.device, pending.request)).rejects.toThrow();
    await expect(sealSync(source.engine, user, source.device, target.device, pending.request, key, rows)).rejects.toThrow();
    await expect(openSync(user, source.device, target.device, pending.request, pending.privateKey, reply)).rejects.toThrow();
  } finally { clock.mockRestore(); }
});
