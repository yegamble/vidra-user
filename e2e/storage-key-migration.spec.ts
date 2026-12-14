import { expect, test } from "@playwright/test";

// Browser-storage names (lib/storage-keys.ts), proved against the REAL bundle.
//
// The unit suite drives the migration function in jsdom. What it cannot show is
// the thing a visitor depends on: that a browser holding the keys an earlier
// release wrote loads a page of THIS build and keeps its choices — that some
// module on an ordinary page actually asks for a key (which is what runs the
// migration), and that the one consumer applied before any module runs, the
// theme, is re-applied on that same load. Nor can it show what the rename is
// for: that the page source no longer spells those names.
//
// The legacy names are spelled out here, and in lib/storage-keys.test.ts, on
// purpose: they are what browsers already hold. Delete this file with the
// migration.

// Seeded on a same-origin document that loads none of the app's scripts, so the
// values are in place BEFORE the first app page runs — the state of a browser
// that last visited on the previous release. (An init script would re-seed on
// the reload below and prove nothing about the second load.)
const SEED_DOCUMENT = "/robots.txt";

test.use({ colorScheme: "light" });

test("a browser holding the previous release's keys keeps its choices", async ({ page }) => {
  await page.goto(SEED_DOCUMENT);
  await page.evaluate(() => {
    localStorage.setItem("vidra.theme", "dark");
    localStorage.setItem("vidra.player.volume", "0.3");
    localStorage.setItem("vidra.sidebar-collapsed", "1");
    localStorage.setItem("vidra:home-shelves-count", "2");
    localStorage.setItem("vidra.position.v1", "60");
    sessionStorage.setItem("vidra.autoplay-next", "0");
  });

  await page.goto("/");

  // The OS scheme is light and the instance has no default, so `dark` on <html>
  // can only be the migrated preference: the inline bootstrap ran before the
  // move and saw nothing.
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

  const after = await page.evaluate(() => ({
    local: Object.fromEntries(Object.entries(localStorage)),
    session: Object.fromEntries(Object.entries(sessionStorage)),
  }));
  expect(after.local["app.theme"]).toBe("dark");
  expect(after.local["app.player.volume"]).toBe("0.3");
  expect(after.local["app.sidebar-collapsed"]).toBe("1");
  expect(after.local["app.position.v1"]).toBe("60");
  expect(after.session["app.autoplay-next"]).toBe("0");
  // The shelf count is rewritten by the signed-out home page itself (it stores
  // 0), so only its having moved is asserted, not the seeded value.
  expect(Object.keys(after.local)).toContain("app.home-shelves-count");
  const legacy = [...Object.keys(after.local), ...Object.keys(after.session)].filter((key) =>
    key.toLowerCase().startsWith("vidra"),
  );
  expect(legacy).toEqual([]);

  // Second load: nothing left to migrate, so this is the pre-paint bootstrap
  // reading the new name on its own. JavaScript is not needed for the attribute
  // to be there by the time the document has parsed.
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});

// The theme is re-applied by lib/theme.ts, which helps only on a route whose
// scripts load it. The standalone routes render no site header — the component
// through which every page's bundle picks the module up — so they are the ones
// worth proving rather than inferring from the import graph: a visitor
// whose first page after the upgrade is a sign-in link or an embedded player
// must not be left on the wrong theme.
for (const landing of ["/login", "/embed/v1"]) {
  test(`a migrated theme is applied when the first page is ${landing}`, async ({ page }) => {
    await page.goto(SEED_DOCUMENT);
    await page.evaluate(() => localStorage.setItem("vidra.theme", "dark"));

    await page.goto(landing);

    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    const stored = await page.evaluate(() => ({
      next: localStorage.getItem("app.theme"),
      legacy: localStorage.getItem("vidra.theme"),
    }));
    expect(stored).toEqual({ next: "dark", legacy: null });
  });
}

test("the page source names no storage key after the software", async ({ request }) => {
  // The pre-paint scripts are inlined into the HTML, so their keys are readable
  // without running anything. This is the document a logged-out visitor is
  // served; it must carry the new names and none of the old ones.
  const response = await request.get("/");
  expect(response.ok()).toBe(true);
  const html = await response.text();
  expect(html).toContain("app.theme");
  expect(html).toContain("app.home-shelves-count");
  expect(html).not.toMatch(/vidra[.:](theme|home-shelves-count|broadcast)/i);
});
