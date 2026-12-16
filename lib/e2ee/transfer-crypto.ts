export interface HistoryRow {
  id: string;
  conversationId: string;
  created_at: string;
  text: string;
  mine: boolean;
}

const MAX_ENCODED = 4 * 1024 * 1024;
const encoder = new TextEncoder();
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
const validId = (id: unknown) => typeof id === "string" && /^[^\s\x00-\x1f]{1,128}$/.test(id);
const timestamp = /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/;

export function isHistoryTimestamp(value: unknown): value is string {
  return typeof value === "string" && timestamp.test(value) && Number.isFinite(Date.parse(value)) &&
    new Date(value.slice(0, 10)).toISOString().slice(0, 10) === value.slice(0, 10);
}

export function validateHistory(rows: unknown): asserts rows is HistoryRow[] {
  if (!Array.isArray(rows) || !rows.length) throw new Error("Empty history");
  const ids = new Set<string>();
  let textLength = 0;
  for (const row of rows) {
    if (!row || Object.getPrototypeOf(row) !== Object.prototype || Object.keys(row).length !== 5 ||
        !validId(row.id) || ids.has(row.id) || !validId(row.conversationId) || typeof row.mine !== "boolean" ||
        typeof row.text !== "string" || !row.text.trim() || row.text.length > 5000 ||
        !isHistoryTimestamp(row.created_at)) {
      throw new Error("Invalid history row");
    }
    // Reject very large accounts before allocating a full JSON string.
    textLength += row.text.length;
    if (textLength > MAX_ENCODED * 3 / 4) throw new RangeError("History too large");
    ids.add(row.id);
  }
}

function parseCode(code: string) {
  const raw = code.replace(/[\s-]/g, "");
  if (!/^[0-9a-f]{32}$/i.test(raw)) throw new Error("Invalid transfer code");
  return Uint8Array.from(raw.match(/../g)!, pair => parseInt(pair, 16));
}

export async function historyVerifier(code: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", parseCode(code))));
}

function params(iv: Uint8Array<ArrayBuffer>, userId: string, sourceId: string) {
  if (!validId(userId) || !validId(sourceId)) throw new Error("Invalid transfer context");
  const additionalData = encoder.encode(JSON.stringify(["vidra-history-v1", location.origin, userId, sourceId]));
  return { name: "AES-GCM", iv, additionalData, tagLength: 128 };
}

export async function sealHistory(rows: HistoryRow[], userId: string, sourceId: string) {
  validateHistory(rows);
  const plain = encoder.encode(JSON.stringify([Date.now(), rows]));
  // Include the IV and authentication tag before applying the base64 limit.
  if (plain.length + 12 + 16 > MAX_ENCODED * 3 / 4) throw new RangeError("History too large");
  const raw = crypto.getRandomValues(new Uint8Array(16));
  const code = hex(raw).toUpperCase().match(/.{4}/g)!.join("-");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
  const sealed = await crypto.subtle.encrypt(params(iv, userId, sourceId), key, plain);
  let bytes = String.fromCharCode(...iv);
  // A single spread of a large history would blow the browser's argument limit.
  for (let i = 0; i < sealed.byteLength; i += 32768) {
    bytes += String.fromCharCode(...new Uint8Array(sealed, i, Math.min(32768, sealed.byteLength - i)));
  }
  return { code, verifier: await historyVerifier(code), ciphertext: btoa(bytes) };
}

export async function openHistory(code: string, ciphertext: string, userId: string, sourceId: string): Promise<HistoryRow[]> {
  if (ciphertext.length > MAX_ENCODED) throw new RangeError("History too large");
  const binary = atob(ciphertext);
  if (binary.length <= 28 || btoa(binary) !== ciphertext) throw new Error("Invalid transfer");
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  const key = await crypto.subtle.importKey("raw", parseCode(code), "AES-GCM", false, ["decrypt"]);
  const plain = await crypto.subtle.decrypt(params(bytes.subarray(0, 12), userId, sourceId), key, bytes.subarray(12));
  const data: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plain));
  if (!Array.isArray(data) || data.length !== 2 || !Number.isSafeInteger(data[0])) throw new Error("Invalid transfer");
  const age = Date.now() - data[0];
  if (age < -60_000 || age >= 600_000) throw new Error("Expired transfer");
  validateHistory(data[1]);
  return data[1];
}
