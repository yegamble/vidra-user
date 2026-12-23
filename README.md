<p align="center">
  <a href="https://github.com/yegamble/vidra">
    <img src="https://raw.githubusercontent.com/yegamble/vidra-branding/main/assets/logo/vidra-icon.svg" width="72" alt="Vidra">
  </a>
</p>

<h1 align="center">vidra-user</h1>

<h3 align="center">The face of Vidra — a video app your viewers already know how to use.</h3>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#the-product-surface">Product surface</a> ·
  <a href="#design-system--accessibility">Design system</a> ·
  <a href="#testing">Testing</a> ·
  <a href="#the-api-contract">API contract</a>
</p>

<p align="center">
  <a href="https://github.com/yegamble/vidra-user/actions/workflows/frontend-ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/yegamble/vidra-user/frontend-ci.yml?label=frontend-ci" alt="frontend-ci"></a>
  <a href="https://github.com/yegamble/vidra-user/releases"><img src="https://img.shields.io/github/v/release/yegamble/vidra-user?label=release" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/yegamble/vidra-user" alt="License: AGPL-3.0"></a>
  <img src="https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs" alt="Next.js 16">
  <img src="https://img.shields.io/badge/React-19-087EA4?logo=react&logoColor=white" alt="React 19">
  <img src="https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white" alt="TypeScript strict">
  <img src="https://img.shields.io/badge/Tailwind-v4-06B6D4?logo=tailwindcss&logoColor=white" alt="Tailwind v4">
  <img src="https://img.shields.io/badge/Playwright-e2e-2EAD33?logo=playwright&logoColor=white" alt="Playwright">
</p>

The TypeScript **Next.js** frontend for **Vidra** — a clean-room, PeerTube-inspired
federated video platform you install yourself. This project (`vidra-user`) is the full
user-facing app: watch and browse, search, the creator studio, admin, playlists, direct
messages, live, settings, and moderation.

It consumes the HTTP API served by the sibling **`vidra-core`** Go backend at runtime; the
frontend ships no database of its own. The two repos are tied together by the **`vidra`**
meta-repo, which describes how to run the whole platform.

- Backend: https://github.com/yegamble/vidra-core
- Meta-repo: https://github.com/yegamble/vidra
- Brand & design: https://github.com/yegamble/vidra-branding

Stack: Next.js 16 (app router) · React 19 · strict TypeScript · Tailwind v4 · ESLint 10
(`no-console`) · Vitest · Playwright.

## The product surface

A bespoke, token-driven video UI — no component kit, no webfont download, first paint
in the platform's own face:

- **Watch**: a custom hls.js player with keyboard shortcuts, picture-in-picture and
  theatre mode, resume positions, captions and clickable timestamps.
- **Browse**: YouTube-ergonomic home with shelves and an admin-curated featured banner,
  trending, subscriptions, history and library.
- **Create**: a tabbed Studio — uploads with instant autostart and
  publish-after-transcode, channel management, per-channel federation protocol flags,
  collaborators.
- **Connect**: sign in with Bluesky or any ATProto PDS; direct messages with optional
  end-to-end encryption (Olm, via WASM).
- **First run**: one-time owner-claim at `/setup/claim` (token from the api boot log) gates all signup until redeemed; admin-curated featured banner on the home feed.
- **Everywhere**: installable PWA, embeds, RSS/oEmbed discovery, per-user sensitive-content
  policy with creator content warnings.

## Design system & accessibility

