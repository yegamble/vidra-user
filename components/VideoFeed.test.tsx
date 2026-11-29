// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import type { Video, VideoFeedResponse } from "@/lib/api";
import {
  hydrateContentPreferences,
  resetContentPreferences,
  settleContentPreferences,
} from "@/lib/content-preferences";
import { setInstanceDefaultsForTests } from "@/lib/instance-defaults";

const mocks = vi.hoisted(() => ({
  getFeed: vi.fn(),
  priorities: [] as boolean[],
}));

vi.mock("@/lib/api", () => ({
  api: { getFeed: mocks.getFeed },
  // The instance-defaults store primes this shared fetch; rejecting leaves the
  // defaults null, i.e. today's hardcoded behavior. Tests that need a defaults
  // block install it directly with setInstanceDefaultsForTests.
  getInstanceCached: vi.fn(() => Promise.reject(new Error("no backend in unit tests"))),
}));
vi.mock("@/components/VideoCard", () => ({
  VideoCard: ({ video, priority }: { video: Video; priority?: boolean }) => {
    mocks.priorities.push(priority === true);
    return <span>{video.title}</span>;
  },
}));
vi.mock("@/components/VideoGrid", () => ({
  VideoGrid: ({ children, ariaLabel }: { children: React.ReactNode; ariaLabel?: string }) => (
    <ul aria-label={ariaLabel}>{children}</ul>
  ),
}));
// The session the feed sees. The default keeps every pre-existing case on the
// settled path they were written for.
let sessionStatus: "restoring" | "anon" | "authed" = "anon";
let sessionUser: { id: string } | null = null;
vi.mock("@/components/auth/AuthProvider", () => ({
  useSession: () => ({ status: sessionStatus, user: sessionUser }),
}));

import { FeedContinuationSlot } from "./FeedContinuationSlot";
import { VideoFeed } from "./VideoFeed";

// jsdom has no IntersectionObserver; record the instances so a test can fire a
// sentinel intersection by hand (same approach as lib/use-auto-load.test.tsx).
type Instance = { callback: IntersectionObserverCallback; disconnect: Mock<() => void> };
let observers: Instance[] = [];

class MockIO {
  private self: Instance;
  constructor(callback: IntersectionObserverCallback) {
    this.self = { callback, disconnect: vi.fn() };
    observers.push(this.self);
  }
  observe() {}
  unobserve() {}
  disconnect() {
    this.self.disconnect();
  }
}

function scrollSentinelIntoView() {
  const io = observers.at(-1);
  if (!io) throw new Error("no IntersectionObserver was constructed");
  act(() => {
    io.callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
  });
}

function video(index: number): Video {
  return { id: `v${index}`, title: `Video ${index}` } as Video;
}

function page(videos: Video[], total: number): VideoFeedResponse {
  return { total, videos, sort: "recent", scope: "local", limit: 20, offset: 0 };
}

beforeEach(() => {
  mocks.getFeed.mockReset();
  mocks.priorities.length = 0;
  observers = [];
  vi.stubGlobal("IntersectionObserver", MockIO);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setInstanceDefaultsForTests(null);
  resetContentPreferences();
});

describe("VideoFeed server seed", () => {
  it("hydrates from the first page without a duplicate fetch and prioritizes one desktop row", () => {
    render(
      <VideoFeed
        sort="recent"
        filters={{ scope: "local" }}
        initialPage={page([video(1), video(2), video(3), video(4)], 4)}
        prioritizeFirstRow
      />,
    );

    expect(screen.getByText("Video 1")).toBeTruthy();
    expect(screen.getByText("Video 4")).toBeTruthy();
    expect(mocks.getFeed).not.toHaveBeenCalled();
    expect(mocks.priorities).toEqual([true, true, true, false]);
  });
});

