import { expect, test, type Page } from "@playwright/test";

// Desktop left-navigation sidebar (design-system.md: sidebar on desktop/tablet).
// The feed + session calls are route-mocked (no backend in `npm run ci`).
const FEED_URL = /\/api\/v1\/videos(\?|$)/;
const LOGIN = /\/api\/v1\/auth\/login$/;
const UNREAD = /\/api\/v1\/me\/notifications\/unread-count$/;

// Desktop template (backport W0.2): exactly these primary destinations, in this
// order, then a FOLLOWING group. Playlists is intentionally NOT here — it is
// reached from the Library page.
const PRIMARY = [
  "Home",
  "Trending",
  "Subscriptions",
  "Library",
  "History",
  "Messages",
  "Studio",
];
const SUBSCRIPTIONS = /\/api\/v1\/me\/subscriptions(\?|$)/;

test.beforeEach(async ({ page }) => {
  await page.route(FEED_URL, (route) =>
    route.fulfill({ json: { videos: [], sort: "recent", limit: 20, offset: 0 } }),
  );
});

async function signIn(page: Page, role: "moderator" | "admin") {
  await page.route(LOGIN, (route) =>
    route.fulfill({
      json: {
        token: "acc",
        refresh_token: "ref",
        token_type: "Bearer",
        expires_in: 900,
        user: {
          id: "u1",
          username: "boss",
          email: "boss@example.test",
          role,
          email_verified: true,
          display_name: "Boss",
          bio: "",
          created_at: new Date().toISOString(),
        },
      },
    }),
  );
  await page.route(UNREAD, (route) => route.fulfill({ json: { unread_count: 0 } }));
  await page.goto("/login");
  await page.getByLabel("Email").fill("boss@example.test");
  await page.getByLabel("Password").fill("supersecret");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Open account menu" })).toBeVisible();
}

