import type { NextConfig } from "next";

import { SECURITY_HEADERS } from "./lib/security-headers";

const nextConfig: NextConfig = {
  // Emit a self-contained production server (.next/standalone) so the Docker
  // image can run `node server.js` with a pruned node_modules. See Dockerfile.
  // `next start` still works (it warns that standalone output exists) — the
  // Playwright webServer keeps using it outside Docker.
  output: "standalone",
  poweredByHeader: false,
  // The verified-IPFS stack runs only in the browser (lib/ipfs-verified-loader,
  // imported from an effect). Bundled for the server render, its node variants
  // reach libp2p's WebRTC transport and the node-datachannel native addon,
  // which Turbopack cannot place. Left external, the server never loads it.
  serverExternalPackages: ["@helia/verified-fetch", "@helia/http", "helia", "@multiformats/dns"],
  async redirects() {
    return [
      // Creator stats moved into the Studio Analytics tab; keep old links working.
      // A framework-level redirect fires before the (auth-gated) studio layout, so
      // it works for anonymous and signed-in visitors alike.
      {
        source: "/studio/stats",
        destination: "/studio/analytics",
        permanent: true,
      },
      // PeerTube's /c/{channel} and /a/{account}. `[^@/]+` leaves sub-paths and name@host
      // (a possibly REMOTE actor; a static rule cannot compare the host to ours) unmatched, so it 404s rather than landing on a
      // local namesake. (/video-channels and /accounts never reach this app:
      // the proxy sends them to vidra-core.)
      { source: "/c/:handle([^@/]+)", destination: "/channels/:handle", permanent: false },
      { source: "/a/:name([^@/]+)", destination: "/users/:name", permanent: false },
      // The canonical channel page already opens on its Videos tab.
      { source: "/c/:handle([^@/]+)/videos", destination: "/channels/:handle", permanent: false },
      { source: "/channels/:handle([^@/]+)/videos", destination: "/channels/:handle", permanent: false },
      // NOTE: /videos/watch/:id is NOT handled here any more. It moved to
      // app/videos/watch/[id]/route.ts, because a static rewrite cannot do what
      // that path now needs: the uuid in it may be this instance's own id OR the
      // SOURCE uuid of a video imported from PeerTube, and only a backend lookup
      // can tell them apart. Rewriting blindly to /videos/:id was right for the
      // first and 404'd every one of the second.
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [...SECURITY_HEADERS],
      },
    ];
  },
};

export default nextConfig;
