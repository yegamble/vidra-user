// Recovery keys never participate in an Olm session. Public-key encryption
// provides confidentiality. Sender authentication belongs to the caller.
const curve = { name: "ECDH", namedCurve: "P-256" };
const aes = { name: "AES-GCM", length: 256 };
const encoder = new TextEncoder();
const maxEncoded = 4 * 1024 * 1024;
const version = 1;
const point = 65; // SEC1 uncompressed P-256
const header = 1 + 2 * point + 12; // version, ephemeral, recipient, IV
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));

function encode(...chunks: Uint8Array[]): string {
  let binary = "";
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i += 32768) {
      binary += String.fromCharCode(...chunk.subarray(i, i + 32768));
    }
  }
  return btoa(binary);
}

function decode(value: string, limit: number) {
  if (typeof value !== "string" || value.length > limit) throw new RangeError("Recovery data too large");
  const binary = atob(value);
  if (btoa(binary) !== value) throw new Error("Invalid recovery encoding");
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function importPoint(raw: Uint8Array<ArrayBuffer>) {
  if (raw.length !== point || raw[0] !== 4) throw new Error("Invalid recovery public key");
  return crypto.subtle.importKey("raw", raw, curve, false, []);
}

function binding(purpose: "wrap" | "message", context: string, ...keys: string[]) {
  if (!context || typeof context !== "string") throw new Error("Missing recovery context");
  return encoder.encode(JSON.stringify(["vidra-recovery", version, purpose, location.origin, context, ...keys]));
}

async function wrappingKey(passcode: string, salt: Uint8Array<ArrayBuffer>, usage: "wrapKey" | "unwrapKey") {
  // TextEncoder would otherwise turn every isolated surrogate into U+FFFD.
  if (typeof passcode !== "string" || passcode.length > 256 || /[\ud800-\udfff]/u.test(passcode)) {
    throw new Error("Invalid recovery passcode");
  }
  const length = [...passcode].length;
  if (length < 12 || length > 128) throw new Error("Invalid recovery passcode");
  const raw = encoder.encode(passcode);
  try {
    const key = await crypto.subtle.importKey("raw", raw, "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
      { name: "PBKDF2", hash: "SHA-256", salt, iterations: 600_000 }, key, aes, false, [usage],
    );
  } finally { raw.fill(0); }
}

export async function createRecoveryKey(userId: string, passcode: string) {
  const salt = random(16);
  const iv = random(12);
  const key = await wrappingKey(passcode, salt, "wrapKey");
  // Only the fresh key is extractable, for WebCrypto to wrap it directly.
  const pair = await crypto.subtle.generateKey(curve, true, ["deriveBits"]);
  const public_key = encode(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
  const additionalData = binding("wrap", userId, public_key);
  const wrapped = await crypto.subtle.wrapKey("pkcs8", pair.privateKey, key, { name: "AES-GCM", iv, additionalData });
  return { public_key, wrapped_key: encode(Uint8Array.of(version), salt, iv, new Uint8Array(wrapped)) };
}

export async function unlockRecoveryKey(userId: string, passcode: string, publicKey: string, wrappedKey: string) {
  const bytes = decode(wrappedKey, 4096);
  if (bytes[0] !== version || bytes.length <= 29 + 16) throw new Error("Invalid wrapped key");
  await importPoint(decode(publicKey, 88));
  const additionalData = binding("wrap", userId, publicKey);
  const key = await wrappingKey(passcode, bytes.subarray(1, 17), "unwrapKey");
  return crypto.subtle.unwrapKey("pkcs8", bytes.subarray(29), key, {
    name: "AES-GCM", iv: bytes.subarray(17, 29), additionalData,
  }, curve, false, ["deriveBits"]);
}

async function messageKey(
  privateKey: CryptoKey, peer: CryptoKey, context: string, ephemeral: Uint8Array, recipient: Uint8Array,
  iv: Uint8Array<ArrayBuffer>, usage: "encrypt" | "decrypt",
) {
  // Bind both full points, not just the shared x coordinate from ECDH.
  const info = binding("message", context, encode(ephemeral), encode(recipient));
  const bits = await crypto.subtle.deriveBits({ name: "ECDH", public: peer }, privateKey, 256);
  try {
    const input = await crypto.subtle.importKey("raw", bits, "HKDF", false, ["deriveKey"]);
    const key = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: iv, info }, input, aes, false, [usage]);
    return { key, params: { name: "AES-GCM", iv, additionalData: info } };
  } finally { new Uint8Array(bits).fill(0); }
}

export async function sealRecovery(publicKey: string, context: string, plaintext: string) {
  const max = maxEncoded * 3 / 4 - header - 16;
  if (typeof plaintext !== "string" || plaintext.length > max) throw new RangeError("Recovery data too large");
  const plain = encoder.encode(plaintext);
  if (plain.length > max) throw new RangeError("Recovery data too large");
  const recipient = decode(publicKey, 88);
  const peer = await importPoint(recipient);
  const pair = await crypto.subtle.generateKey(curve, false, ["deriveBits"]);
  const ephemeral = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const iv = random(12);
  const { key, params } = await messageKey(pair.privateKey, peer, context, ephemeral, recipient, iv, "encrypt");
  const encrypted = await crypto.subtle.encrypt(params, key, plain);
  return encode(Uint8Array.of(version), ephemeral, recipient, iv, new Uint8Array(encrypted));
}

export async function openRecovery(privateKey: CryptoKey, context: string, ciphertext: string) {
  const bytes = decode(ciphertext, maxEncoded);
  if (bytes[0] !== version || bytes.length < header + 16) throw new Error("Invalid recovery payload");
  const ephemeral = bytes.subarray(1, 1 + point);
  const peer = await importPoint(ephemeral);
  const recipient = bytes.subarray(1 + point, header - 12);
  const iv = bytes.subarray(header - 12, header);
  const { key, params } = await messageKey(privateKey, peer, context, ephemeral, recipient, iv, "decrypt");
  const plain = await crypto.subtle.decrypt(params, key, bytes.subarray(header));
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(plain);
}