test("the sidebar carries every primary destination and marks the active route", async ({
  page,
}) => {
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Primary" });
  await expect(nav).toBeVisible();
  for (const label of PRIMARY) {
    await expect(nav.getByRole("link", { name: label })).toBeVisible();
  }
  // Role-gated entries are absent for anonymous viewers.
  await expect(nav.getByRole("link", { name: "Moderation" })).toHaveCount(0);
  await expect(nav.getByRole("link", { name: "Admin" })).toHaveCount(0);
  // The header carries ONE nav control at desktop: a Menu button that toggles
  // this rail (it also reopens it as a drawer in theater mode — see
  // e2e/player-theater.spec.ts). It replaces the old "no Menu button at
  // desktop" assertion deliberately: the rule is no hamburger for PRIMARY
  // NAVIGATION, and the rail is still that. Phones remain hamburger-free
  // (e2e/mobile-nav.spec.ts).
  await expect(page.getByRole("button", { name: "Menu" })).toHaveAttribute(
    "aria-controls",
    "app-sidebar",
  );
  // Playlists is no longer a primary destination (reached from Library instead).
  await expect(nav.getByRole("link", { name: "Playlists" })).toHaveCount(0);
  // Active-route marking follows navigation.
  await expect(nav.getByRole("link", { name: "Home" })).toHaveAttribute("aria-current", "page");
  await nav.getByRole("link", { name: "Subscriptions" }).click();
  await expect(page).toHaveURL(/\/subscriptions$/);
  await expect(nav.getByRole("link", { name: "Subscriptions" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(nav.getByRole("link", { name: "Home" })).not.toHaveAttribute(
    "aria-current",
    "page",
  );
});

test("the Library page links to Playlists (the sidebar no longer does)", async ({ page }) => {
  await page.goto("/library");
  const playlists = page.getByRole("main").getByRole("link", { name: "Playlists" });
  await expect(playlists).toBeVisible();
  await playlists.click();
  await expect(page).toHaveURL(/\/playlists$/);
});

test("the FOLLOWING group lists the channels the signed-in user follows", async ({ page }) => {
  await page.route(SUBSCRIPTIONS, (route) =>
    route.fulfill({
      json: {
        channels: [
          {
            id: "ch1",
            owner_id: "o1",
            handle: "grade_house",
            display_name: "Grade House",
            description: "",
            follower_count: 1200,
            created_at: new Date().toISOString(),
            has_avatar: false,
            has_banner: false,
            followed_at: new Date().toISOString(),
          },
          {
            id: "ch2",
            owner_id: "o2",
            handle: "north_loop",
            display_name: "North Loop",
            description: "",
            follower_count: 42,
            created_at: new Date().toISOString(),
            has_avatar: false,
            has_banner: false,
            followed_at: new Date().toISOString(),
          },
        ],
        limit: 15,
        offset: 0,
      },
    }),
  );
  await signIn(page, "moderator");
  const nav = page.getByRole("navigation", { name: "Primary" });
  // The FOLLOWING channels appear as links to their channel pages.
  const grade = nav.getByRole("link", { name: "Grade House" });
  await expect(grade).toBeVisible();
  await expect(nav.getByRole("link", { name: "North Loop" })).toBeVisible();
  await expect(grade).toHaveAttribute("href", "/channels/grade_house");
});

test("the sidebar collapses to an icon rail, stays usable, and persists", async ({ page }) => {
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Primary" });

  // The sole rail control is keyboard-operable from the header.
  const menu = page.getByRole("button", { name: "Menu" });
  await expect(menu).toHaveAttribute("aria-expanded", "true");
  await expect(nav.getByRole("button", { name: /(?:Collapse|Expand) sidebar/ })).toHaveCount(0);
  await menu.focus();
  await page.keyboard.press("Enter");

  await expect(menu).toBeVisible();
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await expect(nav).toHaveCSS("width", "64px");
  // Collapsed links keep their accessible names (sr-only labels) and still work.
  const home = nav.getByRole("link", { name: "Home" });
  await expect(home).toBeVisible();
  await home.focus();
  await expect(home).toBeFocused();

  // The preference survives a reload.
  await page.reload();
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await expect(nav).toHaveCSS("width", "64px");
  await menu.click();
  await expect(menu).toHaveAttribute("aria-expanded", "true");
  await expect(nav).toHaveCSS("width", "224px");
});

test("the header Menu button is the sole rail toggle and reflects its width", async ({
  page,
}) => {
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Primary" });
  const menu = page.getByRole("button", { name: "Menu" });
  await expect(nav).toHaveCSS("width", "224px");
  await expect(menu).toHaveAttribute("aria-expanded", "true");

  // Menu collapses the rail to the icon rail…
  await menu.click();
  await expect(nav).toHaveCSS("width", "64px");
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  // The collapsed rail has no second control competing with Menu.
  await expect(nav.getByRole("button", { name: /(?:Collapse|Expand) sidebar/ })).toHaveCount(0);

  // The same header button expands the rail again.
  await menu.click();
  await expect(nav).toHaveCSS("width", "224px");
  await expect(menu).toHaveAttribute("aria-expanded", "true");

  // And the preference the Menu button wrote survives a reload like any other.
  await menu.click();
  await expect(nav).toHaveCSS("width", "64px");
  await page.reload();
  await expect(page.getByRole("navigation", { name: "Primary" })).toHaveCSS("width", "64px");
  await expect(page.getByRole("button", { name: "Menu" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
});

test("moderators see the Moderation entry but not Admin", async ({ page }) => {
  await signIn(page, "moderator");
  const nav = page.getByRole("navigation", { name: "Primary" });
  await expect(nav.getByRole("link", { name: "Moderation" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Admin" })).toHaveCount(0);
});

test("admins reach the standalone admin console, which steps in for the app sidebar on /admin/*", async ({
  page,
}) => {
  await signIn(page, "admin");
  const nav = page.getByRole("navigation", { name: "Primary" });
  await expect(nav.getByRole("link", { name: "Moderation" })).toBeVisible();
  const admin = nav.getByRole("link", { name: "Admin" });
  await expect(admin).toBeVisible();
  // The console's Queues badge reads the open-reports count on mount — keep it
  // hermetic (empty) so nothing depends on a real backend.
  await page.route(/\/api\/v1\/admin\/reports(\?|$)/, (route) =>
    route.fulfill({ json: { reports: [], limit: 100, offset: 0 } }),
  );
  await admin.click();
  // The Admin entry lands on the console home — the /admin Overview — not a
  // subpage (it used to deep-link /admin/users, skipping the dashboard).
  await expect(page).toHaveURL(/\/admin$/);
  // DR12: on /admin the global app sidebar steps aside for the dedicated desktop
  // admin console rail, which lights its Overview destination as the current page.
  const consoleRail = page.getByRole("navigation", { name: "Admin console" });
  await expect(consoleRail).toBeVisible();
  await expect(consoleRail.getByRole("link", { name: "Overview" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  // The primary app sidebar is no longer the admin's left rail here.
  await expect(page.getByRole("navigation", { name: "Primary" })).toHaveCount(0);
});

// The site-information links are on screen once: in the expanded rail from `sm`
// up, in the row under the page everywhere else. The mocked suite has no
// server-side site pages, so no spec can see the links themselves; this plants
// the two hooks the stylesheet keys on and reads the row's computed display,
// which is the rule itself evaluated by a real browser.
test("the row under the page hides only while the rail carries the site links", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("navigation", { name: "Primary" }).first()).toBeVisible();
  const rowDisplay = () =>
    page.evaluate(() => getComputedStyle(document.querySelector("[data-site-page-row]")!).display);

  await page.evaluate(() => {
    const row = document.createElement("nav");
    row.setAttribute("data-site-page-row", "");
    document.getElementById("main-content")!.append(row);
  });
  // No copy in the rail (collapsed, theater mode, no sidebar): the row stays.
  expect(await rowDisplay()).not.toBe("none");

  await page.evaluate(() => {
    const copy = document.createElement("ul");
    copy.setAttribute("data-rail-site-links", "");
    document.getElementById("app-sidebar")!.append(copy);
  });
  // The rail lists them, at a width where the rail is on screen: one copy.
  expect(await rowDisplay()).toBe("none");

  // A phone: the rail is in the document but not displayed, so the row is the
  // only copy and must stay.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator("#app-sidebar")).toBeHidden();
  expect(await rowDisplay()).not.toBe("none");
});
