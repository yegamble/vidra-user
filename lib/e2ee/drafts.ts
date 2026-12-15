// Encrypted-message drafts are a one-navigation handoff between the inbox's
// New-message dialog and the encrypted thread composer. Keep them only in this
// JavaScript realm: plaintext must never be placed in a URL or browser storage.
import { onE2EESessionChange } from "./session";
const drafts = new Map<string, string>();
const listeners = new Set<() => void>();
const changed = () => { for (const listener of listeners) listener(); };
onE2EESessionChange(() => { drafts.clear(); changed(); });

export function subscribeDrafts(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Hold a draft until the matching encrypted composer mounts. */
export function stashEncryptedDraft(conversationId: string, body: string): void {
  if (body) drafts.set(conversationId, body);
  else drafts.delete(conversationId);
  changed();
}

/**
 * Keep the draft through navigation and render retries until the send succeeds.
 */
export function readEncryptedDraft(conversationId: string): string | undefined {
  return drafts.get(conversationId);
}

/** Remove a handed-off draft so reopening the thread cannot replay it. */
export function discardEncryptedDraft(conversationId: string): void {
  stashEncryptedDraft(conversationId, "");
}

/** Test seam: isolate the module-level handoff between unit tests. */
export function __resetEncryptedDraftsForTest(): void {
  drafts.clear();
}
