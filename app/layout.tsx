import type { Metadata, Viewport } from "next";
import { cookies, headers } from "next/headers";
import Script from "next/script";
import "./globals.css";

import { AgeGate } from "@/components/AgeGate";
import { AuthProvider } from "@/components/auth/AuthProvider";
import { ContentPreferencesBootstrap } from "@/components/auth/ContentPreferencesBootstrap";
import { PlayerSettingsBootstrap } from "@/components/auth/PlayerSettingsBootstrap";
import { SecureMessagingBootstrap } from "@/components/auth/SecureMessagingBootstrap";
import { BottomTabBar } from "@/components/BottomTabBar";
import { Header } from "@/components/Header";
import { I18nProvider } from "@/components/I18nProvider";
import { InstanceAdsProvider } from "@/components/InstanceAdsProvider";
import { InstanceBanner } from "@/components/InstanceBanner";
import { InstanceAnalytics } from "@/components/InstanceAnalytics";
import { InstanceCustomization, instanceCustomScriptHash } from "@/components/InstanceCustomization";
import { StaffDocumentBoundary } from "@/components/StaffDocumentBoundary";
import { SitePageMenu } from "@/components/SitePageMenu";
import { getSitePageMenu } from "@/lib/site-pages.server";
import { Sidebar } from "@/components/Sidebar";
import { SoftwareBrandProvider } from "@/components/SoftwareBrandProvider";
import { ToastProvider } from "@/components/ui";
import { AGE_GATE_COOKIE, ageGateMinimum, ageGatePending } from "@/lib/age-gate";
import { getI18n } from "@/lib/i18n/locale.server";
import { getInstanceConfig } from "@/lib/instance-config.server";
import { IpfsPlaybackSeed } from "@/lib/instance-features";
import { buildRootMetadata } from "@/lib/layout-metadata";
import { hideSoftwareName } from "@/lib/software-brand";
import { buildThemeBootstrapScript } from "@/lib/theme-bootstrap";

// Config-parity W2: this layout is a fixed set of extension SEAMS wired to the
// server-side instance-config snapshot (lib/instance-config.server.ts, null
// when the backend is unreachable — every seam then falls back to today's
// hardcoded behavior). Later waves extend the seam modules; edits to this file
// are limited to wiring a new seam consumer's props (one sanctioned case: W4
// Header branding, a2965c6):
//   - metadata        → lib/layout-metadata.ts (W4 branding/social)
//   - banner slot     → components/InstanceBanner.tsx (W3 broadcast)
//   - header branding → components/Header.tsx (W4 logos + hide_instance_name)
//   - theme bootstrap → lib/theme-bootstrap.ts (W5 default_theme)
//   - CSS/JS inject   → components/InstanceCustomization.tsx (W6 documents)
//   - software brand  → components/SoftwareBrandProvider.tsx (white-label:
//                       branding.hide_software_name, lib/software-brand.ts)
//   - locale          → lib/i18n/locale.server.ts → <html lang dir> +
//                       components/I18nProvider.tsx (per-request locale)
//   - age gate        → lib/age-gate.ts + components/AgeGate.tsx: while a
//                       visitor has not confirmed the minimum age, the page,
//                       the custom script, ads and analytics are held back

// EVERY PAGE UNDER THIS LAYOUT RENDERS PER REQUEST.
//
// `next build` has no backend to ask, so a build-time prerender resolves the
// instance snapshot to null and bakes the FALLBACK identity into HTML: measured
// on this tree before this line, 56 prerendered page documents, 55 of them
// carrying `<title>Vidra</title>` and the software wordmark in the header. Each
// was an ISR entry with a 60s revalidate, i.e. stale-while-revalidate: the FIRST
// response to each path after every deploy or container start served the baked
// copy, and only then re-rendered. For a white-label switch that is one leaked
// response per path per deploy — and the identical bug for an operator who
// simply RENAMES their instance, which is why this is not a white-label special
// case but the seam's own correctness.
//
// The snapshot read stays cheap: getInstanceConfig() passes an explicit
// `next: { revalidate: 60 }` (INSTANCE_CONFIG_REVALIDATE_SECONDS), and an
// explicit per-fetch cache option is not overridden by this flag — so this is
// about one backend read a minute, not one per request. Verified by counting
// requests against a stub API (see the PR description).
export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  return buildRootMetadata(await getInstanceConfig());
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // Extend under the home indicator so the bottom tab bar can own the
  // safe-area inset (it pads itself with env(safe-area-inset-bottom)).
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#0a0a0a" },
  ],
};

