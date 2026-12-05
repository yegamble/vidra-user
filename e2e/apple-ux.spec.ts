import { expect, test, type Locator, type Page } from "@playwright/test";

const FEED = /\/api\/v1\/videos(\?|$)/;
const VIDEO_CONFIG = /\/api\/v1\/videos\/config(\?|$)/;
const LIVE = /\/api\/v1\/live(\?|$)/;
const REFRESH = /\/api\/v1\/auth\/refresh$/;
const INSTANCE = /\/api\/v1\/instance$/;

// The standalone auth routes, and what each one's <h1> reads.
//
// The brand on these screens is the INSTANCE's name, not the product's: the
// wordmark home link, "Sign in to <name>" and "Create your <name> account" all
// come from GET /instance `name`, the same source the tab title uses. The
// product mark survives as the small, non-link "Powered by Vidra" line.
//
// This suite runs with NO BACKEND — page.route mocks the browser's requests,
// but the instance snapshot these pages read is fetched server-side by the Next
// server, which has nothing to ask — so every one of them renders the FALLBACK,
// which is the product name. That is exactly the state a build-time prerender
// ships in, so pinning it here is worth more than pinning a stub name would be;
// the instance-name form itself is pinned by LoginForm.test.tsx.
const INSTANCE_FALLBACK_NAME = "Vidra";

const standaloneAuthRoutes = [
  { path: "/login", heading: INSTANCE_FALLBACK_NAME },
  { path: "/signup", heading: `Create your ${INSTANCE_FALLBACK_NAME} account` },
  { path: "/reset-password", heading: "Reset your password" },
  { path: "/reset-password/confirm", heading: "Choose a new password" },
  { path: "/verify-email/confirm", heading: "Verify your email" },
] as const;

const sampleVideo = {
  id: "v1",
  channel_id: "c1",
  title: "A considered first frame",
  description: "",
  privacy: "public",
  state: "published",
  created_at: new Date().toISOString(),
  views: 1200,
  has_thumbnail: false,
  duration_seconds: 83,
  channel_handle: "studio",
  channel_display_name: "Studio",
};

const sampleVideos = Array.from({ length: 12 }, (_, index) => ({
  ...sampleVideo,
  id: `v${index + 1}`,
  title: index === 0 ? sampleVideo.title : `A considered frame ${index + 1}`,
}));

async function mockHome(page: Page) {
  await page.route(REFRESH, (route) =>
    route.fulfill({
      status: 401,
      json: { error: { code: "unauthenticated", message: "signed out" } },
    }),
  );
  await page.route(FEED, (route) =>
    route.fulfill({
      json: { videos: sampleVideos, sort: "recent", limit: 20, offset: 0 },
    }),
  );
  await page.route(VIDEO_CONFIG, (route) =>
    route.fulfill({ json: { categories: [], languages: [], licenses: [] } }),
  );
  await page.route(LIVE, (route) => route.fulfill({ json: { live_streams: [] } }));
  // The /about destination needs the instance details to render (otherwise the
  // About surface shows its error state instead of the "About" heading).
  await page.route(INSTANCE, (route) =>
    route.fulfill({
      json: {
        name: "Vidra",
        description: "",
        software: { name: "vidra", version: "0.1.0" },
        registration_enabled: true,
        oauth_providers: [],
      },
    }),
  );
}

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, "the refreshed shell must not overflow horizontally").toBeLessThanOrEqual(1);
}

async function expectMinimumTargetSize(targets: Locator, expectedCount: number) {
  await expect(targets).toHaveCount(expectedCount);
  const sizes = await targets.evaluateAll((elements) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    }),
  );
  for (const size of sizes) {
    expect(size.width).toBeGreaterThanOrEqual(44);
    expect(size.height).toBeGreaterThanOrEqual(44);
  }
}

async function mockSignedOut(page: Page) {
  await page.route(REFRESH, (route) =>
    route.fulfill({
      status: 401,
      json: { error: { code: "unauthenticated", message: "signed out" } },
    }),
  );
  await page.route(INSTANCE, (route) =>
    route.fulfill({
      json: {
        name: "Vidra",
        description: "",
        software: { name: "vidra", version: "0.1.0" },
        registration_enabled: true,
        oauth_providers: [],
      },
    }),
  );
}

