import { api, type EncryptedMessage } from "@/lib/api";
import { ApiError } from "@/lib/api/client";
import type { E2EEEngine } from "./engine";
import { captureE2EESession } from "./session";
import type { HistoryRow } from "./transfer-crypto";

// The plaintext cache alone doesn't tell us the conversation, author or expiry.
// Enumerate encrypted inboxes without opening the threads or marking them read.
export async function collectHistory(
  engine: Pick<E2EEEngine, "ownMessages" | "decryptEnvelope" | "transferredMessages">,
  deviceId: string,
  signal: AbortSignal,
  registeredAt?: string,
  before?: string,
) {
  const cutoff = before === undefined ? Infinity : Date.parse(before);
  const inRange = (time: string) => Date.parse(time) < cutoff;
  const { userId, assertCurrent } = captureE2EESession();
  const check = () => { signal.throwIfAborted(); assertCurrent(); };
  const rows: HistoryRow[] = [];
  const seen = new Set<string>();
  const limit = 100;
  let skipped = 0;
  let missing = false;
  let bytes = 0;
  let pages = 0;
  for (let offset = 0; ; offset += limit) {
    check();
    const { conversations } = await api.getConversations({ limit, offset }, signal);
    check();
    for (const { id: conversationId, encrypted } of conversations) {
      if (!encrypted || seen.has(conversationId)) continue;
      seen.add(conversationId);
      const start = rows.length;
      const local: EncryptedMessage[] = [];
      let earliestSibling = Infinity;
      let before_id: string | undefined;
      do {
        check();
        // Leave headroom for live reads when a background export spans many pages.
        if (before && ++pages > 20) {
          await new Promise(resolve => setTimeout(resolve, 800));
          check();
        }
        const page = await api.getConversationMessages(conversationId, { limit, before_id }, signal);
        check();
        if (!("envelopes" in page)) throw new Error("Expected an encrypted conversation");
        for (const env of page.envelopes) {
          if (env.conversation_id !== conversationId || env.expires_at || !inRange(env.created_at)) continue;
          if (env.recipient_device_id !== deviceId) {
            if (env.sender_user_id !== userId) earliestSibling = Math.min(earliestSibling, Date.parse(env.created_at));
            continue;
          }
          bytes += env.ciphertext.length;
          if (bytes > 32 * 1024 * 1024) throw new RangeError("History too large");
          local.push(env);
        }
        const cursor = page.envelopes.at(-1)?.id;
        if (page.envelopes.length < limit) break;
        if (!cursor || before_id === cursor) throw new Error("History cursor did not advance");
        before_id = cursor;
      } while (before_id);

      // Establish older pre-key sessions first. The engine reuses cached reads.
      for (const env of local.reverse()) {
        check();
        const text = await engine.decryptEnvelope(env).catch((error: unknown) => {
          // An unavailable sender directory must not advance an automatic
          // checkpoint over an otherwise readable message.
          if (before && error instanceof ApiError && error.status !== 404) throw error;
          return null;
        });
        check();
        if (text === null) { skipped++; continue; }
        rows.push({ conversationId, id: env.id, mine: env.sender_user_id === userId, created_at: env.created_at, text });
      }
      const own = await engine.ownMessages(conversationId);
      check();
      for (const { id, text, created_at, expires_at } of own) {
        if (!expires_at && inRange(created_at)) rows.push({ conversationId, id, mine: true, created_at, text });
      }
      // A later transfer can carry forward history that originated elsewhere.
      // Do not re-export an overlapping fan-out as a second live message.
      const native = rows.slice(start);
      const directions = new Set(native.map(row => row.mine));
      const nativeIds = new Set(native.map(row => row.id));
      const copies = await engine.transferredMessages(conversationId);
      check();
      for (const row of copies) {
        if (nativeIds.has(row.id) || !inRange(row.created_at)) continue;
        if (!directions.has(row.mine) || (registeredAt && Date.parse(row.created_at) < Date.parse(registeredAt))) {
          rows.push(row);
        }
      }
      // A fresh browser must not lock in an empty snapshot and disable
      // automatic recovery of messages still held only by older devices.
      if (Number.isFinite(earliestSibling) && !rows.slice(start).some(row =>
        !row.mine && Date.parse(row.created_at) <= earliestSibling + 1000)) missing = true;
    }
    if (conversations.length < limit) break;
  }
  return { rows, skipped, missing };
}
