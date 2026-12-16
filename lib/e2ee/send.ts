import { api } from "@/lib/api";
import { recoveryCopies } from "./recovery";
import { getEngine } from "./engine";

// Client-generated id for a message we send: the outbox key AND the React key of
// its bubble, so the optimistic render and the persisted record are the same row.
function newMessageId(): string {
  return typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : `sent-${Date.now()}-${Math.random()}`;
}

type Sent = (id: string, text: string, expiresAt?: string) => void;
const listeners = new Set<{ user: string; conversation: string; notify: Sent }>();

export function onEncryptedSend(user: string, conversation: string, notify: Sent) {
  const listener = { user, conversation, notify };
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// Only an explicit send action calls this. Never post a draft on mount or retry
// automatically after the server has accepted an envelope.
export async function sendEncrypted(
  conversationId: string, recipient: string, me: string, text: string, expires?: number,
) {
  const engine = await getEngine();
  const { sender_device_id, envelopes, skipped } = await engine.encryptMessage(recipient, me, text);
  if (!envelopes.length) throw new Error("The other person has no devices that can receive this yet.");
  const recovery = expires === undefined ? await recoveryCopies(me, recipient, conversationId, text) : {};
  const res = await api.sendEncryptedMessage(conversationId, {
    sender_device_id,
    envelopes,
    ...recovery,
    ...(expires !== undefined ? { expires_in_seconds: expires } : {}),
  });
  // Fan-out excludes this device. Remember our copy before navigating, but
  // never turn a failed local write into a second send.
  const id = newMessageId();
  const saved = await engine.recordOwnMessage({
    id, conversationId, text, recipient_user_id: recipient,
    created_at: res.created_at || new Date().toISOString(),
    expires_at: res.expires_at,
  }).then(() => true, () => false);
  for (const listener of listeners) {
    if (listener.user === me && listener.conversation === conversationId) listener.notify(id, text, res.expires_at);
  }
  const reached = envelopes.length;
  return { saved, partial: skipped.length ? { reached, total: reached + skipped.length } : null };
}