test.describe("Apple HIG polish at phone width", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("keeps hierarchy visible and primary touch targets at least 44px", async ({ page }) => {
    await mockHome(page);
    await page.goto("/");

    await expect(page.getByRole("heading", { name: "Recent videos", level: 1 })).toBeVisible();
    // Phone declutter: the supporting sentence is sm+ only, so the first video
    // starts higher; the heading carries the hierarchy on its own.
    await expect(
      page.getByText("Fresh releases from creators across your community."),
    ).toBeHidden();

    const headerTargets = page
      .getByRole("banner")
      .getByRole("link")
      .filter({ hasText: /Vidra|Sign in/ });
    await expectMinimumTargetSize(headerTargets, 2);

    const sortTargets = page.getByRole("group", { name: "Sort videos" }).getByRole("button");
    await expectMinimumTargetSize(sortTargets, 3);

    const scopeTargets = page.getByRole("group", { name: "Feed scope" }).getByRole("button");
    await expectMinimumTargetSize(scopeTargets, 2);

    const filterGroup = page.getByRole("group", { name: "Filter videos" });
    const filterTargets = filterGroup.locator("select");
    await expect(page.getByLabel("Filter by category")).toBeEnabled();
    await expect(page.getByLabel("Filter by language")).toBeEnabled();
    // The visible prefixes are sm+ only; the selects keep their names above.
    await expect(filterGroup.getByText("Category", { exact: true })).toBeHidden();
    await expect(filterGroup.getByText("Language", { exact: true })).toBeHidden();
    await expectMinimumTargetSize(filterTargets, 2);

    const primary = page.getByRole("navigation", { name: "Primary" });
    await expect(primary).toBeVisible();
    const tabTargets = primary.locator("a,button");
    await expectMinimumTargetSize(tabTargets, 5);

    await expectNoHorizontalScroll(page);
    await page.setViewportSize({ width: 320, height: 720 });
    await expectNoHorizontalScroll(page);
  });

  test("keeps the final feed card above the floating tab bar", async ({ page }) => {
    await mockHome(page);
    await page.goto("/");
    await expect(page.getByRole("heading", { name: sampleVideos.at(-1)!.title })).toBeVisible();

    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));

    const lastHeading = page.getByRole("heading", { name: sampleVideos.at(-1)!.title });
    const lastCard = page.getByRole("main").locator("li").filter({ has: lastHeading });
    const tabBar = page.getByRole("navigation", { name: "Primary" });
    await expect(lastCard).toHaveCount(1);

    const [cardBox, tabBox] = await Promise.all([lastCard.boundingBox(), tabBar.boundingBox()]);
    expect(cardBox).not.toBeNull();
    expect(tabBox).not.toBeNull();
    expect(cardBox!.y + cardBox!.height).toBeLessThanOrEqual(tabBox!.y + 1);
  });
});

