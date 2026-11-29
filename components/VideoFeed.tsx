"use client";

import { useMemo, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorState } from "@/components/ui/ErrorState";
import { ListTail } from "@/components/ui/ListTail";
import { VideoCard } from "@/components/VideoCard";
import { VideoGridSkeleton } from "@/components/VideoCardSkeleton";
import { VideoGrid } from "@/components/VideoGrid";
import { api } from "@/lib/api";
import type { FeedSort, Video, VideoFeedResponse } from "@/lib/api";
import { useContentPreferences, useContentPreferencesSettled } from "@/lib/content-preferences";
import {
  readFeedContinuation,
  serverFeedContinuation,
  subscribeFeedContinuation,
} from "@/lib/feed-continuation";
import { resolveBrowseScrollMode } from "@/lib/feed-defaults";
import type { FeedFilters } from "@/lib/feed-url";
import { useInstanceDefaults } from "@/lib/instance-defaults";
import { useAppendingList } from "@/lib/use-appending-list";
import { useSettledSession } from "@/lib/use-settled-session";

/**
 * How many cards stay above the page's rails when an auto-loading feed
 * continues below them. Twelve fills the grid's 1, 2 and 3 column layouts, so
 * the row above the rails is never a ragged one that reads as the end.
 */
const CARDS_ABOVE_CONTINUATION = 12;

// VideoFeed hydrates from an optional server-fetched first page and owns client
// pagination/retry thereafter. Without a seed (backend unavailable server-side,
// /trending, or a route-mocked e2e) it preserves the original browser fetch.
//
// Paging is `useAppendingList`, the same hook the search results use — including
// its honest `hasMore` (the feed reports a `total`, so the last page is now
// known rather than guessed from its length) and the operator-gated auto-load.
export function VideoFeed({
  sort,
  filters = {},
  initialPage,
  prioritizeFirstRow = false,
}: {
  sort: FeedSort;
  filters?: FeedFilters;
  initialPage?: VideoFeedResponse | null;
  prioritizeFirstRow?: boolean;
}) {
  const { tag, category, language, scope } = filters;
  // Infinite scroll is the operator's call (GET /instance defaults). Absent or
  // unrecognised means the Load more button — today's behavior exactly.
  const autoLoad = resolveBrowseScrollMode(useInstanceDefaults()) === "auto";
  const continuation = useSyncExternalStore(
    subscribeFeedContinuation,
    readFeedContinuation,
    serverFeedContinuation,
  );
  // This feed is filtered PER VIEWER by core (ListPublicVideosSorted): the
  // authors this caller muted or blocked, the instances they muted, and — since
  // 0100 — sensitive videos under their own policy override are all dropped
  // server-side, and only for a request that says who the caller is. Firing
  // before the refresh cookie has been redeemed asks as nobody, so a muted
  // author's videos come back to the person who hid them, and the effect never
  // re-runs to correct it.
  //
  // `initialPage` is the home page's SERVER-rendered first page, and a server
  // render has no viewer, so it is the ANONYMOUS answer: keying it under
  // `viewerKey` keeps it for a visitor who settles anonymous (no browser
  // request at all) and retires it for one who settles signed in, who gets
  // exactly one request carrying their token.
  const session = useSettledSession();
  // The viewer's preferred languages narrow the feed through the same
  // ?language param the filter panel uses (a comma-separated list; any match).
  // An explicit language filter wins. A signed-in viewer's first request waits
  // for their preferences, so it is never sent unfiltered and then redone.
  const prefs = useContentPreferences();
  const prefsSettled = useContentPreferencesSettled();
  const viewer = useMemo(
    () => ({ ...session, settled: session.settled && (!session.authed || prefsSettled) }),
    [session, prefsSettled],
  );
  const effectiveLanguage =
    language || (prefs.preferred_languages.length > 0 ? prefs.preferred_languages.join(",") : undefined);

  const list = useAppendingList<Video>({
    queryKey: JSON.stringify([sort, scope, tag, category, effectiveLanguage]),
    viewer,
    // A video published between two pages shifts every row down one.
    getId: (video) => video.id,
    initialPage: initialPage
      ? { items: initialPage.videos, total: initialPage.total }
      : null,
    load: (window, signal) =>
      api
        .getFeed(
          { sort, scope, tag, category, language: effectiveLanguage, limit: window.limit, offset: window.offset },
          signal,
        )
        .then((res) => ({ items: res.videos, total: res.total })),
  });

  if (list.status === "loading") {
    // Same silhouette as the grid that replaces it (and as app/loading.tsx),
    // so the route → client-fetch → data handoff doesn't jump layouts.
    return (
      <div role="status" aria-live="polite">
        <span className="sr-only">Loading videos…</span>
        <VideoGridSkeleton />
      </div>
    );
  }
  if (list.status === "error") {
    return (
      <ErrorState
        message="Could not load videos. The backend may be unavailable."
        onRetry={list.reload}
      />
    );
  }
  if (list.items.length === 0) {
    return tag || category || effectiveLanguage ? (
      <EmptyState
        title="No matching videos"
        message="Nothing matches the active filters. Try removing one."
      />
    ) : (
      <EmptyState title="No videos yet" message="Published videos will appear here." />
    );
  }
  const cards = (videos: Video[], from: number) =>
    videos.map((video, i) => (
      <li key={video.id}>
        <VideoCard
          video={video}
          priority={prioritizeFirstRow && from + i < 3}
          onDeleted={() => list.drop((v) => v.id !== video.id)}
        />
      </li>
    ));
  const tail = (
    <ListTail
      hasMore={list.hasMore}
      autoLoad={autoLoad}
      busy={list.moreStatus === "loading"}
      error={list.moreStatus === "error" ? "Could not load more videos." : null}
      onLoadMore={list.loadMore}
    />
  );

  // A page that renders content after its feed (the home page's rails) gives
  // the feed a slot below that content. An auto-loading feed has no end for
  // anything to follow, so it keeps its first rows here and continues there;
  // the content in between is never moved, and so never remounted.
  //
  // One root and one first grid in both layouts: the operator's mode arrives
  // after the first paint, so the split happens on every hard load, and the
  // cards that stay above the rails must keep their DOM through it.
  const split = autoLoad && continuation !== null;
  const above = split ? list.items.slice(0, CARDS_ABOVE_CONTINUATION) : list.items;
  const later = split ? list.items.slice(CARDS_ABOVE_CONTINUATION) : [];
  return (
    <div className="flex flex-col gap-6">
      <VideoGrid>{cards(above, 0)}</VideoGrid>
      {!split || !continuation
        ? tail
        : later.length > 0 || list.hasMore
          ? createPortal(
              // mt-10 is the grid's own row gap, so with no rail in between
              // the two lists read as one.
              <div className="mt-10 flex flex-col gap-6">
                {later.length > 0 ? (
                  <VideoGrid ariaLabel="More videos">
                    {cards(later, CARDS_ABOVE_CONTINUATION)}
                  </VideoGrid>
                ) : null}
                {tail}
              </div>,
              continuation,
            )
          : null}
    </div>
  );
}