The UI implements the documented
[Vidra design system](https://github.com/yegamble/vidra-branding/blob/main/design-system/README.md):
Apple HIG foundations, semantic `light-dark()` tokens (no `dark:` variants, no hardcoded
hex), one accent, and a glass material reserved for the navigation layer. **WCAG 2.2 AA
is a hard gate** — axe runs in the mocked e2e suite and serious/critical findings fail
CI; emoji glyphs are banned by a lint (`npm run lint:icons`); accessible names are
asserted in tests so a restyle cannot silently rename a control.

## Prerequisites

| Need | Why |
|------|-----|
| Node.js 26+ + npm | Runtime and package manager (CI runs Node 26, image builds on `node:26-alpine`, `@types/node` ^26 — one number everywhere). Pinned in `package.json` `engines`, `.nvmrc` and `.node-version` — run `nvm use` to match. |
| `npx playwright install chromium` | Required before running any Playwright suite |
| Docker (optional) | For the production image or a local backend stack |
| A running `vidra-core` stack | Only for the backend-backed e2e suite |

## Quick start

```bash
cp .env.example .env.local   # set NEXT_PUBLIC_API_BASE_URL (default http://localhost:8080)
npm install
npm run dev                  # http://localhost:3000
```

## Scripts

| Script | What |
|--------|------|
| `npm run dev` | Next dev server on http://localhost:3000 |
| `npm run build` | `next build` (a `prebuild` hook auto-copies the olm wasm for E2EE) |
| `npm run start` | Serve the built standalone output |
| `npm run typecheck` | `tsc --noEmit` (strict) |
| `npm run lint` | ESLint (`no-console`; `lib/logger.ts` is the only exception) |
| `npm run lint:icons` | Bans emoji/glyph icons (`scripts/check-no-emoji.mjs`) |
| `npm run lint:unused` | Knip checks unused files, exports, types and dependencies |
| `npm run lint:workflows` | Actionlint, ShellCheck and zizmor (Go 1.27, uv and ShellCheck required) |
| `npm run quality` | Typecheck, ESLint, icon lint and Knip; no browser or backend required |
| `npm run hooks:install` | Install the pinned commit/push checks without overwriting unmanaged hooks |
| `npm run test` | Vitest unit/component tests |
| `npm run e2e` | Mocked Playwright suite — no backend needed |
| `npm run e2e:backed` | Backend-backed Playwright suite — requires a live `vidra-core` |
| `npm run codegen` | Regenerate `lib/api/generated.ts` from vidra-core's OpenAPI spec |
| `npm run analyze` | Opt-in bundle report to `.next/diagnostics/analyze` |
| `npm run generate:icons` | Regenerate PWA icon variants from the source SVG |
| `npm run design:shots` | Capture design-system screenshots for visual review |
| `npm run ci` | The canonical gate (see below) |

**`npm run ci` is the canonical gate** and runs:

```
quality && test && build && e2e
```

Knip includes unit and browser test entry points. A test import counts as use;
this gate does not prove that every tested component is mounted in production.
Its narrow exceptions document generated contract maps, design references,
the dynamically resolved codegen binary, and intentional duplicate aliases.

Install the pinned hook runner and repository commit/push checks:

```bash
npm run hooks:install
```

The installer preserves existing unmanaged hooks. Both hooks invoke the exact
Lefthook version in `lefthook.yml`, then run the quality and workflow checks;
pre-commit also checks staged whitespace. Install Go 1.27, uv and ShellCheck
alongside the Node dependencies before using these hooks.
CI enforces the same quality gate when local hooks are bypassed or absent.
Workflow checks also run independently in
`ci-guard`; run `npm run lint:workflows` when changing Actions or CI scripts.
Update Knip in `package.json` and `package-lock.json`; update workflow scanner
pins in `scripts/ci/workflow-lint.sh` across all three component repositories.
Keep the Lefthook install pin in `scripts/install-hooks.sh` and the command and
minimum in `lefthook.yml` in sync.

## Environment variables

Most app variables are read once in `lib/config.ts`. The logger reads `LOG_LEVEL`
in `lib/logger.ts` and Playwright reads the `E2E_*` variables in `playwright.config.ts`.
On each request, `proxy.ts` reads `PUBLIC_BASE_URL` and `InstanceCustomization`
reads `CUSTOM_JS_BEFORE_PAINT`. Never commit a real `.env` or any secret.

| Var | Scope | Meaning |
|-----|-------|---------|
| `NEXT_PUBLIC_API_BASE_URL` | build + browser | Dev/e2e override for the backend URL the browser calls, inlined at build time. Unset, a production build defaults to **same-origin relative URLs** (dev/test default `http://localhost:8080`) |
| `PUBLIC_API_BASE_URL` | runtime | Browser-facing API origin, served per page load via `/runtime-config.js` — repoint a running container without a rebuild. Empty = same-origin |
| `API_BASE_URL` | runtime, server only | Server-side fetch target (compose/service DNS, e.g. `http://api:8080`) |
| `INTERNAL_API_BASE_URL` | runtime, server only | Historical alias for `API_BASE_URL` (wins when both are set); falls back to the public URL |
| `CUSTOM_JS_BEFORE_PAINT` | runtime, server only | Set to `true` to run the instance's custom JavaScript before the app shell is parsed. This lets a small script reserve layout space, but a slow script delays page display. Wait for `DOMContentLoaded` before accessing page content. The script stays deferred by default and is omitted while the age gate is pending. |
| `PUBLIC_BASE_URL` | runtime, server only | The **site** origin — a different thing from the API origins above. Its scheme decides whether `proxy.ts` emits `Strict-Transport-Security`: https, unset, or unparseable emit (fail-secure); an explicit `http://` origin (the deliberate plain-http deployment mode) suppresses it |
| `CSP_REPORT_ONLY` | runtime, server only | `true` sends the per-request Content-Security-Policy (`proxy.ts`) as `-Report-Only` instead of enforcing it — the recovery switch when admin custom JS breaks under the enforced policy, no rebuild needed. Violations log as `csp violation` either way. Default: enforce |
| `CSP_ALLOW_EVAL` | runtime, server only | `true` adds `'unsafe-eval'` to the enforced policy's `script-src`, for third-party tags loaded by admin custom JS that unpack themselves with `eval()` (many ad tags). The rest of the policy stays enforced. Default: off |
| `CSP_FRAME_SRC` | runtime, server only | Space-separated https sources that frames may load from besides this site, e.g. `https:` (any https site) or `https://ads.example`. Adds `frame-src 'self' …`; anything that is not an https scheme or host source is ignored. Does not change who may frame *this* site (`frame-ancestors`). Default: none, so only same-site frames load |
| `CSP_ALLOW_INLINE_EVENT_HANDLERS` | runtime, server only | `true` adds `script-src-attr 'unsafe-inline'`, letting inline `on…="…"` attributes in injected markup run. The costliest of the three: it reopens the HTML-injection path the nonce policy closes, so turn it on only for a tag measured to need it. Default: off |
| `LOG_LEVEL` | server | `debug \| info \| warn \| error` (default `info`) |
| `OTEL_ENABLED` | server | `true` registers the OTel SDK and injects W3C `traceparent` on server-side calls |
| `OTEL_SERVICE_NAME` | server | OTel service identity (default `vidra-user`) |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | server | OTLP exporter target |
| `OTEL_EXPORTER_OTLP_PROTOCOL` | server | OTLP protocol (e.g. `http/protobuf`) |
| `E2E_PORT` | test | Playwright app port, default `3000`. **Set it when 3000 is taken** — `reuseExistingServer` is deliberately false, so an occupied port fails loudly |
| `E2E_API_URL` | test | Points the backed suite's server reads at a real `vidra-core` |

## Testing

Three layers:

- **Unit / component** — `npm run test` runs Vitest against the `*.test.ts(x)` files
  colocated in `lib/`, `components/`, and `app/`.
- **Mocked e2e** — `npm run e2e` runs the Playwright `chromium` project over `e2e/`
  (97 specs). Every network call is intercepted; **no backend is required**. This is the
  suite `npm run ci` runs.
- **Backend-backed e2e** — `npm run e2e:backed` runs the `backend-backed` project over
  `e2e-backed/` (75 specs). It needs a live `vidra-core` stack and an app built against
  it, and seeds a deterministic admin via a `backed-setup` project (`admin.setup.ts`). See
  `.ralph/AGENT.md` for the full recipe.

Accessibility is asserted with `@axe-core/playwright` in the mocked suite (`e2e/a11y.spec.ts`
and `e2e/search-discovery.spec.ts`).

## The API contract

`vidra-core/api/openapi.yaml` is the single source of truth. `npm run codegen` regenerates
`lib/api/generated.ts` from it (resolution: `$OPENAPI_PATH`, else the sibling `../vidra-core`
checkout). `lib/api/types.ts` is **derived from `generated.ts` — never hand-edit shapes there**;
change the spec in vidra-core, re-run `npm run codegen`, and commit the refreshed `generated.ts`.

`contract-ci` guards twice: `scripts/check-contract.mjs` asserts every `/api/` path the
frontend calls exists in the spec, and a freshness step fails if `generated.ts` is stale
against the spec.

The typed client lives in `lib/api/` (`endpoints.ts`, `client.ts`, plus SSE and
resumable-upload helpers).

## Project structure

```
app/            # 20+ route groups: videos (watch), search, studio, admin, playlists,
                #   messages, live, settings, moderation, channels, library, trending, setup/claim…
components/     # UI: app-shell, video cards/feed, player, auth, ui/* primitives
lib/            # api/  — typed client + OpenAPI contract (generated.ts, types.ts)
                # config.ts — typed env
                # logger.ts — the ONLY place raw console.* is allowed
                # owner-claim.ts — first-run gate helpers
e2e/            # mocked Playwright specs (94, network intercepted, no backend)
e2e-backed/     # backend-backed Playwright specs (71, real vidra-core + Postgres)
scripts/        # codegen, contract check, icon lint, olm-wasm copy
.ralph/         # agent instructions + specs (design-system, frontend-architecture, testing)
```

## Docker

Multi-stage build on Next's standalone output. The image is **generic**: the API origin is
runtime configuration, so one image serves any domain:

```bash
docker build -t vidra-user .
# Single-origin (Caddy path-routes /api/* to vidra-core): browser calls stay relative.
docker run --rm -p 3000:3000 -e API_BASE_URL=http://api:8080 vidra-user
# Cross-origin: repoint the browser too, no rebuild.
docker run --rm -p 3000:3000 -e API_BASE_URL=http://api:8080 \
  -e PUBLIC_API_BASE_URL=https://api.example.com vidra-user
```

`--build-arg NEXT_PUBLIC_API_BASE_URL=…` still bakes a fixed origin for special builds. The
runtime image runs `node server.js` as a non-root user on port 3000. Releases publish the
generic GHCR image via `publish-container`.

## CI

- **frontend-ci** — runs `npm run ci`.
- **contract-ci** — path check + `generated.ts` codegen-freshness against vidra-core's spec.
- **frontend-e2e-backed** — spins up a `vidra-core` stack and runs the backed suite.
- **ci-guard** — repository CI guardrail.
- **publish-container** — builds and pushes the GHCR image on release.

## License

vidra-user is free software licensed under the [GNU Affero General Public License v3.0](LICENSE).
# Google Analytics 4

Google Analytics is optional and disabled by default. In **Admin → Configuration
→ General → Analytics**, enter your GA4 web stream's `G-…` Measurement ID and
enable Google Analytics. No API secret is needed. By default
(`analytics_google_consent_required` on, "Require visitor consent" in the same
section) visitors must accept the analytics preference before the Google tag
loads. If an admin turns that setting off, no banner is shown and visitors are
measured without being asked; the operator is then responsible for whether that
is lawful where their visitors are (EU/UK ePrivacy/GDPR generally require
consent). Do-Not-Track and Global Privacy Control are honoured either way, and
a visitor who has already made a choice can change it using **Analytics
preferences** on supported browsing pages. This browser-local choice is
separate from account history and creator statistics.

**Turn off Enhanced Measurement in the GA4 web stream before enabling this
integration.** The application sends manual pageviews; automatic page/history,
search, form and video events can duplicate counts or collect URL/content data.
Do not add a second GA tag through custom JavaScript or Tag Manager.

Pageviews use fixed categories (for example `/videos`), static titles and an
empty referrer. Queries, hashes, video IDs, handles and actual page titles are
omitted. Account, authentication, messaging, admin, studio, moderation, embeds
and unknown routes are excluded. Category counts include video pages regardless
of video visibility. GA can still collect normal session/device information
after consent. Google code runs in the page; these controls are not isolation
from third-party JavaScript. Ad personalization and Google signals are disabled.


### Diagnosing in-stream delivery

Listen for `vidra:vast` on the window. Its detail has only placement (`pre`, `mid`, `post`), surface (`watch`, `embed`) and stage. A consent manager can synchronously cancel `vidra:vast-policy` with `preventDefault()` before the cooldown read and ad request.

On eligible watch pages, the existing analytics integration sends `vast_<placement>_<stage>` using sanitized page fields. Embed diagnostics stay local. Compare event counts within the same placement, period and analytics cohort.

- An empty or failed mid-roll request starts a five-minute delay for that player and video. Later slots inside the delay count as `retry_delay` and pass without pausing, including on seeks. The shared playback cooldown and other placements are unaffected.
- Each non-cancelled request records the time spent resolving the tag and wrappers as `wait_lt_250ms`, `wait_250_999ms`, `wait_1000_2999ms` or `wait_ge_3s`. These timings exclude ad media startup.
- Compare `opportunity` with `cooldown`, `hidden`, `policy` and `request`. Short videos report `too_short` outside the mid-roll opportunity count.
- Compare `request` with `playable`, `no_fill`, `tag_error`, `tag_timeout`, `invalid_vast`, `wrapper_exhausted` and `cancelled`.
  - `tag_error` also emits one of `tag_bad_url`, `tag_fetch_failed`, `tag_http_4xx`, `tag_http_5xx`, `tag_http_other`, `tag_body_failed` or `tag_internal`. A fetch rejection alone cannot identify a blocker.
  - `invalid_vast` also emits one of `xml_oversize`, `xml_empty`, `xml_unsafe`, `xml_malformed`, `xml_not_vast`, `invalid_wrapper`, `unsupported_creative`, `invalid_duration` or `no_compatible_media`. Count each detail within its parent total.
- Compare `playable` with `ad_playing`, then `impression_attempt` and `impression_missing`. A transport rejection can also emit `impression_error`. Only provider reporting establishes credit.
- `resume` and `resume_error` cover content handoffs after requests, including empty responses. Recovery and playback signals can overlap.

- `handoff` starts when a requested pre-roll or mid-roll releases content with play intent. Count one of `frame_5s`, `no_frame_5s`, `handoff_paused` or `handoff_left` per observed handoff. A first frame after five seconds also counts as `frame_late` until observation expires at 30 seconds. Browsers without a frame callback use the content element’s `playing` event as a proxy.
- Initial play rejections emit `resume_aborted`, `resume_blocked` or `resume_other` alongside `resume_error`. Only an interrupted play with a subsequent source load can trigger a single automatic retry. Compare `retry_auto` and `retry_manual` with `recovered_auto` and `recovered_manual` to measure returns to playback. A manual retry can follow an automatic one.
