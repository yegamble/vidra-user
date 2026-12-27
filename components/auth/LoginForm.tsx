"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { useT } from "@/components/I18nProvider";
import { AuthWordmark } from "@/components/auth/AuthPage";
import { useSession } from "@/components/auth/AuthProvider";
import { BlueskyLoginButton } from "@/components/auth/BlueskyLoginButton";
import { AuthOrDivider, OAuthButtons, oauthErrorMessage } from "@/components/auth/OAuthButtons";
import { ResendVerification } from "@/components/auth/ResendVerification";
import { LockIcon } from "@/components/icons";
import { useSoftwareBrandHidden } from "@/components/SoftwareBrandProvider";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { LinkButton } from "@/components/ui/LinkButton";
import { OtpInput } from "@/components/ui/OtpInput";
import { Spinner } from "@/components/ui/Spinner";
import { ApiError, api, authApi, errorMessage } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import type { InstanceResponse } from "@/lib/api";
import { loginCredentials, looksLikeEmail } from "@/lib/login-identifier";
import { safeLoginReturn } from "@/lib/login-return";
import { brandName } from "@/lib/software-brand";

// Core sends this only after the password is proven, with the end time and the
// reason staff wrote for the account holder.
function suspensionMessage(err: unknown): string {
  const { suspendedUntil, suspensionReason } = err instanceof ApiError ? err : {};
  const until = suspendedUntil ? ` until ${formatDateTime(suspendedUntil)}` : "";
  const why = suspensionReason ? ` Reason: ${suspensionReason}` : "";
  return `This account is suspended${until}. You can sign in again after that.${why}${appealHint(err)}`;
}

function banMessage(err: unknown): string {
  const reason = err instanceof ApiError ? err.banReason : undefined;
  return `This account is banned.${reason ? ` Reason: ${reason}` : ""}${appealHint(err)}`;
}

// Without a token (a two-factor account, or an older ban) the way in is the
// link in the notice.
function appealHint(err: unknown): string {
  return err instanceof ApiError && err.appealToken ? "" : " To appeal, use the link in the email we sent you about this. If there is no link, contact the people who run this site.";
}

