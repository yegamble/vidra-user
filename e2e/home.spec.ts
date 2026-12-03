import { expect, test } from "@playwright/test";

// The feed loads client-side, so we route-mock the backend call (a real backend
// is not running in `npm run ci`). Match the feed endpoint but not its subpaths
// (/videos/search, /videos/{id}).
//
// The sort heading ("Popular videos" etc.) is an sr-only h1 — the template
// leads with the pill chips and shows no visible title — so it is asserted with
// toBeAttached() (present in the a11y tree), while the chip's aria-pressed
// carries the visible active-sort state.
const FEED_URL = /\/api\/v1\/videos(\?|$)/;

function video(id: string, title: string, views: number) {
  return {
    id,
    channel_id: "c1",
    title,
    description: "",
    privacy: "public",
    state: "published",
    created_at: new Date().toISOString(),
    views,
    has_thumbnail: false,
    channel_handle: "ada",
    channel_display_name: "Ada Makes",
  };
}

test("header brand is always present", async ({ page }) => {
  await page.route(FEED_URL, (route) =>
    route.fulfill({ json: { videos: [], sort: "recent", limit: 20, offset: 0 } }),
  );
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Vidra" })).toBeVisible();
});

test("renders feed cards from the API", async ({ page }) => {
  await page.route(FEED_URL, (route) =>
    route.fulfill({
      json: {
        videos: [video("v1", "First Test Video", 1500), video("v2", "Second Test Video", 0)],
        sort: "recent",
        limit: 20,
        offset: 0,
      },
    }),
  );
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "First Test Video" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Second Test Video" })).toBeVisible();
  await expect(page.getByText("1.5K views")).toBeVisible();
  // Each card links to its channel by handle and shows the channel name.
  const channelLinks = page.getByRole("link", { name: "Ada Makes" });
  await expect(channelLinks.first()).toHaveAttribute("href", "/channels/ada");
  await expect(channelLinks).toHaveCount(2);
});

test("feed cards show a duration badge when the card carries a duration", async ({ page }) => {
  await page.route(FEED_URL, (route) =>
    route.fulfill({
      json: {
        videos: [{ ...video("v1", "Timed Video", 10), duration_seconds: 83 }],
        sort: "recent",
        limit: 20,
        offset: 0,
      },
    }),
  );
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Timed Video" })).toBeVisible();
  await expect(page.getByText("1:23")).toBeVisible();
});

test("feed cards show the IPFS badge only for pinned videos", async ({ page }) => {
  // ipfs_pinned is the real card/feed field (vidra-core P19); the badge reflects
  // true pin state only — absent/false ⇒ no badge (never stubbed).
  await page.route(FEED_URL, (route) =>
    route.fulfill({
      json: {
        videos: [
          { ...video("v1", "Pinned To IPFS", 10), ipfs_pinned: true },
          { ...video("v2", "Not Pinned", 10), ipfs_pinned: false },
          video("v3", "Field Absent", 10),
        ],
        sort: "recent",
        limit: 20,
        offset: 0,
      },
    }),
  );
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Not Pinned" })).toBeVisible();
  // Exactly one badge, on the pinned card only.
  const badges = page.getByTitle("Mirrored to IPFS");
  await expect(badges).toHaveCount(1);
  await expect(badges.first()).toBeVisible();
});

test("renders no featured banner in the default mocked view (grid stays uniform)", async ({
  page,
}) => {
  // The admin featured banner is resolved SERVER-side (config + video fetched
  // before the HTML streams). The mocked suite runs the server reads against a
  // dead backend by design, so `resolveFeatured` fails safe to null — the home
  // page shows no masthead, just the uniform grid.
  await page.route(FEED_URL, (route) =>
    route.fulfill({
      json: {
        videos: [video("v1", "First Test Video", 1500), video("v2", "Second Test Video", 0)],
        sort: "recent",
        limit: 20,
        offset: 0,
      },
    }),
  );
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "First Test Video" })).toBeVisible();
  await expect(page.getByTestId("featured-banner")).toHaveCount(0);
});

test("shows the empty state when there are no videos", async ({ page }) => {
  await page.route(FEED_URL, (route) =>
    route.fulfill({ json: { videos: [], sort: "recent", limit: 20, offset: 0 } }),
  );
  await page.goto("/");
  await expect(page.getByText("No videos yet")).toBeVisible();
});

