import type { E2EEDevice } from "@/lib/api";
import { type SyncProof, syncInput } from "./crypto";
import type { E2EEEngine } from "./engine";
import { loadOlm } from "./olm-loader";
import { type HistoryRow, isHistoryTimestamp, openHistory, sealHistory } from "./transfer-crypto";

// The directory authenticates signed-in devices. Signatures prevent substituting
// a different wrapping key in transit but do not verify the directory itself.
const rsa = { name: "RSA-OAEP", hash: "SHA-256" };
const lifetime = 600_000;
const encoder = new TextEncoder();
const base64 = (data: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(data)));
const digest = async (data: string) => base64(await crypto.subtle.digest("SHA-256", encoder.encode(data)));
type Signer = Pick<E2EEEngine, "signHistorySync">;

function decode(value: string) {
  const bytes = Uint8Array.from(atob(value), c => c.charCodeAt(0));
  if (base64(bytes.buffer) !== value) throw new Error("Invalid sync key");
  return bytes;
}

function checkTime(issuedAt: number, before: string, target: E2EEDevice) {
  const age = Date.now() - issuedAt;
  if (!Number.isSafeInteger(issuedAt) || age < -60_000 || age >= lifetime ||
      !isHistoryTimestamp(before) || !isHistoryTimestamp(target.created_at) ||
      Date.parse(before) > Math.max(Date.parse(target.created_at), issuedAt + 30_000)) throw new Error("Invalid sync window");
}

async function verify(userId: string, device: E2EEDevice, proof: SyncProof, signature: string) {
  if (typeof signature !== "string" || signature.length !== 86 ||
      btoa(atob(signature)) !== signature + "==" || device.signing_key.length !== 43) {
    throw new Error("Invalid sync signature");
  }
  const Olm = await loadOlm();
  const utility = new Olm.Utility();
  try { utility.ed25519_verify(device.signing_key, syncInput(userId, device, proof), signature); }
  finally { utility.free(); }
}

export async function createSyncRequest(engine: Signer, userId: string, target: E2EEDevice, before: string) {
  // This key exists only in the requesting browser's memory. History sync never
  // consumes one-time keys or advances the ratchets for ordinary messages.
  checkTime(Date.now(), before, target);
  const pair = await crypto.subtle.generateKey({
    ...rsa, modulusLength: 3072, publicExponent: new Uint8Array([1, 0, 1]),
  }, false, ["encrypt", "decrypt"]);
  const publicKey = base64(await crypto.subtle.exportKey("spki", pair.publicKey));
  const issuedAt = Date.now();
  const signature = await engine.signHistorySync(userId, target, ["request", issuedAt, before, publicKey]);
  const request = JSON.stringify([issuedAt, before, publicKey, signature]);
  return { request, privateKey: pair.privateKey, expiresAt: issuedAt + lifetime };
}

async function checkRequest(userId: string, target: E2EEDevice, request: string) {
  if (request.length > 2048) throw new RangeError("Sync request too large");
  const data: unknown = JSON.parse(request);
  if (!Array.isArray(data) || data.length !== 4 || JSON.stringify(data) !== request) throw new Error("Invalid sync request");
  const [issuedAt, before, publicKey, signature] = data;
  if (typeof publicKey !== "string" || typeof before !== "string") throw new Error("Invalid sync request");
  checkTime(issuedAt, before, target);
  await verify(userId, target, ["request", issuedAt, before, publicKey], signature);
  return { publicKey, before };
}

export async function verifySyncRequest(userId: string, target: E2EEDevice, request: string) {
  const { publicKey, before } = await checkRequest(userId, target, request);
  const key = await crypto.subtle.importKey("spki", decode(publicKey), rsa, true, ["encrypt"]);
  const algorithm = key.algorithm as RsaHashedKeyAlgorithm;
  if (algorithm.modulusLength !== 3072 || algorithm.publicExponent.join() !== "1,0,1") throw new Error("Invalid RSA key");
  return { key, before };
}

function checkRows(rows: HistoryRow[], before: string) {
  const limit = Date.parse(before);
  if (rows.some(row => !(Date.parse(row.created_at) < limit))) throw new Error("Outside sync window");
}

export async function sealSync(
  engine: Signer, userId: string, source: E2EEDevice, target: E2EEDevice,
  request: string, key: CryptoKey, rows: HistoryRow[],
): Promise<string> {
  const { publicKey, before } = await checkRequest(userId, target, request);
  if (source.id === target.id || key.type !== "public" || key.algorithm.name !== rsa.name ||
      (key.algorithm as RsaHashedKeyAlgorithm).hash.name !== rsa.hash ||
      base64(await crypto.subtle.exportKey("spki", key)) !== publicKey) throw new Error("Wrong sync recipient");
  checkRows(rows, before);
  const { code, ciphertext } = await sealHistory(rows, userId, source.id);
  const wrapped = base64(await crypto.subtle.encrypt(rsa, key, encoder.encode(code)));
  const signature = await engine.signHistorySync(userId, source, ["reply", request, target.id, wrapped, await digest(ciphertext)]);
  return JSON.stringify([wrapped, ciphertext, signature]);
}

export async function openSync(
  userId: string, source: E2EEDevice, target: E2EEDevice,
  request: string, privateKey: CryptoKey, ciphertext: string,
): Promise<HistoryRow[]> {
  if (ciphertext.length >= 4_202_496) throw new RangeError("Sync reply too large");
  const { before } = await checkRequest(userId, target, request);
  const data: unknown = JSON.parse(ciphertext);
  if (source.id === target.id || !Array.isArray(data) || data.length !== 3) throw new Error("Invalid sync reply");
  const [wrapped, archive, signature] = data;
  if (typeof wrapped !== "string" || wrapped.length !== 512 || typeof archive !== "string") throw new Error("Invalid sync reply");
  await verify(userId, source, ["reply", request, target.id, wrapped, await digest(archive)], signature);
  const raw = await crypto.subtle.decrypt(rsa, privateKey, decode(wrapped));
  const rows = await openHistory(new TextDecoder().decode(raw), archive, userId, source.id);
  checkRows(rows, before);
  return rows;
}
