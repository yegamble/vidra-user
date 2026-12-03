"use client";

import { useState } from "react";

import { useT } from "@/components/I18nProvider";
import { LoadMoreButton, LoadMoreSentinel } from "@/components/ui/LoadMoreButton";
import { Spinner } from "@/components/ui/Spinner";
import { shouldRenderLoadMore, useAutoLoad } from "@/lib/use-auto-load";

export type ListTailProps = {
  /** Whether another page exists. Nothing renders when it does not. */
  hasMore: boolean;
  /** Whether the operator turned infinite scroll on (`browse_scroll_mode`). */
  autoLoad: boolean;
  /** Whether a page is already in flight. */
  busy: boolean;
  /** The last page error, if any — shown on the button, which is the retry. */
  error?: string | null;
  onLoadMore: () => void;
};

/**
 * ListTail — what goes after the last row of a "Load more" list: the auto-load
 * sentinel, then the manual button.
 *
 * Both, never one. A scroll sentinel is invisible to a keyboard or
 * screen-reader user, so the button keeps rendering whenever auto-load is off
 * OR the last automatic page failed. That rule is `shouldRenderLoadMore`; this
 * component is where the browse lists share it instead of each remembering it.
 *
 * A failed page also stands the sentinel down until a retry lands. It has not
 * moved, so watching it again would re-request the same page for as long as it
 * stays in view. The button is the retry, and it stays mounted while that retry
 * is in flight: a button that left the moment it was pressed would drop
 * keyboard focus and never show "Loading more…".
 *
 * It exists as a component rather than as part of `useAppendingList` because
 * the sentinel ref belongs to the element that mounts it: a hook handing a ref
 * back inside its result object makes every read of that object a ref access
 * during render.
 */
export function ListTail({ hasMore, autoLoad, busy, error = null, onLoadMore }: ListTailProps) {
  const t = useT();
  // Derived during render, not in an effect: the observer below must never see
  // one commit with auto-load on and an error already known.
  const [recovering, setRecovering] = useState(false);
  if (error && !recovering) setRecovering(true);
  if (recovering && !error && !busy) setRecovering(false);
  const auto = autoLoad && !recovering;
  const sentinelRef = useAutoLoad({ enabled: auto, hasMore, busy, onLoadMore });
  if (!hasMore) return null;
  return (
    <>
      <LoadMoreSentinel ref={sentinelRef} />
      {auto ? (
        // Auto mode has no button to read "Loading more…", so the tail says it.
        // Mounted before anything loads: a screen reader announces a change
        // inside a region it already knows, not a region that just appeared.
        <div aria-live="polite" className={busy ? "flex justify-center py-2" : undefined}>
          {busy ? <Spinner label={t("common.loadingMore")} /> : null}
        </div>
      ) : null}
      {shouldRenderLoadMore({ hasMore, autoLoad: auto, error }) ? (
        <LoadMoreButton busy={busy} error={error} onClick={onLoadMore} />
      ) : null}
    </>
  );
}