test("the sort control refetches with the selected sort and updates the URL", async ({ page }) => {
  const sorts: string[] = [];
  await page.route(FEED_URL, (route) => {
    const url = new URL(route.request().url());
    const sort = url.searchParams.get("sort") ?? "";
    sorts.push(sort);
    const titles: Record<string, string> = {
      recent: "Fresh Upload",
      popular: "Popular Pick",
      trending: "Trending Now",
    };
    route.fulfill({
      json: { videos: [video(`${sort}-v1`, titles[sort] ?? sort, 5)], sort, limit: 20, offset: 0 },
    });
  });

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Fresh Upload" })).toBeVisible();
  // exact: the card's "Actions for Popular Pick" menu button also contains "Popular".
  const popular = page.getByRole("button", { name: "Popular", exact: true });
  await expect(popular).toHaveAttribute("aria-pressed", "false");

  await popular.click();
  await expect(page).toHaveURL(/\/\?sort=popular$/);
  await expect(page.getByRole("heading", { name: "Popular videos" })).toBeAttached();
  await expect(page.getByRole("heading", { name: "Popular Pick" })).toBeVisible();
  await expect(popular).toHaveAttribute("aria-pressed", "true");
  expect(sorts).toEqual(["recent", "popular"]);

  // Back-button friendly: going back restores the recent feed.
  await page.goBack();
  await expect(page).not.toHaveURL(/sort=/);
  await expect(page.getByRole("heading", { name: "Fresh Upload" })).toBeVisible();
  await expect(popular).toHaveAttribute("aria-pressed", "false");
  expect(sorts[sorts.length - 1]).toBe("recent");
});

test("a sort mode URL is shareable (deep link)", async ({ page }) => {
  await page.route(FEED_URL, (route) => {
    const sort = new URL(route.request().url()).searchParams.get("sort") ?? "";
    route.fulfill({
      json: { videos: [video("t1", "Trending Now", 9)], sort, limit: 20, offset: 0 },
    });
  });
  await page.goto("/?sort=trending");
  await expect(page.getByRole("heading", { name: "Trending videos" })).toBeAttached();
  // exact: the card's "Actions for Trending Now" menu button also contains "Trending".
  await expect(page.getByRole("button", { name: "Trending", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByRole("heading", { name: "Trending Now" })).toBeVisible();
});

test("load more appends the next feed page and hides at the end", async ({ page }) => {
  await page.route(FEED_URL, (route) => {
    const offset = Number(new URL(route.request().url()).searchParams.get("offset") ?? "0");
    const videos =
      offset === 0
        ? Array.from({ length: 20 }, (_, i) => video(`v${i}`, `Feed Video ${i + 1}`, 1))
        : [video("v20", "Feed Video 21", 1)];
    route.fulfill({ json: { videos, sort: "recent", limit: 20, offset } });
  });

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Feed Video 20" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Feed Video 21" })).not.toBeVisible();

  await page.getByRole("button", { name: "Load more" }).click();
  await expect(page.getByRole("heading", { name: "Feed Video 21" })).toBeVisible();
  // The first page is still there (appended, not replaced).
  await expect(page.getByRole("heading", { name: "Feed Video 1", exact: true })).toBeVisible();
  // The second page came back short (1 < 20): the pager hides.
  await expect(page.getByRole("button", { name: "Load more" })).toBeHidden();
});

test("shows the error state when the feed fails", async ({ page }) => {
  await page.route(FEED_URL, (route) =>
    route.fulfill({
      status: 500,
      json: { error: { code: "internal", message: "boom" } },
    }),
  );
  await page.goto("/");
  await expect(page.getByText("Something went wrong")).toBeVisible();
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
});

// WAVE D regression: a video-card kebab inside a horizontal rail used to be
// clipped by the rail's `overflow-x-auto` (whose computed `overflow-y: auto`
// clips vertically), and opening it scrolled the rail a few pixels ("tiles
// raise up"). Fix: Dropdown portals the open menu to <body> and positions it
// `fixed`, so no ancestor overflow can clip it and no focus scroll leaks.
test("a rail card's kebab menu is portaled, fully in view, and does not scroll the rail", async ({
  page,
}) => {
  // A minimal primary grid, plus a materialized "Trending now" rail (the
  // anonymous recommendations fallback). The rail is the clipping context.
  await page.route(FEED_URL, (route) =>
    route.fulfill({
      json: { videos: [video("g1", "Grid Video", 3)], sort: "recent", limit: 20, offset: 0 },
    }),
  );
  await page.route(/\/api\/v1\/recommendations\/home(\?|$)/, (route) =>
    route.fulfill({
      json: {
        items: Array.from({ length: 8 }, (_, i) =>
          video(`r${i}`, `Rail Video ${i + 1}`, 10 * (i + 1)),
        ),
        personalized: false,
        source: "fallback",
      },
    }),
  );

  await page.goto("/");
  const rail = page.locator('section[aria-label="Trending now"] ul');
  await expect(rail).toBeVisible();

  // Open the first rail card's kebab (reveal it by hovering the card first).
  const card = page.locator('section[aria-label="Trending now"] li').first();
  await card.hover();
  const kebab = page.getByRole("button", { name: "Actions for Rail Video 1" });
  const scrollTopBefore = await rail.evaluate((el) => el.scrollTop);
  await kebab.click();

  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  // Portaled out of the rail's clipping context, straight onto <body>.
  expect(await menu.evaluate((el) => el.parentElement === document.body)).toBe(true);

  // The LAST item ("Report") is fully within the viewport — not clipped away.
  const report = page.getByRole("menuitem", { name: "Report" });
  await expect(report).toBeVisible();
  const box = await report.boundingBox();
  expect(box).not.toBeNull();
  const vp = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(vp.w);
  expect(box!.y + box!.height).toBeLessThanOrEqual(vp.h);

  // Opening the menu did not scroll the rail ("tiles raise up" regression).
  expect(await rail.evaluate((el) => el.scrollTop)).toBe(scrollTopBefore);
});

