// @vitest-environment jsdom
//
// LoginForm's identifier field: one input accepting an email OR a username,
// shaped into the right request field on submit, plus the identifier-neutral
// error copy.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { routerReplace, routerPush, loginMock, getInstanceMock, resendMock, challengeMock, reactivateMock } =
  vi.hoisted(() => ({
    reactivateMock: vi.fn(),
    routerReplace: vi.fn(),
    routerPush: vi.fn(),
    loginMock: vi.fn(),
    resendMock: vi.fn(),
    getInstanceMock: vi.fn(),
    challengeMock: vi.fn(),
  }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: routerReplace, push: routerPush }),
}));

vi.mock("@/components/auth/AuthProvider", () => ({
  useSession: () => ({ status: "anon", login: loginMock, completeMfaChallenge: challengeMock }),
}));

vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  return {
    ...actual,
    api: { getInstance: getInstanceMock },
    authApi: { resendEmailVerification: resendMock, reactivate: reactivateMock },
  };
});

import { ApiError } from "@/lib/api";

import { SoftwareBrandProvider } from "@/components/SoftwareBrandProvider";

import { AuthPage } from "./AuthPage";
import { LoginForm } from "./LoginForm";

afterEach(() => {
  cleanup();
  loginMock.mockReset();
  getInstanceMock.mockReset();
  routerPush.mockReset();
  routerReplace.mockReset();
  resendMock.mockReset();
  challengeMock.mockReset();
  reactivateMock.mockReset();
});

describe("Sign-in form transport", () => {
  it.each([false, true])("uses POST for the initial form (second factor: %s)", (mfaPending) => {
    getInstanceMock.mockResolvedValue({ oauth_providers: [], atproto_login: false });
    const { container } = render(<LoginForm mfaPending={mfaPending} />);
    expect(container.querySelector("form")?.method).toBe("post");
  });
});

