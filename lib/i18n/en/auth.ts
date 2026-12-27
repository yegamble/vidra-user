export const auth = {
  // Auth surfaces.
  "auth.email": "Email",
  "auth.password": "Password",
  "auth.signIn": "Sign in",
  "auth.signingIn": "Signing in…",
  "auth.oauth.notConfigured": "Provider sign-in is not enabled on this server. Sign in with your password, or contact the server administrator.",
  "auth.oauth.exchangeFailed": "The provider did not complete the sign-in, so no sign-in session was created. Start sign-in again, or use your password.",
  "auth.oauth.signupDisabled": "This provider only signs in accounts that are already connected and cannot create a new account here. Sign in with your existing account, then connect this provider from Settings › Connected logins.",
  "auth.oauth.emailDomainNotAllowed": "New accounts through this provider require a verified email address from a domain allowed by this server. Use an account with an allowed email address, or contact the server administrator.",
  "auth.appeal.loading": "Loading the decision",
  "auth.appeal.error": "Could not load the decision.",
  "auth.appeal.badLink": "This link is invalid or has expired. If your account is suspended or banned, try signing in with your password, or contact the people who run this site.",
  "auth.appeal.expired": "This link has expired. Copy your text, then sign in with your password to get a new one.",
  "auth.appeal.tooMany": "Too many attempts. Wait a few minutes, then try again.",
  "auth.appeal.comeBack": "Use the link in the email, or sign in again, to see the answer here. We will also email it to you.",
} as const;
