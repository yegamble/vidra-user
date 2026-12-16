import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createRecoveryKey, openRecovery, sealRecovery, unlockRecoveryKey } from "./recovery-crypto";

const user = "account";
const passcode = "correct horse battery staple";
const context = JSON.stringify([user, "thread", "c", "message"]);
const message = "private message 👋 恢复";
const otherOrigin = () => vi.stubGlobal("location", { origin: "https://other.example.com" });
beforeEach(() => { vi.stubGlobal("location", { origin: "https://example.com" }); });
afterEach(() => { vi.unstubAllGlobals(); });

function change(encoded: string, offset: number) {
  const bytes = Buffer.from(encoded, "base64");
  bytes[offset] ^= 1;
  return bytes.toString("base64");
}

it("allows a new browser to unlock earlier messages from the encrypted backup alone", async () => {
  const { public_key, wrapped_key } = await createRecoveryKey(user, passcode);
  expect(public_key).toHaveLength(88);
  expect(atob(public_key)).toHaveLength(65);
  expect(wrapped_key.length).toBeLessThanOrEqual(4096);
  const ciphertext = await sealRecovery(public_key, context, message);
  const another = await sealRecovery(public_key, context, message);
  expect(atob(another).slice(1, 66)).not.toBe(atob(ciphertext).slice(1, 66));
  expect(ciphertext).not.toContain(message);
  const key = await unlockRecoveryKey(user, passcode, public_key, wrapped_key);
  expect(key.extractable).toBe(false);
  expect(key.usages).toEqual(["deriveBits"]);
  expect(await openRecovery(key, context, ciphertext)).toBe(message);
  expect(await openRecovery(key, context, another)).toBe(message);
  await expect(openRecovery(key, "another thread", ciphertext)).rejects.toThrow();
  for (const offset of [0, 1, 66, 131, 143]) {
    await expect(openRecovery(key, context, change(ciphertext, offset))).rejects.toThrow();
  }
  otherOrigin();
  await expect(openRecovery(key, context, ciphertext)).rejects.toThrow();
});

it("binds the encrypted private key to its owner, passcode, origin and public key", async () => {
  const { public_key, wrapped_key } = await createRecoveryKey(user, passcode);
  const other = await createRecoveryKey(user, passcode);
  expect(other.public_key).not.toBe(public_key);
  expect(atob(other.wrapped_key).slice(1, 17)).not.toBe(atob(wrapped_key).slice(1, 17));
  await expect(unlockRecoveryKey("other", passcode, public_key, wrapped_key)).rejects.toThrow();
  await expect(unlockRecoveryKey(user, passcode + "x", public_key, wrapped_key)).rejects.toThrow();
  await expect(unlockRecoveryKey(user, passcode, other.public_key, wrapped_key)).rejects.toThrow();
  await expect(unlockRecoveryKey(user, passcode, public_key, change(wrapped_key, 34))).rejects.toThrow();
  await expect(unlockRecoveryKey(user, passcode, public_key, "a".repeat(4100))).rejects.toThrow();
  const key = await unlockRecoveryKey(user, passcode, public_key, wrapped_key);
  await expect(openRecovery(key, context, await sealRecovery(other.public_key, context, message))).rejects.toThrow();
  otherOrigin();
  await expect(unlockRecoveryKey(user, passcode, public_key, wrapped_key)).rejects.toThrow();
}, 20000);

it("rejects invalid inputs and counts passcode characters rather than UTF-16 units", async () => {
  for (const bad of ["", "a".repeat(11), "🌱".repeat(6), "a".repeat(129), "a".repeat(11) + "\ud800"]) {
    await expect(createRecoveryKey(user, bad)).rejects.toThrow();
  }
  await expect(createRecoveryKey("", passcode)).rejects.toThrow();
  const { public_key } = await createRecoveryKey(user, "🌱".repeat(12));
  await expect(sealRecovery(public_key + " ", context, message)).rejects.toThrow();
  await expect(sealRecovery(btoa("a".repeat(65)), context, message)).rejects.toThrow();
  await expect(sealRecovery(public_key, "", message)).rejects.toThrow();
});

it("bounds the complete encoded archive, including overhead and multibyte text", async () => {
  const { public_key, wrapped_key } = await createRecoveryKey(user, "x".repeat(128));
  const key = await unlockRecoveryKey(user, "x".repeat(128), public_key, wrapped_key);
  const limit = 4 * 1024 * 1024;
  const text = "界".repeat((limit * 3 / 4 - 159) / 3);
  const sealed = await sealRecovery(public_key, context, text);
  expect(sealed.length).toBe(limit);
  expect(await openRecovery(key, context, sealed)).toBe(text);
  await expect(sealRecovery(public_key, context, text + "!")).rejects.toThrow(RangeError);
  await expect(openRecovery(key, context, sealed + "A")).rejects.toThrow(RangeError);
  await expect(openRecovery(key, context, "YWJj")).rejects.toThrow();
}, 20000);