// The SSO second factor lands here. The callback issued NO session, parked the
// mfa_token in an httpOnly cookie, and redirected with the FLAG ?mfa=required —
// the page's whole input is that flag, which is exactly the point: a token in
// the URL would sit in history, in same-origin Referer headers and in proxy
// logs, and unlike the step-up assertion an mfa_token is bound to no session.
describe("LoginForm provider two-factor landing", () => {
  it("shows the existing challenge for ?mfa=required and submits with no token", async () => {
    getInstanceMock.mockResolvedValue({ oauth_providers: ["google"], atproto_login: false });
    challengeMock.mockResolvedValue(undefined);
    render(<LoginForm mfaPending />);

    expect(await screen.findByText("Two-factor authentication")).toBeTruthy();
    // The credentials form is gone — this is a sign-in already half-completed,
    // not a fresh one.
    expect(screen.queryByLabelText("Email or username")).toBeNull();
    // The one-shot marker is cleaned out of the URL so a reload cannot replay it.
    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith("/login"));

    fireEvent.click(screen.getByRole("button", { name: "Use a recovery code instead" }));
    fireEvent.change(screen.getByLabelText("Recovery code"), { target: { value: "a1b2c-3d4e5" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify code" }));

    // NULL token: the server reads the pending cookie the request carries.
    await waitFor(() => expect(challengeMock).toHaveBeenCalledWith(null, "a1b2c-3d4e5"));
    await waitFor(() => expect(routerPush).toHaveBeenCalledWith("/"));
  });

  it("offers a way back to the credentials form", async () => {
    getInstanceMock.mockResolvedValue({ oauth_providers: [], atproto_login: false });
    render(<LoginForm mfaPending />);
    fireEvent.click(await screen.findByRole("button", { name: "Back to sign in" }));
    expect(await screen.findByLabelText("Email or username")).toBeTruthy();
  });
});

async function signIn(identifier: string, password = "supersecret") {
  getInstanceMock.mockResolvedValue({ oauth_providers: [], atproto_login: false });
  render(<LoginForm />);
  const field = await screen.findByLabelText("Email or username");
  fireEvent.change(field, { target: { value: identifier } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: password } });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  return field;
}

describe("LoginForm identifier field", () => {
  it("is a text input labelled for both identifiers", async () => {
    getInstanceMock.mockResolvedValue({ oauth_providers: [], atproto_login: false });
    render(<LoginForm />);
    const field = await screen.findByLabelText("Email or username");
    // type="email" would have the browser refuse a valid username before the
    // request was ever made; autoComplete="username" is the token password
    // managers pair with current-password.
    expect(field.getAttribute("type")).toBe("text");
    expect(field.getAttribute("autocomplete")).toBe("username");
  });

  it("sends email-shaped input as `email` (works against a pre-identifier backend)", async () => {
    loginMock.mockResolvedValue({ status: "authed" });
    await signIn("ada@example.test");
    await waitFor(() => expect(loginMock).toHaveBeenCalled());
    expect(loginMock.mock.calls[0][0]).toEqual({
      email: "ada@example.test",
      password: "supersecret",
    });
    expect(routerPush).toHaveBeenCalledWith("/");
  });

  it("sends a username as `identifier`", async () => {
    loginMock.mockResolvedValue({ status: "authed" });
    await signIn("ada");
    await waitFor(() => expect(loginMock).toHaveBeenCalled());
    expect(loginMock.mock.calls[0][0]).toEqual({ identifier: "ada", password: "supersecret" });
  });

  it("shows identifier-neutral copy on a 401", async () => {
    loginMock.mockRejectedValue(
      new ApiError({ status: 401, code: "unauthorized", message: "invalid credentials" }),
    );
    await signIn("ada");
    await screen.findByText(/^Invalid email\/username or password\./);
    // The lockout hint is part of the one generic answer, never a separate one.
    await screen.findByText(/wait a few minutes before trying again/);
  });

  // A05 defect 2 at the sign-in screen: the refusal that holds an unverified
  // account is the same refusal that denies it the session the signed-in resend
  // needs, so the copy alone ("check your inbox") pointed at a message the
  // person no longer has and offered nothing.
  it("offers the resend when an email sign-in is held for verification", async () => {
    resendMock.mockResolvedValue(undefined);
    loginMock.mockRejectedValue(
      new ApiError({
        status: 403,
        code: "email_verification_required",
        message: "verify your email address to sign in",
      }),
    );
    await signIn("ada@example.test");
    await screen.findByText(/Verify your email address first/);

    fireEvent.click(screen.getByRole("button", { name: "Resend verification email" }));
    await waitFor(() => expect(resendMock).toHaveBeenCalledWith({ email: "ada@example.test" }));
  });

  it("does NOT offer the resend when the attempt used a username", async () => {
    loginMock.mockRejectedValue(
      new ApiError({
        status: 403,
        code: "email_verification_required",
        message: "verify your email address to sign in",
      }),
    );
    await signIn("ada");
    await screen.findByText(/Verify your email address first/);
    // The route takes an ADDRESS. This browser has a username and no way to
    // turn it into one, and inventing a lookup would be the enumeration
    // oracle the resend route was written to avoid.
    expect(screen.queryByRole("button", { name: "Resend verification email" })).toBeNull();
  });

  it("still swaps to the MFA challenge from a username sign-in", async () => {
    loginMock.mockResolvedValue({ status: "mfa_required", mfaToken: "mfa-token" });
    await signIn("ada");
    await screen.findByText("Two-factor authentication");
    expect(routerPush).not.toHaveBeenCalled();
  });
});

// The sign-in screen names the INSTANCE, not the software running it. The tab
// title and the app header have always shown the operator's name; the auth
// screens were pinned to the product wordmark, so a renamed instance still read
// "Sign in to Vidra". The product mark survives as the small "Powered by"
// line rendered by AuthPage.
describe("LoginForm branding", () => {
  it("names the instance in the heading and the home wordmark", async () => {
    getInstanceMock.mockResolvedValue({ oauth_providers: [], atproto_login: false });
    render(<LoginForm instanceName="A17 Lab Tube" />);
    await screen.findByLabelText("Email or username");
    expect(screen.getByText("Sign in to A17 Lab Tube")).toBeTruthy();
    expect(screen.getByRole("link", { name: "A17 Lab Tube" }).getAttribute("href")).toBe("/");
    expect(screen.queryByText("Sign in to Vidra")).toBeNull();
  });

  it("falls back to the product name when the instance has none", async () => {
    getInstanceMock.mockResolvedValue({ oauth_providers: [], atproto_login: false });
    // Undefined is what a build-time prerender sees: there is no backend to ask.
    render(<LoginForm />);
    await screen.findByLabelText("Email or username");
    expect(screen.getByText("Sign in to Vidra")).toBeTruthy();
  });

  it("treats a whitespace-only instance name as no name", async () => {
    getInstanceMock.mockResolvedValue({ oauth_providers: [], atproto_login: false });
    render(<LoginForm instanceName="   " />);
    await screen.findByLabelText("Email or username");
    expect(screen.getByText("Sign in to Vidra")).toBeTruthy();
  });
});

// White-label (branding.hide_software_name): nothing on the sign-in screen may
// name the software — not the heading, not the wordmark fallback, and not the
// "Powered by" line AuthPage renders beneath the form.
describe("LoginForm while white-labelled", () => {
  const hidden = (node: React.ReactNode) =>
    render(<SoftwareBrandProvider hidden>{node}</SoftwareBrandProvider>);

  it("still names the instance in the heading and the wordmark", async () => {
    getInstanceMock.mockResolvedValue({ oauth_providers: [], atproto_login: false });
    hidden(<LoginForm instanceName="A17 Lab Tube" />);
    await screen.findByLabelText("Email or username");
    expect(screen.getByText("Sign in to A17 Lab Tube")).toBeTruthy();
    expect(screen.getByRole("link", { name: "A17 Lab Tube" })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/vidra/i);
  });

  it("drops the destination clause entirely when the instance has no name", async () => {
    getInstanceMock.mockResolvedValue({ oauth_providers: [], atproto_login: false });
    hidden(<LoginForm />);
    await screen.findByLabelText("Email or username");
    // The heading paragraph, not the submit button of the same name.
    expect(screen.getByText("Sign in", { selector: "p" })).toBeTruthy();
    expect(screen.queryByText(/sign in to/i)).toBeNull();
    expect(document.body.textContent).not.toMatch(/vidra/i);
  });

  it("renders no Powered by attribution inside the auth page chrome", async () => {
    getInstanceMock.mockResolvedValue({ oauth_providers: [], atproto_login: false });
    hidden(
      <AuthPage>
        <LoginForm instanceName="A17 Lab Tube" />
      </AuthPage>,
    );
    await screen.findByLabelText("Email or username");
    expect(screen.queryByText(/powered by/i)).toBeNull();
    expect(document.body.textContent).not.toMatch(/vidra/i);
  });
});

// A provider sign-in that would have created an account on an instance with
// terms to accept is not an error to show on the login page: the checkbox
// lives on the signup page, so that is where the reason has to land.
describe("LoginForm (provider sign-up refused for want of the terms)", () => {
  it("sends the refusal to the signup page with its reason", async () => {
    getInstanceMock.mockResolvedValue({ oauth_providers: ["google"], atproto_login: false });
    render(<LoginForm oauthError="terms_required" />);
    await waitFor(() =>
      expect(routerReplace).toHaveBeenCalledWith("/signup?oauth_error=terms_required"),
    );
  });

  it("sends a refusal for want of the age there too", async () => {
    getInstanceMock.mockResolvedValue({ oauth_providers: ["google"], atproto_login: false });
    render(<LoginForm oauthError="age_required" />);
    await waitFor(() =>
      expect(routerReplace).toHaveBeenCalledWith("/signup?oauth_error=age_required"),
    );
  });
});

it("tells a suspended person when it ends and why", async () => {
  loginMock.mockRejectedValue(
    new ApiError({
      status: 403,
      code: "account_suspended",
      message: "this account is suspended",
      suspendedUntil: "2099-03-04T12:00:00Z",
      suspensionReason: "posting spam",
    }),
  );
  await signIn("ada");
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toMatch(/suspended until .*2099.*Reason: posting spam/);
});

it("offers an appeal when a proven password meets a ban, until the details change", async () => {
  loginMock.mockRejectedValue(
    new ApiError({ status: 403, code: "account_banned", message: "this account is banned", banReason: "spam", appealToken: "a.b+c" }),
  );
  await signIn("ada");
  expect((await screen.findByRole("alert")).textContent).toBe("This account is banned. Reason: spam");
  const link = screen.getByRole("link", { name: "Appeal this decision" });
  expect(link.getAttribute("href")).toBe("/appeal?token=a.b%2Bc");
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "other" } });
  expect(screen.queryByRole("link", { name: "Appeal this decision" })).toBeNull();
});

