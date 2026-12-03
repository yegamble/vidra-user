// Where a feed continues below whatever its page renders after the first rows
// (the home page's Live and "For you" rails). The page mounts one slot; the
// feed reads it through useSyncExternalStore and portals its later rows there.
// A module store rather than context because the feed sits inside a keyed
// Suspense boundary and the slot outside it.

let node: HTMLElement | null = null;
const listeners = new Set<() => void>();

/** Ref callback for the slot element: the node on mount, null on unmount. */
export function setFeedContinuationNode(next: HTMLElement | null): void {
  if (node === next) return;
  node = next;
  for (const listener of listeners) listener();
}

export function subscribeFeedContinuation(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
}

export function readFeedContinuation(): HTMLElement | null {
  return node;
}

/** The server renders no portal, so the feed is whole in the HTML it sends. */
export function serverFeedContinuation(): HTMLElement | null {
  return null;
}
