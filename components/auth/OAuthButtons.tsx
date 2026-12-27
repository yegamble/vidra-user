"use client";

import { oauthBeginUrl } from "@/lib/api";
import type { InstanceResponse } from "@/lib/api";
import type { Translate } from "@/lib/i18n";
import { auth } from "@/lib/i18n/en/auth";

// OAuthButtons renders one "Continue with <Provider>" entry per configured
// OIDC provider (GET /instance oauth_providers). Each entry is a plain anchor:
// the begin endpoint answers a 302 to the provider, so it must be reached by a
// TOP-LEVEL navigation (never fetch). The callback lands the session as an
// httpOnly cookie and redirects back to `returnTo` — the login/signup pages
// pass their own path plus the ?oauth=1 marker so the landing is recognised
// (see the landing handling in LoginForm/SignupForm). Renders nothing when no
// provider is configured.
export function OAuthButtons({
  providers,
  details = [],
  returnTo,
  termsAccepted = false,
  ageAttested = false,
}: {
  providers: string[];
  details?: InstanceResponse["oauth_provider_details"];
  returnTo: string;
  /** The signup form's ticks, carried to the provider flow (see oauthBeginUrl). */
  termsAccepted?: boolean;
  ageAttested?: boolean;
}) {
  if (providers.length === 0) return null;

  return (
    <div className="flex flex-col gap-3">
      <AuthOrDivider />
      <ul className="flex flex-col gap-2.5">
        {providers.map((provider) => (
          <li key={provider}>
            {/* Tonal, full-width sign-in button (mirrors Button size="lg"
                variant="tonal"). A plain anchor because the begin endpoint
                answers a 302 that must be reached by a top-level navigation.
                No leading glyph: the icon set carries no third-party provider
                brand marks and inline SVGs are disallowed. */}
            <a
              href={oauthBeginUrl(provider, returnTo, { termsAccepted, ageAttested })}
              className="focus-ring flex min-h-12 items-center justify-center gap-2 rounded-[10px] bg-surface-muted px-5 py-2.5 text-base font-semibold text-fg transition-colors hover:bg-surface-strong"
            >
              Continue with {providerDisplayName(provider, details.find((p) => p.name === provider)?.display_name)}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The "— or —" rule that separates the primary credentials form from the
 * alternative sign-in methods. Shared so the OIDC list and the ATProto/Bluesky
 * affordance never render two competing dividers: OAuthButtons draws it above
 * its provider list, and the auth forms draw it once for the Bluesky-only case
 * (no OIDC providers configured).
 */
export function AuthOrDivider() {
  return (
    <div className="my-1 flex items-center gap-3" aria-hidden>
      <span className="h-px flex-1 bg-border-subtle" />
      <span className="text-footnote text-fg-muted">or</span>
      <span className="h-px flex-1 bg-border-subtle" />
    </div>
  );
}

/**
 * Configured labels take precedence; older instances supply only provider names.
 * "google" -> "Google" — provider names are configured lowercase identifiers.
 * "atproto" is the one that is not operator-configured: it is the fixed provider
 * key ATProto identity login writes, and every other surface calls it by the
 * network's name ("Continue with Bluesky", "Connect a Bluesky account"), so the
 * settings row must not be the single place that says "Atproto".
 */
export function providerDisplayName(provider: string, label?: string): string {
  if (label?.trim()) return label;
  if (provider === "atproto") return "Bluesky";
  return provider.charAt(0).toUpperCase() + provider.slice(1);
}

/**
 * Honest copy for the machine-readable ?oauth_error=<code> the OAuth callback
 * redirects back with on a user-actionable failure.
 */
export function oauthErrorMessage(code: string, t?: Translate): string {
  switch (code) {
    case "oauth_not_configured":
      return t?.("auth.oauth.notConfigured") ?? auth["auth.oauth.notConfigured"];
    case "oauth_exchange_failed":
      return t?.("auth.oauth.exchangeFailed") ?? auth["auth.oauth.exchangeFailed"];
    case "access_denied":
      return "The sign-in was cancelled at the provider.";
    // The refusal that protects an existing account from a provider's word
    // about its email address. The copy has to carry the REMEDY, because the
    // person reading it is very often the legitimate owner of both: sign in the
    // way this account already signs in, then connect the provider on purpose.
    case "email_conflict":
      return "An account here already uses that email address. Sign in with your password and connect this provider from Settings › Connected logins.";
    case "email_required":
      return "The provider did not share a verified email address, which this instance requires.";
    case "account_disabled":
      return "This account is disabled. If staff suspended or banned it, use the link in the email we sent you to appeal, or contact the people who run this site.";
    case "conflict":
      return "An account could not be created — the username or email is already taken.";
    // First run: the server has no owner yet, so no signup path can succeed.
    // The signup page turns this marker into a trip to the wizard; this copy is
    // the fallback for anywhere else it surfaces.
    case "owner_claim_required":
      return "This server is still waiting for its owner, so new accounts cannot be created yet.";
    // The instance's registration policy refused a FIRST sign-in. Neither of
    // these is a failure to retry — retrying is exactly what will not help —
    // so the copy states the decision and, where there is one, the next step.
    case "registration_closed":
      return "This server is not accepting new accounts right now, so signing in with a provider cannot create one.";
    // A first sign-in through a provider creates an account, and this instance
    // has documents to accept first. Nothing was created; the signup page has
    // the checkbox.
    case "terms_required":
      return "To create an account this way, accept the terms of service and the privacy policy below, then choose your provider again.";
    // The same, for the instance's minimum age.
    case "age_required":
      return "To create an account this way, confirm your age below, then choose your provider again.";
    case "registration_pending":
      return "Your request to join was sent to the moderators. You will be able to sign in once it is approved.";
    case "signup_disabled":
      return t?.("auth.oauth.signupDisabled") ?? auth["auth.oauth.signupDisabled"];
    case "email_domain_not_allowed":
      return t?.("auth.oauth.emailDomainNotAllowed") ?? auth["auth.oauth.emailDomainNotAllowed"];
    // The callback refused to switch accounts. A signed-in browser that starts
    // a sign-in flow and authenticates as SOMEBODY ELSE'S provider identity is
    // not making a login — it is asking for an account switch nobody asked for,
    // which A05 measured happening silently. Say which door is the right one.
    case "identity_belongs_to_another_account":
      return "That provider account belongs to a different account here. Sign out first, then sign in with it.";
    case "provider_already_linked":
      return "This account is already connected to that provider. Sign out first, then sign in with it.";
    // ATProto identity-login callback failures (Bluesky / any PDS).
    case "atproto_identity_mismatch":
      return "Bluesky sign-in could not be verified. Try again.";
    case "atproto_upstream":
      return "Could not reach your Bluesky server. Try again shortly.";
    case "atproto_disabled":
      return "Bluesky sign-in is not enabled on this instance.";
    default:
      return "Signing in with the provider failed. Please try again.";
  }
}