it("points to the email when no appeal can be written from here", async () => {
  loginMock.mockRejectedValue(new ApiError({ status: 403, code: "account_banned", message: "this account is banned" }));
  await signIn("ada");
  expect((await screen.findByRole("alert")).textContent).toMatch(/banned\. To appeal, use the link in the email/);
  expect(screen.queryByRole("link", { name: "Appeal this decision" })).toBeNull();
});

// Self-service reactivation: login answers 403 `account_deactivated_self` only
// once the password is proven and the account's OWNER deactivated it. That
// refusal is the moment to offer the way back, with the credentials already in
// the form — the alternative was writing in to the administrators.
describe("LoginForm self-reactivation", () => {
  const deactivatedSelf = () =>
    new ApiError({ status: 403, code: "account_deactivated_self", message: "account is disabled" });
  const reactivateButton = () => screen.findByRole("button", { name: "Reactivate your account" });

  it("offers reactivation, then signs in with the same credentials", async () => {
    loginMock.mockRejectedValueOnce(deactivatedSelf()).mockResolvedValueOnce({ status: "authed" });
    reactivateMock.mockResolvedValue(undefined);
    await signIn("ada");

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/deactivated by its owner/);
    fireEvent.click(await reactivateButton());

    await waitFor(() =>
      expect(reactivateMock).toHaveBeenCalledWith({ identifier: "ada", password: "supersecret" }),
    );
    // 204 issues no session: the ordinary login runs next, same body.
    await waitFor(() => expect(loginMock).toHaveBeenCalledTimes(2));
    expect(loginMock.mock.calls[1][0]).toEqual({ identifier: "ada", password: "supersecret" });
    await waitFor(() => expect(routerPush).toHaveBeenCalledWith("/"));
  });

  it("does not offer reactivation for the generic disabled-account answer (older backend)", async () => {
    loginMock.mockRejectedValue(
      new ApiError({ status: 403, code: "forbidden", message: "account is disabled" }),
    );
    await signIn("ada");
    await screen.findByText("account is disabled");
    expect(screen.queryByRole("button", { name: "Reactivate your account" })).toBeNull();
  });

  it("shows a busy state and never double-submits", async () => {
    loginMock.mockRejectedValueOnce(deactivatedSelf());
    let resolve: () => void = () => {};
    reactivateMock.mockReturnValue(new Promise<void>((r) => (resolve = r)));
    await signIn("ada");
    const button = await reactivateButton();
    fireEvent.click(button);
    fireEvent.click(button);
    const busy = await screen.findByRole("button", { name: "Reactivating…" });
    expect((busy as HTMLButtonElement).disabled).toBe(true);
    expect(busy.getAttribute("aria-busy")).toBe("true");
    expect(reactivateMock).toHaveBeenCalledTimes(1);
    resolve();
    await waitFor(() => expect(loginMock).toHaveBeenCalledTimes(2));
  });

  it("tells the person to contact the administrators on a 403", async () => {
    loginMock.mockRejectedValueOnce(deactivatedSelf());
    reactivateMock.mockRejectedValue(
      new ApiError({ status: 403, code: "forbidden", message: "account is disabled" }),
    );
    await signIn("ada");
    fireEvent.click(await reactivateButton());
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /can't be reactivated from here\. Contact this instance's administrators/,
    );
    expect(screen.queryByRole("button", { name: "Reactivate your account" })).toBeNull();
    expect(loginMock).toHaveBeenCalledTimes(1);
  });

  it("reports changed credentials on a 401 and withdraws the offer", async () => {
    loginMock.mockRejectedValueOnce(deactivatedSelf());
    reactivateMock.mockRejectedValue(
      new ApiError({ status: 401, code: "unauthorized", message: "invalid credentials" }),
    );
    await signIn("ada");
    fireEvent.click(await reactivateButton());
    await screen.findByText(/^Invalid email\/username or password\./);
    expect(screen.queryByRole("button", { name: "Reactivate your account" })).toBeNull();
  });

  it("keeps the offer on a 429 and on a network failure", async () => {
    loginMock.mockRejectedValueOnce(deactivatedSelf());
    reactivateMock
      .mockRejectedValueOnce(new ApiError({ status: 429, code: "rate_limited", message: "rate limit exceeded" }))
      .mockRejectedValueOnce(new ApiError({ status: 0, code: "network_error", message: "could not reach the server" }));
    await signIn("ada");
    fireEvent.click(await reactivateButton());
    await screen.findByText("Too many attempts — wait a few minutes, then try again.");
    fireEvent.click(await reactivateButton());
    await screen.findByText("Couldn't reach the server. Check your connection and try again.");
    expect(await reactivateButton()).toBeTruthy();
    expect(loginMock).toHaveBeenCalledTimes(1);
  });

  it("says the account is back when the sign-in after it fails", async () => {
    loginMock
      .mockRejectedValueOnce(deactivatedSelf())
      .mockRejectedValueOnce(new ApiError({ status: 429, code: "rate_limited", message: "rate limit exceeded" }));
    reactivateMock.mockResolvedValue(undefined);
    await signIn("ada");
    fireEvent.click(await reactivateButton());
    await screen.findByText(/^Your account has been reactivated\. You're doing that too often/);
    expect(routerPush).not.toHaveBeenCalled();
  });

  it("sends an email-shaped identifier as `email` to reactivate", async () => {
    loginMock.mockRejectedValueOnce(deactivatedSelf()).mockResolvedValueOnce({ status: "authed" });
    reactivateMock.mockResolvedValue(undefined);
    await signIn("ada@example.com");
    fireEvent.click(await reactivateButton());
    await waitFor(() =>
      expect(reactivateMock).toHaveBeenCalledWith({ email: "ada@example.com", password: "supersecret" }),
    );
  });

  it.each([
    [401, "unauthorized"],
    [403, "forbidden"],
  ])("keeps focus on the form when a %i withdraws the pressed button", async (status, code) => {
    loginMock.mockRejectedValueOnce(deactivatedSelf());
    reactivateMock.mockRejectedValue(new ApiError({ status, code, message: "refused" }));
    await signIn("ada");
    const button = await reactivateButton();
    button.focus();
    fireEvent.click(button);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Reactivate your account" })).toBeNull(),
    );
    // A failed attempt leaves the person on the Sign in button, as a failed
    // login does — never on <body>, where a screen reader loses its place.
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Sign in" }));
  });

  it("leaves focus in the field when reactivation was submitted from it", async () => {
    loginMock.mockRejectedValueOnce(deactivatedSelf());
    reactivateMock.mockRejectedValue(
      new ApiError({ status: 401, code: "unauthorized", message: "invalid credentials" }),
    );
    const field = await signIn("ada");
    await reactivateButton();
    field.focus();
    fireEvent.submit(field.closest("form")!);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Reactivate your account" })).toBeNull(),
    );
    expect(document.activeElement).toBe(field);
  });

  it("runs reactivation, not another login, when the form is submitted during the offer", async () => {
    loginMock.mockRejectedValueOnce(deactivatedSelf()).mockResolvedValueOnce({ status: "authed" });
    let resolve: () => void = () => {};
    reactivateMock.mockReturnValue(new Promise<void>((r) => (resolve = r)));
    const field = await signIn("ada");
    await reactivateButton();
    // Enter in a field submits the form; twice, to prove the shared guard.
    const form = field.closest("form")!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    await waitFor(() => expect(reactivateMock).toHaveBeenCalledTimes(1));
    expect(loginMock).toHaveBeenCalledTimes(1);
    resolve();
    await waitFor(() => expect(loginMock).toHaveBeenCalledTimes(2));
    expect(reactivateMock).toHaveBeenCalledTimes(1);
  });

  it("drops back to the normal sign-in state when a field is edited", async () => {
    loginMock.mockRejectedValueOnce(deactivatedSelf());
    const field = await signIn("ada");
    await reactivateButton();
    fireEvent.change(field, { target: { value: "ada2" } });
    expect(screen.queryByRole("button", { name: "Reactivate your account" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();

    loginMock.mockRejectedValueOnce(deactivatedSelf());
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await reactivateButton();
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "other" } });
    expect(screen.queryByRole("button", { name: "Reactivate your account" })).toBeNull();
    expect(reactivateMock).not.toHaveBeenCalled();
  });
});