// Typography is the Apple-HIG system stack (see --font-sans in globals.css):
// SF Pro on Apple platforms, the native UI face elsewhere — no webfont
// download. suppressHydrationWarning is element-local: the html flag covers the
// data-theme attribute the bootstrap script may set before React hydrates, while
// the body flag covers attributes browser extensions may inject before hydration.
export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const [instance, pageMenu] = await Promise.all([getInstanceConfig(), getSitePageMenu()]);
  // Per-request CSP nonce from proxy.ts; the enforced policy runs no script
  // without it. Next stamps its own scripts; these are the ones we emit.
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const { locale, dir, messages, t } = await getI18n();
  const ageGate = ageGatePending(instance, (await cookies()).get(AGE_GATE_COOKIE)?.value);
  const publicPageSlugs = (process.env.AGE_GATE_PUBLIC_PAGE_SLUGS ?? "")
    .split(",").map(slug => slug.trim()).filter(Boolean);
  return (
    <html lang={locale} dir={dir} className="h-full antialiased" suppressHydrationWarning>
      <body className="min-h-full flex flex-col" suppressHydrationWarning>
        {/* Runtime browser config (app/runtime-config.js/route.ts): tells the
            client bundle which API origin to call ("" = same-origin) from the
            RUNNING server's env, so one image serves any domain. It must be
            beforeInteractive — lib/config.ts reads the injected global at
            module-evaluation time, before any app chunk runs. */}
        <Script src="/runtime-config.js" strategy="beforeInteractive" nonce={nonce} />
        {/* Apply the stored theme preference (or, failing that, the instance
            default from the SSR snapshot) before first paint — no flash. */}
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{
            __html: buildThemeBootstrapScript(instance?.defaults?.theme),
          }}
        />
        <InstanceCustomization instance={instance} nonce={nonce} scripts={!ageGate} />
        <a href="#main-content" className="skip-link">
          {t("a11y.skipToContent")}
        </a>
        <StaffDocumentBoundary isolateScripts={!ageGate && Boolean(instanceCustomScriptHash(instance))}>
          {/* Three providers, one indent: all are context with no markup. */}
          <I18nProvider locale={locale} messages={messages}><SoftwareBrandProvider hidden={hideSoftwareName(instance)}><InstanceAdsProvider ads={ageGate ? null : instance ? instance.ads ?? null : undefined}>
            <IpfsPlaybackSeed value={instance?.ipfs_playback}><AuthProvider>
              <SecureMessagingBootstrap />
              <PlayerSettingsBootstrap />
              <ContentPreferencesBootstrap />
              <ToastProvider>
                <Header instance={instance} />
                <div className="flex w-full flex-1">
                  {/* A visitor still at the age gate can open only the public
                      pages; a menu link that bounced back to the gate would be
                      a dead end. */}
                  <Sidebar sitePages={ageGate ? pageMenu.filter((page) => publicPageSlugs.includes(page.slug)) : pageMenu} />
                  {/* overflow-x-clip: the watch page's ambient glow deliberately
                      bleeds past the player (components/watch/AmbientGlow.tsx), and
                      this column is where that bleed is absorbed so the document
                      never scrolls sideways (e2e/responsive.spec.ts). CLIP, not
                      hidden: `hidden` would make this a scroll container, which
                      breaks sticky descendants and scroll-into-view on focus. */}
                  <div
                    id="main-content"
                    tabIndex={-1}
                    className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-clip focus:outline-none"
                  >
                    <InstanceBanner instance={instance} nonce={nonce} />
                    {ageGate ? null : (
                      <InstanceAnalytics analytics={instance ? instance.analytics ?? null : undefined} nonce={nonce ?? ""} />
                    )}
                    <AgeGate pending={ageGate} minimumAge={ageGateMinimum(instance)} publicPageSlugs={publicPageSlugs}>
                      {children}
                      <SitePageMenu pages={pageMenu} />
                    </AgeGate>
                  </div>
                </div>
                <BottomTabBar />
              </ToastProvider>
            </AuthProvider></IpfsPlaybackSeed>
          </InstanceAdsProvider></SoftwareBrandProvider></I18nProvider>
        </StaffDocumentBoundary>
      </body>
    </html>
  );
}
