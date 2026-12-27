import { storageKeyForNewSetting } from "@/lib/storage-keys";

const draftPrefix = storageKeyForNewSetting("secure-draft.v1.");
export function accountDraftPrefix(id: string) {
  return draftPrefix + encodeURIComponent(id) + ".";
}
// Unsent text of standard threads (lib/messaging/drafts). It is not encrypted,
// but it belongs to one account all the same and is swept on the same rules.
const threadDraftPrefix = storageKeyForNewSetting("thread-draft.v1.");
export function accountThreadDraftPrefix(id: string) {
  return threadDraftPrefix + encodeURIComponent(id) + ".";
}

// Captured operations must never continue using a different account's bearer.
let userId: string | null = null;
let generation = 0;
const listeners = new Set<() => void>();

export function onE2EESessionChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setE2EEUser(next: string | null, mode: "restore" | "login" = "login"): void {
  if (next === userId) return;
  // Also run on pages that never loaded the encrypted composer. Only silent
  // session restoration may reuse drafts left by the preceding page load.
  try {
    const keep = !userId && mode === "restore" && next ? [accountDraftPrefix(next), accountThreadDraftPrefix(next)] : [];
    for (const key of Object.keys(sessionStorage)) {
      if (!key.startsWith(draftPrefix) && !key.startsWith(threadDraftPrefix)) continue;
      if (!keep.some(prefix => key.startsWith(prefix))) sessionStorage.removeItem(key);
    }
  } catch { /* Storage may be disabled. */ }
  userId = next;
  generation++;
  for (const listener of listeners) listener();
}

export function captureE2EESession() {
  if (!userId) throw new Error("Sign in to use secure messaging.");
  const capturedGeneration = generation;
  return {
    userId,
    generation,
    assertCurrent() {
      if (capturedGeneration !== generation) throw new Error("The signed-in account changed.");
    },
  };
}