test.describe("Apple HIG polish at desktop width", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("keeps the home feed's supporting sentence and filter prefixes", async ({ page }) => {
    await mockHome(page);
    await page.goto("/");
    await expect(
      page.getByText("Fresh releases from creators across your community."),
    ).toBeVisible();
    const filterGroup = page.getByRole("group", { name: "Filter videos" });
    await expect(filterGroup.getByText("Category", { exact: true })).toBeVisible();
    await expect(filterGroup.getByText("Language", { exact: true })).toBeVisible();
  });

  test("keeps primary destinations on one responsive page canvas", async ({ page }) => {
    await mockHome(page);

    const destinations = [
      { path: "/", heading: "Recent videos" },
      { path: "/trending", heading: "Trending videos" },
      { path: "/subscriptions", heading: "Subscriptions" },
      { path: "/library", heading: "Library" },
      { path: "/history", heading: "History" },
      { path: "/messages", heading: "Messages" },
      { path: "/studio", heading: "Studio" },
      { path: "/about/instance/home", heading: "About" },
    ] as const;

    let baseline: { left: number; right: number; paddingLeft: number; paddingRight: number } | null =
      null;

    for (const destination of destinations) {
      await page.goto(destination.path);
      await expect(
        page.getByRole("heading", { name: destination.heading, level: 1 }),
      ).toBeVisible();

      const shell = page.locator('main[data-page-shell=""]');
      await expect(shell).toHaveCount(1);
      const geometry = await shell.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return {
          left: rect.left,
          right: rect.right,
          paddingLeft: Number.parseFloat(style.paddingLeft),
          paddingRight: Number.parseFloat(style.paddingRight),
        };
      });

      baseline ??= geometry;
      expect(Math.abs(geometry.left - baseline.left), destination.path).toBeLessThanOrEqual(1);
      expect(Math.abs(geometry.right - baseline.right), destination.path).toBeLessThanOrEqual(1);
      expect(geometry.paddingLeft, destination.path).toBe(baseline.paddingLeft);
      expect(geometry.paddingRight, destination.path).toBe(baseline.paddingRight);
    }
  });

  test("uses a distinct elevated navigation layer without obscuring content", async ({ page }) => {
    await mockHome(page);
    await page.goto("/");

    await expect(page.getByRole("heading", { name: "Recent videos", level: 1 })).toBeVisible();
    // Two boxes of the one chrome material: the header is the full-bleed box
    // (edge to edge, no radius, a single bottom hairline instead of a ring +
    // shadow); the sidebar is the floating box (rounded, inset from the edge).
    const banner = page.getByRole("banner");
    const sidebar = page.getByRole("navigation", { name: "Primary" });
    await expect(banner).toHaveClass(/glass-chrome/);
    await expect(banner).toHaveClass(/glass-chrome-flush/);
    await expect(sidebar).toHaveClass(/glass-chrome/);

    const header = await banner.evaluate((element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      // Measure against the body, not documentElement.clientWidth: the page
      // reserves a scrollbar track (`scrollbar-gutter: stable`), so where
      // scrollbars are classic (Linux CI) clientWidth runs ~15px wider than the
      // box the layout actually gets, while overlay scrollbars (macOS) make the
      // two identical. The body is the same reference on both.
      const body = document.body.getBoundingClientRect();
      return {
        radius: Number.parseFloat(style.borderRadius),
        borderBottom: Number.parseFloat(style.borderBottomWidth),
        background: style.backgroundColor,
        left: rect.left,
        width: rect.width,
        bodyLeft: body.left,
        bodyWidth: body.width,
      };
    });
    expect(header.radius).toBe(0);
    expect(header.borderBottom).toBeGreaterThan(0);
    expect(header.background).not.toBe("rgba(0, 0, 0, 0)");
    // The material itself reaches both edges — the old inset toolbar carried it
    // on an inner div with a gutter, so this is what the flush box adds.
    expect(header.left).toBe(header.bodyLeft);
    expect(header.width).toBe(header.bodyWidth);

    const chrome = await sidebar.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        radius: Number.parseFloat(style.borderRadius),
        background: style.backgroundColor,
      };
    });
    expect(chrome.radius).toBeGreaterThanOrEqual(20);
    expect(chrome.background).not.toBe("rgba(0, 0, 0, 0)");

    await expect(page.getByRole("heading", { name: sampleVideo.title })).toBeVisible();
    await expectNoHorizontalScroll(page);
  });

  test("the glass lit edge sits below content, skips the flush box, and drops out under the a11y fallbacks", async ({
    page,
  }) => {
    await mockHome(page);
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Recent videos", level: 1 })).toBeVisible();

    const sidebar = page.getByRole("navigation", { name: "Primary" });
    const banner = page.getByRole("banner");

    // The floating box carries the 1px specular highlight; the flush header
    // deliberately does not (it is defined by dropping floating affordances,
    // and there is nothing above a viewport-pinned bar to be lit by).
    const edge = await sidebar.evaluate((el) => {
      const b = getComputedStyle(el, "::before");
      return { display: b.display, z: b.zIndex, shadow: b.boxShadow, w: b.width };
    });
    expect(edge.display).not.toBe("none");
    // Negative z is what keeps the sheen out of every glyph's foreground.
    expect(edge.z).toBe("-1");
    expect(edge.shadow).not.toBe("none");
    // Sized to the panel, which only holds while the panel itself never scrolls.
    expect(parseFloat(edge.w)).toBeGreaterThan(0);
    await expect
      .poll(async () => sidebar.evaluate((el) => el.scrollHeight - el.clientHeight))
      .toBeLessThanOrEqual(1);

    expect(
      await banner.evaluate((el) => getComputedStyle(el, "::before").boxShadow),
      "the flush header must not take the floating box's lit edge",
    ).toBe("none");

    // All three fallbacks drop the decorative layer entirely.
    const litEdgeDisplay = () =>
      sidebar.evaluate((el) => getComputedStyle(el, "::before").display);
    for (const media of [{ forcedColors: "active" as const }, { contrast: "more" as const }]) {
      await page.emulateMedia(media);
      expect(await litEdgeDisplay(), `the lit edge must not survive ${JSON.stringify(media)}`).toBe(
        "none",
      );
    }
    await page.emulateMedia({ forcedColors: null, contrast: null });

    // Playwright's emulateMedia has no reducedTransparency knob, so drive that
    // one through CDP — it is the fallback most likely to be quietly dropped.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-transparency", value: "reduce" }],
    });
    expect(await litEdgeDisplay(), "the lit edge must not survive Reduce Transparency").toBe("none");
    await cdp.send("Emulation.setEmulatedMedia", { features: [] });
    await cdp.detach();
  });

  test("keeps sticky chrome separated and the collapsed rail free of overflow", async ({
    page,
  }) => {
    await mockHome(page);
    await page.goto("/");
    await expect(page.getByRole("heading", { name: sampleVideos.at(-1)!.title })).toBeVisible();

    const banner = page.getByRole("banner");
    const sidebar = page.getByRole("navigation", { name: "Primary" });
    const [initialBannerBox, initialSidebarBox] = await Promise.all([
      banner.boundingBox(),
      sidebar.boundingBox(),
    ]);
    expect(initialBannerBox).not.toBeNull();
    expect(initialSidebarBox).not.toBeNull();
    const initialGap =
      initialSidebarBox!.y - (initialBannerBox!.y + initialBannerBox!.height);

    await page.evaluate(() => window.scrollTo(0, 600));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);

    const [bannerBox, sidebarBox] = await Promise.all([banner.boundingBox(), sidebar.boundingBox()]);
    expect(bannerBox).not.toBeNull();
    expect(sidebarBox).not.toBeNull();
    expect(bannerBox!.y).toBeGreaterThanOrEqual(0);
    expect(bannerBox!.y).toBeLessThanOrEqual(1);
    const scrolledGap = sidebarBox!.y - (bannerBox!.y + bannerBox!.height);
    expect(scrolledGap).toBeGreaterThanOrEqual(8);
    expect(
      Math.abs(scrolledGap - initialGap),
      "header/sidebar gap must not change on scroll",
    ).toBeLessThanOrEqual(1);

    const menu = page.getByRole("button", { name: "Menu" });
    await menu.click();
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    await expect(sidebar).toHaveCSS("width", "64px");
    const overflow = await sidebar.evaluate(
      (element) => element.scrollWidth - element.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
  });
});

for (const viewport of [
  { name: "phone", width: 390, height: 844 },
  { name: "desktop", width: 1440, height: 900 },
] as const) {
  test(`presents auth as focused standalone flows at ${viewport.name} width`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await mockSignedOut(page);

    for (const route of standaloneAuthRoutes) {
      await page.goto(route.path);

      await expect(page.getByRole("heading", { name: route.heading })).toBeVisible();
      await expect(page.getByRole("banner")).toHaveCount(0);
      await expect(page.getByRole("navigation", { name: "Primary" })).toHaveCount(0);
      // The wordmark is the instance's name (the fallback here — see above) and
      // stays the ONLY link in `main`: the "Powered by" attribution beneath the
      // task is deliberately plain text, so a focused auth flow keeps exactly
      // one exit.
      const homeLink = page
        .getByRole("main")
        .getByRole("link", { name: INSTANCE_FALLBACK_NAME, exact: true });
      await expect(homeLink).toHaveAttribute("href", "/");
      await expectMinimumTargetSize(homeLink, 1);
      await expect(
        page.getByRole("main").getByText(`Powered by ${INSTANCE_FALLBACK_NAME}`),
      ).toBeVisible();
      await expectNoHorizontalScroll(page);
    }
  });
}
