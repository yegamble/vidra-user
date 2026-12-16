import { api } from "@/lib/api";
import { collectHistory } from "./collect-history";
import { getEngine } from "./engine";
import { notifyHistoryImported } from "./history-events";
import { createRecoveryKey, openRecovery, sealRecovery, unlockRecoveryKey } from "./recovery-crypto";
import { captureE2EESession } from "./session";
import { type HistoryRow, validateHistory } from "./transfer-crypto";

const archiveScope = (id: string) => JSON.stringify(["archive", id]);
const messageScope = (owner: string, sender: string, conversation: string) =>
  JSON.stringify(["message", owner, sender, conversation]);

export async function recoveryAvailable(signal: AbortSignal) {
  const session = captureE2EESession();
  const keys = await api.messageRecovery({ action: "keys" }, signal);
  session.assertCurrent();
  return !!keys.public_key;
}

export async function recoveryCopies(me: string, peer: string, conversation: string, text: string) {
  const { userId, assertCurrent } = captureE2EESession();
  if (userId !== me) throw new Error("Account changed");
  const keys = await api.messageRecovery({ action: "keys", peer_id: peer }).catch((error: unknown) => {
    // Earlier servers do not offer backups. Keep ordinary device delivery available.
    if (error && typeof error === "object" && "status" in error && error.status === 404) return null;
    throw error;
  });
  assertCurrent();
  const [sender_recovery, recipient_recovery] = await Promise.all([
    keys?.public_key ? sealRecovery(keys.public_key, messageScope(me, me, conversation), text) : undefined,
    keys?.peer_key ? sealRecovery(keys.peer_key, messageScope(peer, me, conversation), text) : undefined,
  ]);
  assertCurrent();
  return { ...(sender_recovery && { sender_recovery }), ...(recipient_recovery && { recipient_recovery }) };
}

async function begin(signal: AbortSignal) {
  const { userId, assertCurrent } = captureE2EESession();
  const check = () => { signal.throwIfAborted(); assertCurrent(); };
  check();
  const engine = await getEngine();
  check();
  const device = await engine.ensureDevice().catch((e: unknown) => {
    if (e && typeof e === "object" && "status" in e && e.status === 422) throw new Error("device-limit");
    throw e;
  });
  check();
  async function verify() {
    check();
    const live = await engine.ensureDevice();
    check();
    if (live.device_id !== device.device_id || live.fingerprint !== device.fingerprint) throw new Error("Device changed");
  }
  return { userId, engine, device, check, verify };
}

export async function createBackup(passcode: string, signal: AbortSignal) {
  const { userId, engine, device, check, verify } = await begin(signal);
  const { rows, skipped, missing } = await collectHistory(engine, device.device_id, signal, device.registeredAt);
  check();
  if (skipped || missing) throw new Error("Incomplete history");
  if (rows.length) validateHistory(rows);
  const keys = await createRecoveryKey(userId, passcode);
  check();
  const archive = await sealRecovery(keys.public_key, archiveScope(userId), JSON.stringify(rows));
  await verify();
  await api.messageRecovery({ action: "create", ...keys, archive }, signal);
  check();
  return rows.length;
}

export async function restoreBackup(passcode: string, signal: AbortSignal) {
  const { userId, engine, device, check, verify } = await begin(signal);
  const read = (offset: number) => api.messageRecovery({ action: "read", offset }, signal);
  let page = await read(0);
  check();
  if (!page.wrapped_key || !page.archive) throw new Error("Missing backup");
  const key = await unlockRecoveryKey(userId, passcode, page.public_key, page.wrapped_key);
  check();
  const rows: HistoryRow[] = JSON.parse(await openRecovery(key, archiveScope(userId), page.archive));
  if (!Array.isArray(rows)) throw new Error("Invalid backup");
  if (rows.length) validateHistory(rows);
  let partial = false;
  const ids = new Set(rows.map(row => row.id));
  for (let offset = 0; ; offset += 50) {
    check();
    const items = page.items ?? [];
    for (const item of items) {
      check();
      if (item.user_id !== userId || ids.has(item.id)) continue;
      // A damaged copy from one correspondent must not block every conversation.
      try {
        const text = await openRecovery(key, messageScope(userId, item.sender_id, item.conversation_id), item.ciphertext);
        const row = { text, id: item.id, mine: userId === item.sender_id, created_at: item.created_at,
          conversationId: item.conversation_id };
        validateHistory([row]);
        ids.add(item.id);
        rows.push(row);
      } catch { partial = true; }
    }
    if (items.length < 50) break;
    check();
    page = await read(offset + 50);
  }
  await verify();
  if (rows.length) {
    const first = rows.reduce((a,b) => Date.parse(a.created_at) < Date.parse(b.created_at) ? a : b);
    // Never hide gaps behind a successful sync checkpoint on a partial import.
    await engine.importHistory(device.device_id, rows, partial ? undefined : first.created_at);
    check();
    notifyHistoryImported(userId);
  }
  if (partial) throw new Error("Partial history");
  return rows.length;
}
