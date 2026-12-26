import { useEffect, useState } from "react";

import { api } from "@/lib/api";
import { onConversationRead } from "@/lib/messaging/thread-events";

// The header bell and the bottom tab bar both refresh the unread count on every
// navigation. One shared request per navigation keeps that to a single call on
// the per-IP API budget instead of two.
let inflight: { key: string; promise: Promise<number> } | null = null;

export function fetchUnreadNotificationCount(key: string): Promise<number> {
  if (inflight?.key === key) return inflight.promise;
  const promise = api.getUnreadNotificationCount().then((res) => res.unread_count);
  const entry = { key, promise };
  inflight = entry;
  // Settled results are never reused: the next navigation (or a revisit) refetches.
  const clear = () => {
    if (inflight === entry) inflight = null;
  };
  promise.then(clear, clear);
  return promise;
}

/**
 * A counter that moves when the unread count may have changed WITHOUT a
 * navigation: a thread was read (which reads its message notifications on the
 * server), or the tab regained focus. Callers refetch when it changes and fold
 * it into the fetch key, so the bell and the tab bar still share one request.
 */
export function useUnreadRefreshStamp(): number {
  const [stamp, setStamp] = useState(0);
  useEffect(() => {
    const bump = () => setStamp((n) => n + 1);
    const off = onConversationRead(bump);
    window.addEventListener("focus", bump);
    return () => {
      off();
      window.removeEventListener("focus", bump);
    };
  }, []);
  return stamp;
}
