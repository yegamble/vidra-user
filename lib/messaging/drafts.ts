// Unsent text of standard (plaintext) threads, one draft per conversation.
// Encrypted threads never come through here: their text is sealed before it is
// stored (lib/e2ee/drafts). The inbox reads both stores.
//
// A draft stays in this browser tab: it is kept in memory and in tab storage,
// under the signed-in account's own prefix, and no request ever carries it.
// The session module sweeps that storage on sign-out and on an account change,
// on pages that never loaded this module too.
import { accountThreadDraftPrefix, captureE2EESession, onE2EESessionChange } from "@/lib/e2ee/session";

// The server's message limit. Nothing longer could be sent, so nothing longer is kept.
const MAX_DRAFT_LENGTH = 5000;

// Replaced on every change, never mutated, so a subscriber can compare it by identity.
let bodies: ReadonlyMap<string, string> = new Map();
const listeners = new Set<() => void>();
function publish(next: ReadonlyMap<string, string>) {
  bodies = next;
  for (const listener of listeners) listener();
}

/** The storage prefix of the signed-in account, or null when nobody is signed in. */
function accountPrefix(): string | null {
  try { return accountThreadDraftPrefix(captureE2EESession().userId); } catch { return null; }
}

// Runs when this module first loads and whenever the account changes, so one
// account's text is never held in memory for the next.
function load() {
  const next = new Map<string, string>();
  const prefix = accountPrefix();
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (!prefix || !key.startsWith(prefix)) continue;
      const body = sessionStorage.getItem(key);
      if (body?.trim() && body.length <= MAX_DRAFT_LENGTH) next.set(decodeURIComponent(key.slice(prefix.length)), body);
    }
  } catch { /* Storage is unavailable or unreadable: start with what was read. */ }
  publish(next);
}
onE2EESessionChange(load);
load();

/** Every conversation holding unsent text, for the conversation list. */
export const threadDraftBodies = () => bodies;

export function subscribeThreadDrafts(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function readThreadDraft(conversationId: string): string {
  return bodies.get(conversationId) ?? "";
}

// Saved synchronously on every edit, like the encrypted drafts: a deferred
// write can lose the last keystroke on reload or bring back text already sent.
/** Keep `text` as the conversation's draft. Blank text removes it. */
export function stashThreadDraft(conversationId: string, text: string): void {
  const prefix = accountPrefix();
  if (!prefix) return; // Signed out: there is no account to keep it for.
  const body = text.trim() ? text.slice(0, MAX_DRAFT_LENGTH) : "";
  try {
    const name = prefix + encodeURIComponent(conversationId);
    // Removed first: if the write is refused, a reload must not replay older text.
    sessionStorage.removeItem(name);
    if (body) sessionStorage.setItem(name, body);
  } catch { /* Storage is disabled or full: the draft lives in memory, and typing goes on. */ }
  const next = new Map(bodies);
  if (body) next.set(conversationId, body);
  else next.delete(conversationId);
  publish(next);
}