// LoginForm drives the whole sign-in surface:
//  - email-or-username + password credentials (cookie-mode session);
//  - the two-factor challenge swap-in when login answers {mfa_required,
//    mfa_token} — a TOTP or recovery code finishes the login — AND when a
//    PROVIDER sign-in lands here with ?mfa=required, which is the same
//    challenge with the token in an httpOnly cookie instead of in state;
//  - one "Continue with <Provider>" button per configured OIDC provider
//    (GET /instance oauth_providers), navigating top-level to the backend's
//    OAuth begin endpoint with a login callback retaining the local destination;
//  - the OAuth landing: the callback issues the session as an httpOnly cookie
//    and redirects back here, so ?oauth=1 waits for the boot-time silent
//    refresh to settle (authed -> destination) and ?oauth_error=<code> renders the
//    honest failure copy. Both markers are cleaned from the URL immediately.
export function LoginForm({
  oauthPending = false,
  oauthError = "",
  mfaPending = false,
  initialProviders,
  initialProviderDetails,
  initialAtprotoLogin,
  instanceName,
  returnTo,
}: {
  /** True when the URL carried the ?oauth=1 return_to marker. */
  oauthPending?: boolean;
  /** The ?oauth_error=<code> from a failed OAuth callback ("" when none). */
  oauthError?: string;
  /**
   * True when the URL carried ?mfa=required: a provider sign-in verified the
   * account and stopped short of a session because two-factor is on. The token
   * is NOT here — it is in the httpOnly `vidra_mfa_pending` cookie, deliberately,
   * so it stays out of the browser history, Referer headers and proxy logs. The
   * challenge below submits with credentials and no token.
   */
  mfaPending?: boolean;
  /** SSR snapshot; undefined means the server could not reach the instance API. */
  initialProviders?: string[];
  /** Configured button labels from the same server snapshot. */
  initialProviderDetails?: InstanceResponse["oauth_provider_details"];
  /** SSR snapshot of GET /instance atproto_login (Bluesky / any PDS handle login). */
  initialAtprotoLogin?: boolean;
  /**
   * SSR snapshot of GET /instance `name` — what this person is signing IN to.
   * Undefined/empty falls back to the product name (a build-time prerender has
   * no backend to ask).
   */
  instanceName?: string | null;
  /** Local destination after authentication; this never queues the original action. */
  returnTo?: string;
}) {
  const router = useRouter();
  const t = useT();
  const destination = safeLoginReturn(returnTo);
  const loginPath = destination === "/" ? "/login" : `/login?return_to=${encodeURIComponent(destination)}`;
  const { status, login, completeMfaChallenge } = useSession();
  // The sign-in heading names the destination: the instance, else the software,
  // else nothing at all once the software name is white-labelled away.
  const signInBrand = brandName(instanceName, useSoftwareBrandHidden());
  // One field for both sign-in identifiers: an email address or a username.
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(
    oauthError ? oauthErrorMessage(oauthError, t) : null,
  );
  const [submitting, setSubmitting] = useState(false);
  // Set once login answers mfa_required: the form swaps to the code entry.
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  // The same challenge, arrived at from a provider redirect. Sticky, because
  // the ?mfa=required marker is cleaned out of the URL immediately below.
  const [providerChallenge, setProviderChallenge] = useState(mfaPending);
  // Either route shows the challenge; only one of them has a token to send.
  const challenging = mfaToken !== null || providerChallenge;
  const [code, setCode] = useState("");
  // The TOTP path shows the 6-digit box grid; the recovery path swaps to a
  // single free-text field (recovery codes are hyphenated, not 6 digits). The
  // key remounts the OTP grid so switching back starts from empty boxes.
  const [recoveryMode, setRecoveryMode] = useState(false);
  const [otpKey, setOtpKey] = useState(0);
  // Sticky OAuth-landing marker: initialised from the one-shot ?oauth=1 prop
  // so it survives the URL cleanup below. While the boot silent-refresh is
  // still deciding, the landing shows a spinner; a settled "anon" means the
  // callback did NOT hand us a session cookie — surfaced honestly (dismissed
  // once the user falls back to the password form).
  // Set to the address a refused sign-in was made with when login answers 403
  // email_verification_required. It is what turns that refusal from a dead end
  // into an action: the account is held BECAUSE it cannot sign in, so the
  // signed-in resend is unreachable to exactly the person who needs it.
  // Null when the attempt used a username — this instance knows the address,
  // and the browser does not, so there is nothing honest to offer.
  const [verificationBlocked, setVerificationBlocked] = useState<string | null>(null);
  // Set when login answers 403 `account_deactivated_self`: the password was
  // right and the account's OWNER deactivated it, so the refusal becomes an
  // offer to reactivate with the credentials still in the form (never stored
  // anywhere else). An older backend never sends the code, so the offer never
  // appears there. Editing either field withdraws it.
  const [reactivatable, setReactivatable] = useState(false);
  // Set when a proven password met a suspension or ban that can be appealed.
  const [appealToken, setAppealToken] = useState<string | null>(null);
  const [reactivating, setReactivating] = useState(false);
  // Synchronous double-submit guard: state updates land after the handler.
  const reactivatingRef = useRef(false);
  // A 401/403 removes the Reactivate button the person just pressed, which
  // would drop focus to <body>. Set then, consumed by the effect below once the
  // button is gone and Sign in is enabled again.
  const refocusSignInRef = useRef(false);
  const signInRef = useRef<HTMLFormElement>(null);
  const [oauthLanding] = useState(oauthPending && !oauthError);
  const [landingDismissed, setLandingDismissed] = useState(false);
  const completingOAuth = oauthLanding && !landingDismissed && status === "restoring";
  const oauthSilentFailure = oauthLanding && !landingDismissed && status === "anon";
  const [providers, setProviders] = useState<string[]>(initialProviders ?? []);
  const [providerDetails, setProviderDetails] = useState<InstanceResponse["oauth_provider_details"]>(initialProviderDetails ?? []);
  const [atprotoEnabled, setAtprotoEnabled] = useState(initialAtprotoLogin ?? false);

  // Clean the one-shot OAuth markers out of the URL (they must not survive a
  // reload/bookmark); the outcome already lives in state.
  useEffect(() => {
    // Two errors are a destination rather than a banner: a provider sign-in
    // that would have created an account, on an instance with terms to accept
    // or a minimum age to confirm. The checkboxes are on the signup page, so
    // that is where the reason is shown.
    if (oauthError === "terms_required" || oauthError === "age_required") {
      router.replace(`/signup?oauth_error=${oauthError}`);
      return;
    }
    if (oauthPending || oauthError || mfaPending) router.replace(loginPath);
  }, [oauthPending, oauthError, mfaPending, router, loginPath]);

  // A successful OAuth landing: the silent refresh picked up the session
  // cookie the callback set — leave the login page. Explicit returns load a
  // fresh document: Next's cached watch canonical URL can duplicate its hash,
  // and the new document restores the authenticated session from its cookie.
  useEffect(() => {
    if (oauthLanding && status === "authed") {
      if (destination === "/") router.replace("/");
      else window.location.replace(destination);
    }
  }, [oauthLanding, status, router, destination]);

  useEffect(() => {
    // Paint the server snapshot immediately, then revalidate it in place so a
    // recently changed provider list and route-mocked environments stay live.
    const controller = new AbortController();
    api
      .getInstance(controller.signal)
      .then((instance) => {
        setProviders(instance.oauth_providers ?? []);
        setProviderDetails(instance.oauth_provider_details ?? []);
        setAtprotoEnabled(instance.atproto_login ?? false);
      })
      .catch(() => {
        // No instance document — the password form still works without buttons.
      });
    return () => controller.abort();
  }, [initialProviders, initialProviderDetails]);

  // `reactivated` marks the sign-in that follows a successful reactivation, so
  // a failure there still says the account is back.
  async function submit(reactivated = false) {
    setError(null);
    setVerificationBlocked(null);
    setReactivatable(false);
    setAppealToken(null);
    setLandingDismissed(true); // a manual attempt supersedes the OAuth landing
    setSubmitting(true);
    try {
      // Email-shaped input goes out as the legacy `email` field, anything else
      // as `identifier` — see lib/login-identifier: it keeps email sign-in
      // working if this deploys ahead of the backend that added `identifier`.
      const outcome = await login(loginCredentials(identifier, password));
      if (outcome.status === "mfa_required") {
        // Valid credentials, but the account needs a second factor: no
        // session exists yet — swap to the code entry.
        setMfaToken(outcome.mfaToken);
        setSubmitting(false);
        return;
      }
      if (destination === "/") router.push("/");
      else window.location.assign(destination);
    } catch (err) {
      if (
        err instanceof ApiError &&
        err.code === "email_verification_required" &&
        looksLikeEmail(identifier)
      ) {
        setVerificationBlocked(identifier.trim());
      }
      if (err instanceof ApiError && err.code === "account_deactivated_self") {
        setReactivatable(true);
      }
      if (err instanceof ApiError && err.appealToken) setAppealToken(err.appealToken);
      const message =
        errorMessage(err, "Something went wrong. Please try again.", {
          // Identifier-neutral: the attempt may have used a username.
          // Deliberately generic, exactly like the API: a wrong password, an
          // unknown account and a temporarily locked account are one answer,
          // so the lockout hint is always shown and never says which applies.
          "401":
            "Invalid email/username or password. If you have tried several times, wait a few minutes before trying again.",
          // Server-side validation reject (too short/long identifier, missing
          // password) — the raw backend string is "validation failed", which
          // tells a person nothing.
          "422": "Enter your email or username, and your password.",
          // W7 verification hold: valid credentials, account not yet verified.
          email_verification_required:
            "Verify your email address first — check your inbox for the verification link, then sign in again.",
          account_suspended: suspensionMessage(err),
          account_banned: banMessage(err),
          // Only sent once the password is proven and reactivation would succeed.
          account_deactivated_self:
            "This account was deactivated by its owner. If it is yours, you can reactivate it and sign in with the details above.",
        });
      setError(reactivated ? `Your account has been reactivated. ${message}` : message);
      setSubmitting(false);
    }
  }

  async function reactivate() {
    if (reactivatingRef.current) return;
    reactivatingRef.current = true;
    setReactivating(true);
    setError(null);
    try {
      // 204 issues no session: the account is active again, and the ordinary
      // sign-in below (with its verification and two-factor gates) follows.
      await authApi.reactivate(loginCredentials(identifier, password));
    } catch (err) {
      reactivatingRef.current = false;
      setReactivating(false);
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        // Neither is fixed by pressing the button again: withdraw it.
        setReactivatable(false);
        refocusSignInRef.current = true;
      }
      setError(
        errorMessage(err, "Could not reactivate your account. Please try again.", {
          // Login's answer, word for word: the credentials no longer match.
          "401":
            "Invalid email/username or password. If you have tried several times, wait a few minutes before trying again.",
          // Generic by design: the reason is in the audit log, not the response.
          "403":
            "This account can't be reactivated from here. Contact this instance's administrators to ask for it back.",
          "429": "Too many attempts — wait a few minutes, then try again.",
        }),
      );
      return;
    }
    reactivatingRef.current = false;
    setReactivating(false);
    await submit(true);
  }

  // The withdrawn offer hands focus to Sign in: where a failed login leaves the
  // person who pressed it, and the next useful control either way. Only when
  // focus was actually lost with the button — someone who submitted from a
  // field, or went back to typing, keeps their place.
  useEffect(() => {
    if (reactivatable || reactivating || !refocusSignInRef.current) return;
    refocusSignInRef.current = false;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    signInRef.current?.querySelector<HTMLButtonElement>('button[type="submit"]')?.focus();
  }, [reactivatable, reactivating]);

  // Changing the credentials after the offer appeared withdraws it: the offer
  // was made for exactly the pair that proved the password.
  function editCredentials() {
    if (appealToken) {
      setAppealToken(null);
      setError(null);
    }
    if (reactivatable) {
      setReactivatable(false);
      setError(null);
    }
  }

  async function submitChallenge() {
    if (!challenging) return;
    setError(null);
    setSubmitting(true);
    try {
      // A null token is the provider path: the backend reads the pending
      // cookie the callback set, which the request carries with credentials.
      await completeMfaChallenge(mfaToken, code.trim());
      if (destination === "/") router.push("/");
      else window.location.assign(destination);
    } catch (err) {
      setSubmitting(false);
      if (err instanceof ApiError && err.status === 401) {
        setError(
          "That code didn't work, or this sign-in attempt has expired. Enter a fresh code, or go back and sign in again.",
        );
      } else if (err instanceof ApiError && err.status === 429) {
        setError("Too many attempts — wait a moment and try again.");
      } else {
        setError(errorMessage(err));
      }
    }
  }

  if (completingOAuth && !challenging) {
    return (
      <div className="flex justify-center py-12">
        <Spinner label="Completing sign-in" />
      </div>
    );
  }

  const displayError =
    error ??
    (oauthSilentFailure
      ? "Could not complete the sign-in with the provider. Please try again."
      : null);
  const errorBanner = displayError ? (
    <Alert>
      {displayError}
    </Alert>
  ) : null;

  if (challenging) {
    return (
      <form
        method="post"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submitChallenge();
        }}
        className="flex flex-col gap-4"
      >
        <div className="mb-2 flex flex-col items-center gap-2 text-center">
          <div
            aria-hidden
            className="mb-2 flex h-14 w-14 items-center justify-center rounded-full bg-accent/12"
          >
            <LockIcon size={24} className="text-accent" />
          </div>
          <h1 className="text-title text-fg">Two-factor authentication</h1>
          <p className="text-subhead text-fg-muted">
            {recoveryMode
              ? "Enter one of your recovery codes."
              : "Enter the 6-digit code from your authenticator app."}
          </p>
        </div>

        {errorBanner}

        {recoveryMode ? (
          <Input
            id="mfa-code"
            name="mfa-code"
            type="text"
            label="Recovery code"
            autoComplete="one-time-code"
            autoFocus
            required
            value={code}
            onChange={(e) => setCode(e.target.value)}
            className="min-h-12 text-base"
          />
        ) : (
          <OtpInput
            key={otpKey}
            label="Authentication code"
            autoFocus
            onChange={setCode}
          />
        )}

        <Button
          type="submit"
          size="lg"
          className="w-full"
          disabled={status === "restoring" || submitting || (recoveryMode ? code.trim() === "" : code.length < 6)}
        >
          {submitting ? "Verifying…" : "Verify code"}
        </Button>

        <button
          type="button"
          onClick={() => {
            // Swap between the authenticator (6 boxes) and recovery (free text)
            // paths, clearing whatever was half-entered on the other one.
            setRecoveryMode((on) => !on);
            setCode("");
            setError(null);
            setOtpKey((k) => k + 1);
          }}
          className="focus-ring self-center rounded-sm text-subhead font-semibold text-accent-text transition-opacity hover:opacity-80"
        >
          {recoveryMode ? "Enter a code from your app instead" : "Use a recovery code instead"}
        </button>

        <button
          type="button"
          onClick={() => {
            // The mfa_token is single-purpose and short-lived; dropping it
            // returns to a clean credentials form. The provider variant drops
            // the marker instead — the cookie is the server's to expire, and it
            // dies on its own in five minutes.
            setMfaToken(null);
            setProviderChallenge(false);
            setCode("");
            setRecoveryMode(false);
            setError(null);
          }}
          className="focus-ring self-center rounded-sm text-subhead font-semibold text-fg-muted transition-colors hover:text-fg"
        >
          Back to sign in
        </button>
      </form>
    );
  }

  return (
    <form
      ref={signInRef}
      method="post"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        // While the offer shows, submitting (Enter in a field) means "yes":
        // another login would only earn the same 403 and spend the rate
        // limit it shares with reactivation. Same guard as the button.
        if (reactivatable) void reactivate();
        else void submit();
      }}
      className="flex flex-col gap-4"
    >
      <div className="mb-6 flex flex-col items-center gap-3 text-center">
        <h1>
          <AuthWordmark brandClassName="text-[30px]" instanceName={instanceName} />
        </h1>
        {/* The destination is the INSTANCE, not the software running it — the
            same name the tab title and the app header already show. */}
        {/* White-labelled with no instance name: "Sign in" is the whole
            heading — there is nothing this screen may honestly name. */}
        <p className="text-title2 text-fg">
          {signInBrand !== null ? `Sign in to ${signInBrand}` : "Sign in"}
        </p>
      </div>

      {errorBanner}
      {verificationBlocked ? <ResendVerification email={verificationBlocked} /> : null}
      {appealToken ? (
        <LinkButton href={`/appeal?token=${encodeURIComponent(appealToken)}`} variant="secondary" size="lg" className="w-full">
          Appeal this decision
        </LinkButton>
      ) : null}
      {reactivatable ? (
        <Button
          type="button"
          variant="secondary"
          size="lg"
          className="w-full"
          disabled={reactivating || submitting}
          aria-busy={reactivating}
          onClick={() => void reactivate()}
        >
          {reactivating ? "Reactivating…" : "Reactivate your account"}
        </Button>
      ) : null}

      {/* type="text", not "email": a username is a valid value here, and the
          browser's built-in email validation would reject one. autoComplete
          "username" is the correct token for a field that accepts either — it
          is what password managers expect next to current-password. */}
      <Input
        id="login-identifier"
        name="identifier"
        type="text"
        label="Email or username"
        autoComplete="username"
        required
        value={identifier}
        onChange={(e) => {
          setIdentifier(e.target.value);
          editCredentials();
        }}
        className="min-h-12 text-base"
      />

      <div className="flex flex-col gap-1.5">
        <Input
          id="login-password"
          name="password"
          type="password"
          label="Password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            editCredentials();
          }}
          className="min-h-12 text-base"
        />
        <Link
          href="/reset-password"
          className="focus-ring self-start rounded-sm text-footnote font-semibold text-accent-text transition-opacity hover:opacity-80"
        >
          Forgot your password?
        </Link>
      </div>

      <Button type="submit" size="lg" className="w-full" disabled={status === "restoring" || submitting || reactivating}>
        {submitting ? "Signing in…" : "Sign in"}
      </Button>

      {/* One "or" rule for the whole alternative-auth group: OAuthButtons draws
          it above the provider list; when only Bluesky is enabled we draw it
          here instead. ATProto adds its own oauth marker while preserving
          return_to; OIDC expects the marker in the callback URL we supply. */}
      {providers.length === 0 && atprotoEnabled ? <AuthOrDivider /> : null}
      <OAuthButtons providers={providers} details={providerDetails} returnTo={`${loginPath}${destination === "/" ? "?" : "&"}oauth=1`} />
      <BlueskyLoginButton enabled={atprotoEnabled} returnTo={loginPath} />

      <p className="text-center text-subhead text-fg-muted">
        No account?{" "}
        <Link
          href="/signup"
          className="focus-ring rounded-sm font-semibold text-accent-text transition-opacity hover:opacity-80"
        >
          Create one
        </Link>
      </p>
    </form>
  );
}