test("the feed pager retires on the server's total instead of a short-page guess", async ({
  page,
}) => {
  await page.route(FEED_URL, (route) =>
    route.fulfill({
      json: {
        // A full page that is nevertheless the whole feed. The old guess
        // (length === 20) would have left a Load more that fetched nothing.
        videos: Array.from({ length: 20 }, (_, i) => video(`v${i}`, `Feed Video ${i + 1}`, 1)),
        total: 20,
        sort: "recent",
        limit: 20,
        offset: 0,
      },
    }),
  );

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Feed Video 20" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Load more" })).toBeHidden();
});

test("the feed auto-loads when the operator chose infinite scroll", async ({ page }) => {
  await page.route(/\/api\/v1\/instance$/, (route) =>
    route.fulfill({
      json: {
        name: "Vidra",
        defaults: {
          feed_sort: "recent",
          feed_scope: "local",
          browse_scroll_mode: "auto",
          landing_page: "home-recent",
          theme: "system",
          player_autoplay: false,
          miniature_prefer_author_display_name: false,
          publish: { privacy: "public", licence: 1, comment_policy: "enabled", download_enabled: true },
        },
      },
    }),
  );
  await page.route(FEED_URL, (route) => {
    const offset = Number(new URL(route.request().url()).searchParams.get("offset") ?? "0");
    route.fulfill({
      json: {
        videos:
          offset === 0
            ? Array.from({ length: 20 }, (_, i) => video(`v${i}`, `Feed Video ${i + 1}`, 1))
            : [video("v20", "Feed Video 21", 1)],
        total: 21,
        sort: "recent",
        limit: 20,
        offset,
      },
    });
  });

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Feed Video 20" })).toBeVisible();
  // Auto-load carries the list, so the button steps aside — but the home feed
  // gets the same treatment as search, rather than being left clicking.
  await expect(page.getByRole("button", { name: "Load more" })).toBeHidden();

  await page.getByTestId("load-more-sentinel").scrollIntoViewIfNeeded();
  await expect(page.getByRole("heading", { name: "Feed Video 21" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Feed Video 1", exact: true })).toBeVisible();
});

// An auto-loading feed has no end, so the rails that follow it ("For you" /
// "Trending now", Live now) were out of reach for as long as there were videos
// to load. The feed now keeps its first twelve cards above them and continues
// below, and the rail does not move when a page lands.
test("with infinite scroll the rail follows twelve cards and the feed continues below it", async ({
  page,
}) => {
  await page.route(/\/api\/v1\/instance$/, (route) =>
    route.fulfill({
      json: {
        name: "Vidra",
        defaults: {
          feed_sort: "recent",
          feed_scope: "local",
          browse_scroll_mode: "auto",
          landing_page: "home-recent",
          theme: "system",
          player_autoplay: false,
          miniature_prefer_author_display_name: false,
          publish: { privacy: "public", licence: 1, comment_policy: "enabled", download_enabled: true },
        },
      },
    }),
  );
  await page.route(FEED_URL, (route) => {
    const offset = Number(new URL(route.request().url()).searchParams.get("offset") ?? "0");
    route.fulfill({
      json: {
        videos:
          offset === 0
            ? Array.from({ length: 20 }, (_, i) => video(`v${i}`, `Feed Video ${i + 1}`, 1))
            : [video("v20", "Feed Video 21", 1)],
        total: 21,
        sort: "recent",
        limit: 20,
        offset,
      },
    });
  });
  await page.route(/\/api\/v1\/recommendations\/home(\?|$)/, (route) =>
    route.fulfill({
      json: {
        items: Array.from({ length: 8 }, (_, i) => video(`r${i}`, `Rail Video ${i + 1}`, 10)),
        personalized: false,
        source: "fallback",
      },
    }),
  );

  await page.goto("/");
  const rail = page.locator('section[aria-label="Trending now"]');
  await expect(rail).toBeVisible();
  // Distance from the top of the document, so scrolling does not change it.
  const top = (name: string) =>
    page
      .getByRole("heading", { name, exact: true })
      .evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
  const railTop = () => rail.evaluate((el) => el.getBoundingClientRect().top + window.scrollY);

  await expect.poll(async () => (await top("Feed Video 13")) > (await railTop())).toBe(true);
  expect(await top("Feed Video 12")).toBeLessThan(await railTop());
  await expect(page.getByRole("list", { name: "More videos" })).toBeVisible();

  const before = await railTop();
  await page.getByTestId("load-more-sentinel").scrollIntoViewIfNeeded();
  await expect(page.getByRole("heading", { name: "Feed Video 21" })).toBeVisible();
  expect(await top("Feed Video 21")).toBeGreaterThan(before);
  expect(Math.abs((await railTop()) - before)).toBeLessThan(1);
});
