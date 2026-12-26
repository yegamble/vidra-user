"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";

import { useOptionalSession } from "@/components/auth/AuthProvider";
import { AccountResultCard, ChannelResultCard } from "@/components/EntityResultCard";
import { FederatedOriginBadge } from "@/components/FederatedOriginBadge";
import { SearchFilters as SearchFilterPanel } from "@/components/SearchFilters";
import { Avatar } from "@/components/ui/Avatar";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorState } from "@/components/ui/ErrorState";
import { ListTail } from "@/components/ui/ListTail";
import { RestrictedModePlaceholder } from "@/components/RestrictedModePlaceholder";
import { Skeleton } from "@/components/ui/Skeleton";
import { Tabs } from "@/components/ui/Tabs";
import { VideoActionsMenu } from "@/components/VideoActionsMenu";
import { VideoCardPreview } from "@/components/VideoCardPreview";
import { useT } from "@/components/I18nProvider";
import { ApiError, api, channelAvatarUrl, errorMessage, getAccessToken } from "@/lib/api";
import type { AccountSearchResult, Channel, Video } from "@/lib/api";
import { cn } from "@/lib/cn";
import { resolveBrowseScrollMode } from "@/lib/feed-defaults";
import { formatCount, formatDuration, pluralize, relativeTime } from "@/lib/format";
import type { InstanceSearchBlock } from "@/lib/instance-config.server";
import { useInstanceDefaults } from "@/lib/instance-defaults";
import { miniatureDisplayName } from "@/lib/miniature-name";
import { trackSearchEvent } from "@/lib/search-events";
import {
  readRemoteSearchResults,
  remoteVideoToCard,
  searchQueryLooksRemote,
} from "@/lib/remote-search";
import type { RemoteSearchActor, RemoteSearchResult } from "@/lib/remote-search";
import {
  activeSearchFilterCount,
  searchApiFilters,
  searchFilterKey,
  searchHref,
  type SearchFilters,
  type SearchResultType,
} from "@/lib/search-url";
import { useAppendingList } from "@/lib/use-appending-list";
import { useSettledOptionalSession } from "@/lib/use-settled-session";
import { useVideoCardPresentation } from "@/lib/use-video-card-presentation";

// Measure the space left by the sidebar. Below 640px a stacked row gives
// the preview and its controls the full width. Loading reserves the same space.
const VIDEO_LIST = "@container/results flex flex-col gap-4";
const VIDEO_ROW =
  "grid grid-cols-1 items-start gap-2 @min-[640px]/results:grid-cols-[min(47%,560px)_minmax(0,1fr)] @min-[640px]/results:gap-4";

