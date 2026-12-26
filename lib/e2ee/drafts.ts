import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { scopedStore } from "./account-store";
import { DISAPPEARING_OPTIONS, type DisappearingOption } from "./envelope";
import { accountDraftPrefix, captureE2EESession, onE2EESessionChange } from "./session";

// `held` marks a draft whose send was attempted and could not reach the other
// person yet. The composer shows why for as long as the draft exists. It is not
// restored after a reload: the next send attempt reports the current state.
type Draft = { body: string; timer: DisappearingOption; held?: true };
const drafts = new Map<string, Draft>();
let key: Uint8Array | undefined;
const listeners = new Set<() => void>();
// The conversation list reads every unsent text at once. The map is rebuilt on
// each change so a subscriber can compare it by identity.
const NONE: ReadonlyMap<string, string> = new Map();
let bodies = NONE;
const changed = () => {
  bodies = new Map([...drafts].filter(([, d]) => d.body.trim()).map(([id, d]) => [id, d.body]));
  for (const listener of listeners) listener();
};
onE2EESessionChange(() => { reset(); changed(); });

function storageId(id: string) {
  return accountDraftPrefix(captureE2EESession().userId) + encodeURIComponent(id);
}

const encoder = new TextEncoder();
// Only ciphertext goes to tab storage. Authenticate the account, version and
// thread so moving a saved record can never prefill a different conversation.
function cipher(secret: Uint8Array, nonce: Uint8Array, name: string) {
  return xchacha20poly1305(secret, nonce, encoder.encode(name));
}

/** Finish restoration before either the dialog or the composer can edit. */
export async function prepareEncryptedDraft(id: string) {
  try {
    const session = captureE2EESession();
    const secret = await scopedStore(session.userId).draftKey();
    session.assertCurrent();
    key = secret;
    if (drafts.has(id)) return;
    const name = storageId(id);
    const stored = sessionStorage.getItem(name);
    if (!stored || stored.length > 50000) return;
    const data = Uint8Array.from(atob(stored), c => c.charCodeAt(0));
    const plain = cipher(secret, data.subarray(0, 24), name).decrypt(data.subarray(24));
    const { body, timer } = JSON.parse(new TextDecoder().decode(plain));
    if (typeof body === "string" && body.length <= 5000 && DISAPPEARING_OPTIONS.some(o => o.value === timer)) {
      drafts.set(id, { body, timer });
      changed();
    }
  } catch { /* Missing storage or unreadable records must not block composing. */ }
}

/** Reload every draft this tab saved, so the list can show them before a thread is opened. */
export async function restoreEncryptedDrafts() {
  let ids: string[];
  try {
    const prefix = accountDraftPrefix(captureE2EESession().userId);
    ids = Object.keys(sessionStorage).filter(k => k.startsWith(prefix))
      .map(k => decodeURIComponent(k.slice(prefix.length)));
  } catch { return; }
  for (const id of ids) await prepareEncryptedDraft(id);
}

export const draftBodies = () => bodies;
export const noDraftBodies = () => NONE;

export function subscribeDrafts(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// Save synchronously on every edit. A deferred write can lose the final
// keystroke on reload or resurrect a draft after a successful send.
export function stashEncryptedDraft(
  id: string,
  body: string,
  timer = drafts.get(id)?.timer ?? "off",
  held = drafts.get(id)?.held,
): void {
  const draft: Draft = held && body ? { body, timer, held } : { body, timer };
  if (body || timer !== "off") drafts.set(id, draft);
  else drafts.delete(id);
  try {
    const name = storageId(id);
    // On quota failure prefer memory-only editing over replaying stale text.
    sessionStorage.removeItem(name);
    if (key && body) {
      const nonce = crypto.getRandomValues(new Uint8Array(24));
      const sealed = cipher(key, nonce, name).encrypt(encoder.encode(JSON.stringify({ body, timer })));
      sessionStorage.setItem(name, btoa(String.fromCharCode(...nonce, ...sealed)));
    }
  } catch { /* Keep the in-memory draft. Never fall back to storing plaintext. */ }
  changed();
}

export function draftSnapshot(id: string) {
  return drafts.get(id);
}

export function readEncryptedDraft(conversationId: string): string | undefined {
  return drafts.get(conversationId)?.body || undefined;
}

/** Remove a handed-off draft so reopening the thread cannot replay it. */
export function discardEncryptedDraft(conversationId: string): void {
  stashEncryptedDraft(conversationId, "");
}

function reset() {
  drafts.clear();
  bodies = NONE;
  key = undefined;
}

export { reset as __resetEncryptedDraftsForTest };
