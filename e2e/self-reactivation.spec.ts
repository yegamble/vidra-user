import { expect, test, type Page } from "@playwright/test";

// Self-service reactivation at the sign-in form. Login answers 403
// `account_deactivated_self` only after the password is proven and only when
// the account's OWNER deactivated it; the form turns that refusal into an
// offer, reactivates with the credentials still in the form (204, no session),
// then signs in the ordinary way.

const LOGIN = /\/api\/v1\/auth\/login$/;
const REACTIVATE = /\/api\/v1\/auth\/reactivate$/;
const FEED = /\/api\/v1\/videos(\?|$)/;

const user = {
  id: "u1",
  username: "ada",
  email: "ada@example.com",
  role: "user",
  email_verified: true,
  display_name: "",
  bio: "",
  created_at: new Date().toISOString(),
};
const session = { token: "acc", token_type: "Bearer", expires_in: 900, user };
const deactivatedSelf = {
  status: 403,
  json: { error: { code: "account_deactivated_self", message: "account is disabled" } },
};

async function signInToOffer(page: Page, loginBodies: unknown[]) {
  let reactivated = false;
  await page.route(LOGIN, async (route) => {
    loginBodies.push(route.request().postDataJSON());
    await route.fulfill(reactivated ? { json: session } : deactivatedSelf);
  });
  await page.route(FEED, (route) =>
    route.fulfill({ json: { videos: [], sort: "recent", limit: 20, offset: 0 } }),
  );
  await page.goto("/login");
  await page.getByLabel("Email or username").fill("ada");
  await page.getByLabel("Password").fill("supersecret");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "deactivated by its owner" })).toBeVisible();
  return {
    markReactivated: () => {
      reactivated = true;
    },
  };
}

test("a self-deactivated account is reactivated from the sign-in form and lands signed in", async ({ page }) => {
  const loginBodies: unknown[] = [];
  const { markReactivated } = await signInToOffer(page, loginBodies);
  let reactivateBody: unknown;
  await page.route(REACTIVATE, async (route) => {
    reactivateBody = route.request().postDataJSON();
    markReactivated();
    await route.fulfill({ status: 204, body: "" });
  });

  await page.getByRole("button", { name: "Reactivate your account" }).click();

  await expect(page.getByRole("button", { name: "Open account menu" })).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  // The reactivate body is login's without cookie_mode; the follow-up login is
  // an ordinary cookie-mode sign-in with the same credentials.
  expect(reactivateBody).toEqual({ identifier: "ada", password: "supersecret" });
  expect(loginBodies).toHaveLength(2);
  expect(loginBodies[1]).toEqual({ identifier: "ada", password: "supersecret", cookie_mode: true });
});

test("an account that cannot reactivate itself is sent to the administrators", async ({ page }) => {
  const loginBodies: unknown[] = [];
  await signInToOffer(page, loginBodies);
  await page.route(REACTIVATE, (route) =>
    route.fulfill({
      status: 403,
      json: { error: { code: "forbidden", message: "account is disabled" } },
    }),
  );

  await page.getByRole("button", { name: "Reactivate your account" }).click();

  await expect(
    page.getByRole("alert").filter({
      hasText:
        "This account can't be reactivated from here. Contact this instance's administrators to ask for it back.",
    }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Reactivate your account" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Open account menu" })).toHaveCount(0);
  expect(loginBodies).toHaveLength(1);
});