function SearchResultsSkeleton({ count = 5 }: { count?: number }) {
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="search-results-loading"
    >
      <span className="sr-only">Searching…</span>
      <ul aria-hidden className={VIDEO_LIST}>
        {Array.from({ length: count }).map((_, index) => (
          <li
            key={index}
            data-testid="search-result-skeleton"
            className={VIDEO_ROW}
          >
            <Skeleton className="aspect-video w-full rounded-[10px]" />
            <div className="flex min-w-0 flex-col gap-2 pt-1">
              <Skeleton className="h-5 w-11/12" />
              <Skeleton className="h-3 w-2/5" />
              <div className="flex h-11 items-center gap-2">
                <Skeleton className="size-6 rounded-full" />
                <Skeleton className="h-3 w-1/3" />
              </div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

// The identity-card silhouette, for the channel and account tabs.
function EntityResultsSkeleton({ count = 6 }: { count?: number }) {
  return (
    <div role="status" aria-live="polite" data-testid="search-results-loading">
      <span className="sr-only">Searching…</span>
      <ul aria-hidden className="grid gap-4 sm:grid-cols-2">
        {Array.from({ length: count }).map((_, index) => (
          <li key={index} className="flex gap-3 rounded-2xl bg-surface-muted p-4">
            <Skeleton className="h-12 w-12 shrink-0 rounded-full" />
            <div className="flex min-w-0 flex-1 flex-col gap-2 pt-1">
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-3 w-1/3" />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The result count for one tab. Two things it refuses to do: guess, and
 * overstate.
 *
 * A backend that reports no total renders nothing at all — "20 results" derived
 * from the page length is how the admin lists came to claim "100 videos" on an
 * instance with thousands. And when the search service says its count is a
 * FLOOR (`total_is_lower_bound`: its ranker hit a recall cap, so matches exist
 * that were never scored) the number is shown as "1,000+", never as an exact
 * figure. That distinction earns its keep the moment auto-load is on: infinite
 * scroll reaches that boundary in seconds, where the button took twenty-five
 * clicks to get near it.
 */
function ResultCount({
  total,
  lowerBound,
  noun,
}: {
  total: number | null;
  lowerBound: boolean;
  noun: string;
}) {
  if (total === null) return null;
  return (
    <p className="text-sm font-semibold tabular-nums text-fg-muted">
      {total}
      {lowerBound ? "+" : ""} {pluralize(total, noun)}
      {lowerBound ? (
        <span className="ml-1 font-normal">
          — the ranker stopped counting here; there are more.
        </span>
      ) : null}
    </p>
  );
}

/**
 * The last line of a finished list. A list that simply stops looks the same as
 * one that stalled, and infinite scroll reaches the end in seconds. When the
 * server said its count is a floor, more matched than a search can list, so the
 * line says what to do about that. Only that flag: the count against the rows
 * on screen proves nothing once a seam row has been dropped.
 */
function EndOfResults({ lowerBound }: { lowerBound: boolean }) {
  const t = useT();
  return (
    <p className="text-center text-footnote text-fg-muted">
      {t(lowerBound ? "search.endRefine" : "search.end")}
    </p>
  );
}

// Thumbnail and title are parallel watch links. Channel and menu actions
// remain independent of both the preview and the result-click event.
function SearchResultRow({
  video,
  onDeleted,
  onSelect,
}: {
  video: Video;
  onDeleted: () => void;
  /** Fired when the row's title link is activated (search.result_clicked). */
  onSelect?: () => void;
}) {
  // A federated remote row: links to the remote watch surface, shows its
  // origin-domain badge, and uses the locally cached remote thumbnail. Its
  // channel_handle is a "name@domain" identity, not a local route.
  const {
    isRemote,
    watchHref,
    restrictedHidden,
    blurSensitive,
    markSensitive,
    previewEligible,
    previewSrc,
    posterSrc,
    signInRequired,
    duration,
  } = useVideoCardPresentation(video);
  // Miniature attribution (config-parity W5): same rule as the grid VideoCard.
  const preferAuthorName =
    useInstanceDefaults()?.miniature_prefer_author_display_name === true;
  const attributionName = miniatureDisplayName(video, preferAuthorName);

  const meta: string[] = [];
  if (typeof video.views === "number") meta.push(`${formatCount(video.views)} views`);
  const when = relativeTime(video.published_at ?? video.created_at);
  if (when) meta.push(when);

  if (restrictedHidden) {
    return (
      <RestrictedModePlaceholder
        as="li"
        variant="row"
        className="min-h-24 border-b border-border-subtle py-3 text-sm"
      />
    );
  }

  return (
    <li
      data-testid="search-result-row"
      className={cn("group/card", VIDEO_ROW)}
    >
      <div onClick={onSelect}>
        {/* hasStoryboard stays false — see useVideoCardPresentation for why no
            card may claim a storyboard its payload never advertised. */}
        <VideoCardPreview
          videoId={video.id}
          title={video.title}
          href={watchHref}
          src={previewSrc}
          poster={posterSrc}
          duration={duration}
          hasStoryboard={false}
          previewEnabled={previewEligible}
          mode={video.privacy === "public" ? "resume" : "inline"}
          className="rounded-[10px]"
          posterClassName={cn(
            "transition-transform group-hover/preview:scale-[1.02]",
            blurSensitive && "scale-110 blur-2xl",
          )}
          fallback={
            <div className="media-placeholder absolute inset-0 flex items-center justify-center text-xs text-fg-muted">
              No preview
            </div>
          }
          overlay={
            <>
              {markSensitive ? (
                <span
                  title={video.sensitive_reason || undefined}
                  className="absolute bottom-3 left-2 rounded-md bg-black/60 px-1.5 py-0.5 text-caption font-semibold text-white"
                >
                  Sensitive
                </span>
              ) : null}
              {duration !== null ? (
                <span className="absolute bottom-3 right-2 rounded-md bg-black/60 px-1.5 py-0.5 text-caption font-semibold tabular-nums text-white group-data-[preview-active=true]/preview:hidden">
                  {formatDuration(duration)}
                </span>
              ) : null}
            </>
          }
        />
      </div>
      <div className="relative flex min-w-0 flex-col gap-1 @min-[800px]/results:gap-2">
        <div className="relative mr-11 min-h-11">
          <Link
            href={watchHref}
            prefetch={false}
            onClick={onSelect}
            className="focus-ring block rounded-md after:absolute after:inset-0"
          >
            <h3 className="line-clamp-2 text-headline leading-snug wrap-anywhere text-fg @min-[900px]/results:text-[19px]">
              {video.title}
            </h3>
          </Link>
          {meta.length > 0 ? (
            <p className="mt-1 text-footnote text-fg-muted">{meta.join(" · ")}</p>
          ) : null}
        </div>
        {isRemote && video.domain ? (
          // Federated origin badge (the tri-protocol ribbon's third pinned
          // placement — Badge `federated` wears it on the top edge).
          <span className="relative flex max-w-full">
            <FederatedOriginBadge
              variant="ribbon"
              domain={video.domain}
              title={`Federated video from ${video.domain}`}
              className="relative z-10"
            />
          </span>
        ) : null}
        {video.channel_handle ? (
          isRemote ? (
            // Remote channel identity ("name@domain") — not a local channel route.
            <span className="truncate text-footnote text-fg-muted">{attributionName}</span>
          ) : (
            <Link
              href={`/channels/${video.channel_handle}`}
              className="focus-ring flex min-h-11 w-fit max-w-full items-center gap-2 rounded text-footnote text-fg-muted transition-colors hover:text-fg"
            >
              <Avatar
                src={channelAvatarUrl(video.channel_handle)}
                name={attributionName}
                className="size-6 text-xs"
              />
              <span className="truncate">{attributionName}</span>
            </Link>
          )
        ) : null}
        {video.description && !markSensitive && !signInRequired ? (
          <p className="hidden text-footnote leading-relaxed wrap-anywhere text-fg-muted @min-[640px]/results:line-clamp-2">
            {video.description}
          </p>
        ) : null}
        <div className="absolute -top-1.5 -right-2 z-20 opacity-0 transition-opacity duration-150 group-hover/card:opacity-100 group-focus-within/card:opacity-100 [@media(hover:none)]:opacity-100">
          <VideoActionsMenu video={video} onDeleted={onDeleted} />
        </div>
      </div>
    </li>
  );
}

// RemoteActorResult renders a resolved remote channel/account search hit
// (config-parity W13): the followable identity with its origin-domain badge,
// an "Open original" link to the actor on its home instance, and — for
// channels, signed-in viewers only — the same follow affordance the
// subscriptions page offers (POST /me/remote-follows).
function RemoteActorResult({
  type,
  actor,
}: {
  type: "channel" | "account";
  actor: RemoteSearchActor;
}) {
  const [followState, setFollowState] = useState<"idle" | "busy" | "done">("idle");
  const [followError, setFollowError] = useState<string | null>(null);
  const canFollow = type === "channel" && getAccessToken() !== null;

  async function follow() {
    if (followState !== "idle") return;
    setFollowState("busy");
    setFollowError(null);
    try {
      await api.createRemoteFollow({ actor_url: actor.actor_url });
      setFollowState("done");
    } catch (err) {
      setFollowState("idle");
      if (err instanceof ApiError && err.status === 503) {
        setFollowError("Federation is disabled on this instance.");
      } else {
        setFollowError(errorMessage(err, "Could not follow this channel."));
      }
    }
  }

  return (
    <li className="flex flex-wrap items-center gap-3 border-b border-border-subtle py-3">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="truncate text-sm font-semibold text-fg">{actor.handle}</p>
        <span className="flex max-w-full flex-wrap items-center gap-1">
          <FederatedOriginBadge
            domain={actor.domain}
            title={`Federated ${type} from ${actor.domain}`}
            className="w-fit"
            withProtocol
          />
          <span className="text-[11px] text-fg-muted">
            {type === "channel" ? "Remote channel" : "Remote account"}
          </span>
        </span>
        {followError ? <p className="text-xs text-danger">{followError}</p> : null}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {canFollow ? (
          <button
            type="button"
            onClick={() => void follow()}
            disabled={followState !== "idle"}
            className="focus-ring rounded-full bg-surface-muted px-3 py-1.5 text-xs font-semibold text-fg transition-colors hover:bg-surface disabled:opacity-60"
          >
            {followState === "done" ? "Requested" : followState === "busy" ? "Following…" : "Follow"}
          </button>
        ) : null}
        <a
          href={actor.actor_url}
          target="_blank"
          rel="noopener noreferrer"
          className="focus-ring rounded-full px-3 py-1.5 text-xs font-semibold text-fg-muted transition-colors hover:text-fg"
        >
          Open original
        </a>
      </div>
    </li>
  );
}

/**
 * The videos tab. Owns the facet panel (the facets narrow videos and nothing
 * else, so they belong inside this tab rather than above all three), the local
 * result rows, and the "From the fediverse" group.
 */
function VideoResults({
  query,
  filters,
  type,
  remoteHintEnabled,
  personalizedActive,
  autoLoad,
}: {
  query: string;
  filters: SearchFilters;
  type: SearchResultType;
  remoteHintEnabled: boolean;
  personalizedActive: boolean;
  autoLoad: boolean;
}) {
  const t = useT();
  // Resolved URI/handle hits ride the first page's response, not the row list —
  // they are a different question ("what does this pasted link point at") with a
  // different answer shape, and they are not paginated.
  const [remote, setRemote] = useState<RemoteSearchResult[]>([]);
  // What the server searched for instead when the words as typed matched nothing.
  const [corrected, setCorrected] = useState("");
  // A search answer is PER VIEWER: core drops the accounts this caller has
  // muted or blocked, and ranks personally for a signed-in caller whose
  // instance and preference allow it. Asking before the refresh cookie has
  // been redeemed asks as an anonymous visitor, and the page never re-asks —
  // so the muted author's videos stay on screen. `useSettledOptionalSession`
  // rather than the strict variant because this component also renders with
  // no AuthProvider above it (see its docblock), where no viewer can arrive.
  const viewer = useSettledOptionalSession();

  const list = useAppendingList<Video>({
    queryKey: searchFilterKey(query, filters),
    viewer,
    // Every page is ranked afresh, so a result can slide across the seam.
    getId: (video) => video.id,
    load: (window, signal) =>
      api
        .searchVideos(
          query,
          { ...searchApiFilters(filters), limit: window.limit, offset: window.offset },
          signal,
        )
        .then((res) => {
          if (window.offset === 0) {
            setRemote(readRemoteSearchResults(res));
            setCorrected(res.corrected_query ?? "");
            // A search was submitted and produced this many local results — the
            // signal the search service learns ranking from.
            trackSearchEvent({ type: "search.submitted", query, count: res.videos.length });
          }
          return {
            items: res.videos,
            total: res.total,
            totalIsLowerBound: res.total_is_lower_bound,
            hasMore: res.has_more,
          };
        }),
  });

  const panel = (
    <div className="mb-3 sm:mb-4">
      <SearchFilterPanel query={query} filters={filters} type={type} />
    </div>
  );

  if (list.status === "loading") {
    return (
      <>
        {panel}
        <SearchResultsSkeleton />
      </>
    );
  }
  if (list.status === "error") {
    return (
      <>
        {panel}
        <ErrorState message="Search failed. Please try again." onRetry={list.reload} />
      </>
    );
  }

  // The remote group (config-parity W13): resolved URI/handle hits from the
  // first page, rendered above the local results. Video hits reuse the same
  // remote-card row treatment; channel/account hits get the identity row.
  const remoteGroup =
    remote.length > 0 ? (
      <section aria-label="Results from other instances" className="flex flex-col gap-1">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
          From the fediverse
        </h2>
        <ul className={VIDEO_LIST}>
          {remote.map((hit, i) =>
            hit.type === "video" ? (
              <SearchResultRow
                key={`remote-${hit.video.id}`}
                video={remoteVideoToCard(hit.video)}
                onDeleted={() => setRemote((current) => current.filter((_, idx) => idx !== i))}
              />
            ) : (
              <RemoteActorResult key={`remote-${hit.actor.actor_url}`} type={hit.type} actor={hit.actor} />
            ),
          )}
        </ul>
      </section>
    ) : null;

  if (list.items.length === 0 && remote.length === 0) {
    const filtered = activeSearchFilterCount(filters) > 0;
    const unresolvedRemote =
      remoteHintEnabled && searchQueryLooksRemote(query)
        ? " That looks like a URL or handle, but it did not resolve to remote content."
        : "";
    return (
      <>
        {panel}
        <EmptyState
          title="No results"
          message={
            filtered
              ? `Nothing matched “${query}” with these filters. Try removing a filter.`
              : `Nothing matched “${query}”.${unresolvedRemote}`
          }
        />
      </>
    );
  }

  return (
    <>
      {panel}
      <div className="flex flex-col gap-3">
        {personalizedActive ? (
          <p className="text-xs text-fg-muted">
            {t("search.personalizedHint")}{" "}
            <Link
              href="/settings/search"
              className="focus-ring rounded font-medium text-fg underline-offset-2 hover:underline"
            >
              {t("search.personalizedManage")}
            </Link>
          </p>
        ) : null}
        {corrected ? (
          <p role="status" className="text-sm wrap-anywhere text-fg">
            {t("search.corrected", { corrected, query })}
          </p>
        ) : null}
        <ResultCount total={list.total} lowerBound={list.totalIsLowerBound} noun="result" />
        {remoteGroup}
        {list.items.length > 0 ? (
          <ul className={VIDEO_LIST}>
            {list.items.map((video, index) => (
              <SearchResultRow
                key={video.id}
                video={video}
                onSelect={() =>
                  trackSearchEvent({
                    type: "search.result_clicked",
                    query,
                    video_id: video.id,
                    position: index,
                  })
                }
                onDeleted={() => list.drop((item) => item.id !== video.id)}
              />
            ))}
          </ul>
        ) : null}
        {list.items.length > 0 && !list.hasMore ? (
          <EndOfResults lowerBound={list.totalIsLowerBound} />
        ) : null}
        <ListTail
          hasMore={list.hasMore}
          autoLoad={autoLoad}
          busy={list.moreStatus === "loading"}
          error={list.moreStatus === "error" ? "Could not load more results." : null}
          onLoadMore={list.loadMore}
        />
      </div>
    </>
  );
}

/**
 * The channels and accounts tabs. One component, two configurations: both are
 * a paged fuzzy search over an identity, rendered as the same card grid, so the
 * only differences worth naming are the endpoint, the card, and the noun.
 * Writing them out twice is how the two tabs would drift apart.
 */
function EntityResults<T>({
  query,
  autoLoad,
  label,
  noun,
  emptyTitle,
  emptyMessage,
  errorMessage: error,
  load,
  itemKey,
  renderItem,
}: {
  query: string;
  autoLoad: boolean;
  /** Accessible name for the results list. */
  label: string;
  /** Singular noun for the count line ("channel"). */
  noun: string;
  emptyTitle: string;
  emptyMessage: string;
  errorMessage: string;
  load: (
    window: { limit: number; offset: number },
    signal: AbortSignal,
  ) => Promise<{ items: T[]; total: number }>;
  itemKey: (item: T) => string;
  renderItem: (item: T) => ReactNode;
}) {
  // Channel and account search are per-viewer too (SearchPublic /
  // SearchPublicAccounts take the viewer and drop what they have muted or
  // blocked), so they wait for the session exactly as the video tab does.
  const viewer = useSettledOptionalSession();
  const list = useAppendingList<T>({ queryKey: query, viewer, getId: itemKey, load });

  if (list.status === "loading") return <EntityResultsSkeleton />;
  if (list.status === "error") return <ErrorState message={error} onRetry={list.reload} />;
  if (list.items.length === 0) {
    return <EmptyState title={emptyTitle} message={emptyMessage} />;
  }
  return (
    <div className="flex flex-col gap-6">
      <ResultCount total={list.total} lowerBound={list.totalIsLowerBound} noun={noun} />
      <ul aria-label={label} className="grid gap-4 sm:grid-cols-2">
        {list.items.map((item) => (
          <li key={itemKey(item)}>{renderItem(item)}</li>
        ))}
      </ul>
      {list.hasMore ? null : <EndOfResults lowerBound={list.totalIsLowerBound} />}
      <ListTail
        hasMore={list.hasMore}
        autoLoad={autoLoad}
        busy={list.moreStatus === "loading"}
        error={list.moreStatus === "error" ? error : null}
        onLoadMore={list.loadMore}
      />
    </div>
  );
}

// SearchResults is the whole results surface: a Videos / Channels / Accounts
// switcher over three independent paged lists, each hitting its own endpoint
// with its own count. The active tab lives in the URL (`?type=`), like every
// other piece of search state, so a channel search is a shareable link.
//
// Pagination is `useAppendingList`, shared with the browse feed: it derives its
// status from the query signature, which is why this component no longer needs
// the page to remount it on a filter key — a filter change swaps to the
// skeleton on the same render, with no stale rows underneath.
//
// remoteSearch carries the /instance search{} gates (config-parity W13, passed
// by the server page): when the caller's auth state may search by URL/handle,
// the prompt/empty states say so, and any resolved remote hits from the first
// page render in a "From the fediverse" group above the local results.
export function SearchResults({
  query,
  filters = {},
  type = "videos",
  remoteSearch,
}: {
  query: string;
  filters?: SearchFilters;
  /** Which result kind to list; from `?type=`, defaulting to videos. */
  type?: SearchResultType;
  remoteSearch?: InstanceSearchBlock;
}) {
  const router = useRouter();
  const trimmed = query.trim();
  const user = useOptionalSession()?.user ?? null;
  // Infinite scroll is the operator's call (GET /instance defaults). Absent or
  // unrecognised means the Load more button, which is what every list shipped
  // with — so a missing snapshot (old backend, mocked e2e) changes nothing.
  const autoLoad = resolveBrowseScrollMode(useInstanceDefaults()) === "auto";
  // The personalization hint (search-service W4): shown only when the instance
  // runs advanced ranking AND allows personalized search AND the signed-in user
  // has kept their personalized-search preference on — i.e. results the viewer
  // sees really are tailored to them. A link to /settings/search lets them turn
  // it off. Absent gates (older backend) keep it dark.
  const personalizedActive =
    remoteSearch?.mode === "advanced" &&
    remoteSearch?.personalized_search_enabled !== false &&
    user?.personalized_search_enabled === true;

  // Whether THIS caller may search by URL/handle (drives help text only; the
  // backend enforces the gate either way). Evaluated per render — cheap, and
  // login state changes remount the page anyway.
  const remoteHintEnabled = Boolean(
    getAccessToken() !== null ? remoteSearch?.remote_uri_users : remoteSearch?.remote_uri_anonymous,
  );

  if (!trimmed) {
    // No term, nothing to switch between: the tab strip would offer three
    // empty lists.
    return (
      <EmptyState
        title="Search for videos"
        message={
          remoteHintEnabled
            ? "Enter a search term above — or paste a video/channel URL or a name@domain handle to look it up on another instance."
            : "Enter a search term above."
        }
      />
    );
  }

  return (
    <Tabs
      className="mx-auto max-w-7xl"
      label="Result type"
      activeTabId={type}
      onTabChange={(next) =>
        router.push(searchHref(trimmed, filters, next as SearchResultType))
      }
      tabs={[
        {
          id: "videos",
          label: "Videos",
          panel: (
            <VideoResults
              query={trimmed}
              filters={filters}
              type={type}
              remoteHintEnabled={remoteHintEnabled}
              personalizedActive={personalizedActive}
              autoLoad={autoLoad}
            />
          ),
        },
        {
          id: "channels",
          label: "Channels",
          panel: (
            <EntityResults<Channel>
              query={trimmed}
              autoLoad={autoLoad}
              label="Channel results"
              noun="channel"
              emptyTitle="No channels"
              emptyMessage={`No channel matched “${trimmed}”.`}
              errorMessage="Could not load channels."
              load={(window, signal) =>
                api
                  .searchChannels(trimmed, window, signal)
                  .then((res) => ({ items: res.channels, total: res.total }))
              }
              itemKey={(channel) => channel.id}
              renderItem={(channel) => <ChannelResultCard channel={channel} />}
            />
          ),
        },
        {
          id: "accounts",
          label: "Accounts",
          panel: (
            <EntityResults<AccountSearchResult>
              query={trimmed}
              autoLoad={autoLoad}
              label="Account results"
              noun="account"
              emptyTitle="No accounts"
              emptyMessage={`No public account matched “${trimmed}”.`}
              errorMessage="Could not load accounts."
              load={(window, signal) =>
                api
                  .searchAccounts(trimmed, window, signal)
                  .then((res) => ({ items: res.accounts, total: res.total }))
              }
              itemKey={(account) => account.id}
              renderItem={(account) => <AccountResultCard account={account} />}
            />
          ),
        },
      ]}
    />
  );
}