describe("VideoFeed pagination", () => {
  it("believes the server's total instead of guessing from the page length", () => {
    // A full page that is nevertheless the whole feed: the old short-page guess
    // (length === PAGE_SIZE) would have left a Load more that returns nothing.
    const videos = Array.from({ length: 20 }, (_, i) => video(i));
    render(<VideoFeed sort="recent" initialPage={page(videos, 20)} />);

    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("keeps the button while the total says more rows exist, and appends them", async () => {
    const videos = Array.from({ length: 20 }, (_, i) => video(i));
    mocks.getFeed.mockResolvedValue({ ...page([video(20)], 21), offset: 20 });
    render(<VideoFeed sort="recent" initialPage={page(videos, 21)} />);

    fireEvent.click(screen.getByRole("button", { name: "Load more" }));

    expect(await screen.findByText("Video 20")).toBeTruthy();
    expect(mocks.getFeed).toHaveBeenCalledWith(
      expect.objectContaining({ offset: 20, limit: 20 }),
      expect.anything(),
    );
    // 21 of 21 held: the pager retires.
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Load more" })).toBeNull(),
    );
  });
});

describe("VideoFeed seams", () => {
  it("does not show a video twice when a new upload shifts the feed between pages", async () => {
    const videos = Array.from({ length: 20 }, (_, i) => video(i));
    // A video published after page one was read pushes every row down one, so
    // page two opens with page one's last card.
    mocks.getFeed.mockResolvedValue({ ...page([video(19), video(20)], 22), offset: 20 });
    render(<VideoFeed sort="recent" initialPage={page(videos, 22)} />);

    fireEvent.click(screen.getByRole("button", { name: "Load more" }));

    expect(await screen.findByText("Video 20")).toBeTruthy();
    expect(screen.getAllByText("Video 19")).toHaveLength(1);
  });
});

describe("VideoFeed auto-load (browse_scroll_mode)", () => {
  const videos = Array.from({ length: 20 }, (_, i) => video(i));

  it("does not observe anything with the default button mode", () => {
    render(<VideoFeed sort="recent" initialPage={page(videos, 21)} />);

    expect(observers).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Load more" })).toBeTruthy();
  });

  it("fetches the next page from the sentinel when the operator chose auto", async () => {
    setInstanceDefaultsForTests({ browse_scroll_mode: "auto" });
    mocks.getFeed.mockResolvedValue({ ...page([video(20)], 21), offset: 20 });
    render(<VideoFeed sort="recent" initialPage={page(videos, 21)} />);

    await waitFor(() => expect(observers.length).toBeGreaterThan(0));
    scrollSentinelIntoView();

    expect(await screen.findByText("Video 20")).toBeTruthy();
  });

  it("keeps no manual button in auto mode until a page fails, then brings it back", async () => {
    setInstanceDefaultsForTests({ browse_scroll_mode: "auto" });
    mocks.getFeed.mockRejectedValue(new Error("network"));
    render(<VideoFeed sort="recent" initialPage={page(videos, 21)} />);

    // Auto-load carries the list, so the button steps aside…
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    await waitFor(() => expect(observers.length).toBeGreaterThan(0));
    scrollSentinelIntoView();

    // …and comes straight back when the sentinel's page fails: it is the retry,
    // and a sentinel that retried itself would loop.
    expect(await screen.findByRole("button", { name: "Load more" })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("Could not load more videos.");
  });
});

// The public feed is filtered PER VIEWER by core: ListPublicVideosSorted drops
// the authors this caller has muted or blocked, the instances they have muted,
// and (per-viewer since 0100) sensitive videos under their own policy override.
// A request that leaves before the refresh cookie has been redeemed carries no
// Authorization header, so the server has no viewer to filter for and hands
// back the muted author's videos to the person who hid them.
//
// The home page's first page is SERVER-rendered, and a server render has no
// viewer, so that seed is the ANONYMOUS answer: it is kept for a visitor who
// settles anonymous (no browser request at all) and replaced by exactly one
// viewer-scoped request for one who settles signed in.
describe("VideoFeed session settling", () => {
  const videos = Array.from({ length: 20 }, (_, i) => video(i));

  beforeEach(() => {
    sessionStatus = "anon";
    sessionUser = null;
  });

  it("does not fetch while the session is still restoring", async () => {
    sessionStatus = "restoring";
    mocks.getFeed.mockResolvedValue(page(videos, 21));
    render(<VideoFeed sort="recent" />);
    await act(async () => {});
    expect(mocks.getFeed).not.toHaveBeenCalled();
  });

  it("fetches exactly once when the session settles anonymous", async () => {
    sessionStatus = "anon";
    mocks.getFeed.mockResolvedValue(page(videos, 21));
    render(<VideoFeed sort="recent" />);
    expect(await screen.findByText("Video 1")).toBeTruthy();
    expect(mocks.getFeed).toHaveBeenCalledTimes(1);
  });

  it("keeps the server-rendered seed for an anonymous visitor and asks for nothing", async () => {
    sessionStatus = "anon";
    mocks.getFeed.mockResolvedValue(page(videos, 21));
    render(<VideoFeed sort="recent" initialPage={page(videos, 21)} />);
    await act(async () => {});
    expect(screen.getByText("Video 1")).toBeTruthy();
    expect(mocks.getFeed).not.toHaveBeenCalled();
  });

  it("replaces the anonymous seed with one viewer-scoped request for a signed-in viewer", async () => {
    sessionStatus = "authed";
    sessionUser = { id: "u-1" };
    mocks.getFeed.mockResolvedValue(page([video(99)], 1));
    settleContentPreferences(); // a signed-in feed also waits for the viewer's preferences
    render(<VideoFeed sort="recent" initialPage={page(videos, 21)} />);
    expect(await screen.findByText("Video 99")).toBeTruthy();
    expect(mocks.getFeed).toHaveBeenCalledTimes(1);
  });
});

describe("VideoFeed preferred languages", () => {
  beforeEach(() => {
    sessionStatus = "authed";
    sessionUser = { id: "u1" };
  });
  afterEach(() => {
    sessionStatus = "anon";
    sessionUser = null;
  });

  it("waits for the viewer's preferences, then asks once with their languages", async () => {
    mocks.getFeed.mockResolvedValue(page([video(1)], 1));
    render(<VideoFeed sort="recent" />);
    // Signed in, preferences not known yet: no unfiltered request goes out.
    expect(mocks.getFeed).not.toHaveBeenCalled();
    act(() =>
      hydrateContentPreferences({ sensitive_flag_policies: {}, preferred_languages: ["fr", "en"] }),
    );
    await waitFor(() => expect(mocks.getFeed).toHaveBeenCalledTimes(1));
    expect(mocks.getFeed.mock.calls[0][0]).toMatchObject({ language: "fr,en" });
  });

  it("an explicit language filter wins over the preference", async () => {
    mocks.getFeed.mockResolvedValue(page([video(1)], 1));
    act(() =>
      hydrateContentPreferences({ sensitive_flag_policies: {}, preferred_languages: ["fr"] }),
    );
    render(<VideoFeed sort="recent" filters={{ language: "de" }} />);
    await waitFor(() => expect(mocks.getFeed).toHaveBeenCalledTimes(1));
    expect(mocks.getFeed.mock.calls[0][0]).toMatchObject({ language: "de" });
  });

  it("no preferred languages means no language param, and a failed fetch does not hang the feed", async () => {
    mocks.getFeed.mockResolvedValue(page([video(1)], 1));
    render(<VideoFeed sort="recent" />);
    act(() => settleContentPreferences());
    await waitFor(() => expect(mocks.getFeed).toHaveBeenCalledTimes(1));
    expect(mocks.getFeed.mock.calls[0][0].language).toBeUndefined();
  });
});

// On the home page the Live and "For you" rails follow the feed, and an
// auto-loading feed has no end to follow. So in auto mode the feed continues
// BELOW them: the first twelve cards stay put, the rest and the tail render in
// the page's continuation slot. The rails themselves are never moved, so a sort
// change (which remounts the feed) does not refetch or re-count them.
describe("VideoFeed continuation below the page's rails", () => {
  const videos = Array.from({ length: 20 }, (_, i) => video(i));

  function renderHome(first = videos, total = 41) {
    return render(
      <>
        <VideoFeed sort="recent" initialPage={page(first, total)} />
        <section aria-label="For you">rail</section>
        <FeedContinuationSlot />
      </>,
    );
  }
  const rail = () => screen.getByRole("region", { name: "For you" });
  const precedes = (a: Node, b: Node) =>
    Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

  it("continues after the twelfth card, below the rails, when the operator chose auto", async () => {
    setInstanceDefaultsForTests({ browse_scroll_mode: "auto" });
    mocks.getFeed.mockResolvedValue({ ...page([video(20)], 41), offset: 20 });
    renderHome();

    await waitFor(() => expect(precedes(rail(), screen.getByText("Video 12"))).toBe(true));
    expect(precedes(screen.getByText("Video 11"), rail())).toBe(true);
    // Its own named list, or it would read as part of the rail above it.
    const more = screen.getByRole("list", { name: "More videos" });
    expect(more.contains(screen.getByText("Video 19"))).toBe(true);

    // The tail goes with it: the next page is asked for from below the rails…
    expect(precedes(rail(), screen.getByTestId("load-more-sentinel"))).toBe(true);
    await waitFor(() => expect(observers.length).toBeGreaterThan(0));
    scrollSentinelIntoView();
    // …and lands there too.
    expect(more.contains(await screen.findByText("Video 20"))).toBe(true);
  });

  it("keeps the cards above the rails mounted when the layout switches after hydration", async () => {
    // The operator's mode arrives after the first paint, so every hard load
    // starts as one list and then splits.
    renderHome();
    const first = screen.getByText("Video 0");
    const twelfth = screen.getByText("Video 11");

    act(() => setInstanceDefaultsForTests({ browse_scroll_mode: "auto" }));
    await waitFor(() => expect(precedes(rail(), screen.getByText("Video 12"))).toBe(true));

    // The same nodes, not re-created ones: what the visitor is looking at does
    // not blink and its thumbnails are not fetched again.
    expect(screen.getByText("Video 0")).toBe(first);
    expect(screen.getByText("Video 11")).toBe(twelfth);
  });

  it("leaves button mode as it was: one list and its button above the rails", () => {
    renderHome();

    expect(precedes(screen.getByText("Video 19"), rail())).toBe(true);
    expect(precedes(screen.getByRole("button", { name: "Load more" }), rail())).toBe(true);
    expect(screen.queryByRole("list", { name: "More videos" })).toBeNull();
  });

  it("puts nothing below the rails when a short feed has no more pages", async () => {
    setInstanceDefaultsForTests({ browse_scroll_mode: "auto" });
    const { container } = renderHome(videos.slice(0, 5), 5);
    await act(async () => {});

    expect(container.querySelector("[data-feed-continuation]")?.childElementCount).toBe(0);
    expect(precedes(screen.getByText("Video 4"), rail())).toBe(true);
  });
});
