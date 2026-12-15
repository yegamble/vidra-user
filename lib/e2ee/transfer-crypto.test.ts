import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { historyVerifier, openHistory, sealHistory } from "./transfer-crypto";

const row = { id: "m", conversationId: "c", created_at: "2026-12-14T13:23:45.123456Z", text: "café 你好", mine: false };
beforeEach(() => { vi.stubGlobal("location", { origin: "https://example.com" }); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it("uses a fresh key, hashes the raw bytes, and accepts manually entered codes", async () => {
  const rows = [row, { ...row, id: "other", conversationId: "second", mine: true }];
  const { code, verifier, ciphertext } = await sealHistory(rows, "u", "d");
  expect(code).toMatch(/^[A-F0-9]{4}(-[A-F0-9]{4}){7}$/);
  expect((await sealHistory(rows, "u", "d")).code).not.toEqual(code);
  expect(verifier).toBe(createHash("sha256").update(Buffer.from(code.replaceAll("-", ""), "hex")).digest("hex"));
  const typed = code.toLowerCase().replaceAll("-", " ");
  expect(await historyVerifier(typed)).toBe(verifier);
  expect(await openHistory(typed, ciphertext, "u", "d")).toEqual(rows);
  await expect(historyVerifier("z" + code.slice(1))).rejects.toThrow();
});

it("rejects tampering and binds the origin, account and source device", async () => {
  const { code, ciphertext } = await sealHistory([row], "u", "d");
  const changed = (ciphertext[0] === "A" ? "B" : "A") + ciphertext.slice(1);
  await expect(openHistory(code, changed, "u", "d")).rejects.toThrow();
  await expect(openHistory(code, ciphertext, "other", "d")).rejects.toThrow();
  await expect(openHistory(code, ciphertext, "u", "other")).rejects.toThrow();
  vi.stubGlobal("location", { origin: "https://other.example.com" });
  await expect(openHistory(code, ciphertext, "u", "d")).rejects.toThrow();
});

it("rejects future and ten-minute-old transfers", async () => {
  vi.useFakeTimers();
  const now = Date.now();
  const { code, ciphertext } = await sealHistory([row], "u", "d");
  vi.setSystemTime(now - 61_000);
  await expect(openHistory(code, ciphertext, "u", "d")).rejects.toThrow();
  vi.setSystemTime(now + 600_000);
  await expect(openHistory(code, ciphertext, "u", "d")).rejects.toThrow();
});

it("rejects empty, duplicate, disappearing, malformed or extra data", async () => {
  const invalid = [
    { id: "" }, { conversationId: " " }, { created_at: "2026-02-30T12:00:00Z" },
    { text: "x".repeat(5001) }, { expires_at: row.created_at }, { pickle: "no" },
  ];
  for (const rows of [[], [row, row], ...invalid.map((bad) => [{ ...row, ...bad }])]) {
    await expect(sealHistory(rows, "u", "d")).rejects.toThrow();
  }
});

it("validates imported plaintext even when authentication succeeds", async () => {
  const key = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-128-gcm", key, iv);
  cipher.setAAD(Buffer.from(JSON.stringify(["vidra-history-v1", location.origin, "u", "d"])));
  const payload = JSON.stringify([Date.now(), [{ ...row, mine: "false" }]]);
  const wire = Buffer.concat([iv, cipher.update(payload), cipher.final(), cipher.getAuthTag()]);
  await expect(openHistory(key.toString("hex"), wire.toString("base64"), "u", "d")).rejects.toThrow("Invalid history row");
});

it("enforces the encoded size limit on both clients", async () => {
  const rows = Array.from({ length: 650 }, (_, i) => ({ ...row, id: String(i), text: "a".repeat(5000) }));
  const batch = rows.slice(0, 35);
  const { code, ciphertext } = await sealHistory(batch, "u", "d");
  expect(await openHistory(code, ciphertext, "u", "d")).toEqual(batch);
  await expect(sealHistory(rows, "u", "d")).rejects.toThrow(RangeError);
  await expect(openHistory("0".repeat(32), "A".repeat(4194308), "u", "d")).rejects.toThrow(RangeError);
});
