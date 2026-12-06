// hls.js loaders that read playlists and segments by content address from the
// site's OWN /ipfs/ gateway through @helia/verified-fetch, which hash-checks
// every block before handing bytes over. Dark code: nothing passes these to
// hls.js yet; the engine seam that does (behind the viewer's opt-in) is a
// later change.
//
// What the engine relies on:
// - the library is reached only by the dynamic import below, on the first
//   load, so it never enters the initial bundle;
// - it is configured with the page's own origin as the only gateway, no
//   delegated routers and a DNS resolver that refuses, so it cannot contact a
//   third party (no default trustless gateway, no delegated router, no DoH);
// - any refusal, verification failure, non-OK result or timeout reaches
//   onError/onTimeout — never onSuccess — so hls.js can fall back to ordinary
//   HLS. A short range is an error too: bytes we cannot account for are not
//   accepted;
// - no internal retries: a verified read that failed once should fall back
//   fast, not spend the retry budget of the authoritative route.
import type { VerifiedFetch } from "@helia/verified-fetch";
import type {
  FragmentLoaderContext,
  Loader,
  LoaderCallbacks,
  LoaderConfiguration,
  LoaderContext,
  LoaderStats,
  PlaylistLoaderContext,
} from "hls.js";

// CIDv1, base32 — the only form the reference node emits.
const IPFS_PATH = /^\/ipfs\/(b[a-z2-7]{58})(\/[^?#]*)?$/;

let library: { origin: string; vf: Promise<VerifiedFetch> } | null = null;

// One verified-fetch per page. A failed start is forgotten so a later load can
// try again.
function verifiedFetchFor(origin: string): Promise<VerifiedFetch> {
  if (library?.origin !== origin) {
    const vf = import("@helia/verified-fetch").then(({ createVerifiedFetch }) =>
      createVerifiedFetch({
        gateways: [origin],
        routers: [],
        dnsResolvers: [
          async (domain: string) => {
            throw new Error(`DNS lookups are disabled (${domain})`);
          },
        ],
        // The origin is the page's own; a plain-http or private-address dev
        // origin must not be filtered out, leaving no gateway at all.
        allowInsecure: origin.startsWith("http:"),
        allowLocal: true,
      }),
    );
    vf.catch(() => {
      if (library?.vf === vf) library = null;
    });
    library = { origin, vf };
  }
  return library.vf;
}

// https://<origin>/ipfs/<cid>/<path> → ipfs://<cid>/<path>, or null.
function toIpfsUrl(url: string, origin: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.origin !== origin || u.search !== "" || u.hash !== "") return null;
  const m = IPFS_PATH.exec(u.pathname);
  return m ? `ipfs://${m[1]}${m[2] ?? ""}` : null;
}

function newStats(): LoaderStats {
  return {
    aborted: false,
    loaded: 0,
    retry: 0,
    total: 0,
    chunkCount: 0,
    bwEstimate: 0,
    loading: { start: 0, first: 0, end: 0 },
    parsing: { start: 0, end: 0 },
    buffering: { start: 0, first: 0, end: 0 },
  };
}

class VerifiedLoader<T extends LoaderContext> implements Loader<T> {
  context: T | null = null;
  stats: LoaderStats = newStats();
  private callbacks: LoaderCallbacks<T> | null = null;
  private controller: AbortController | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private done = false;

  constructor(private readonly origin: string) {}

  load(context: T, config: LoaderConfiguration, callbacks: LoaderCallbacks<T>): void {
    if (this.stats.loading.start) throw new Error("Loader can only be used once.");
    this.context = context;
    this.callbacks = callbacks;
    this.stats.loading.start = performance.now();
    const controller = (this.controller = new AbortController());
    const { maxTimeToFirstByteMs, maxLoadTimeMs } = config.loadPolicy;
    this.arm(Number.isFinite(maxTimeToFirstByteMs) && maxTimeToFirstByteMs > 0 ? maxTimeToFirstByteMs : maxLoadTimeMs);

    const target = toIpfsUrl(context.url, this.origin);
    if (!target) {
      // Deferred like a network error: hls.js does not expect a callback from
      // inside load().
      queueMicrotask(() => this.fail(0, `not a same-origin /ipfs/ URL: ${context.url}`));
      return;
    }
    const { rangeStart = 0, rangeEnd } = context;
    const headers = new Headers(context.headers);
    if (rangeEnd) headers.set("Range", `bytes=${rangeStart}-${rangeEnd - 1}`);

    verifiedFetchFor(this.origin)
      .then((vf) => vf(target, { headers, signal: controller.signal }))
      .then(async (res) => {
        if (this.done) return;
        // The response head is the first byte: from here the whole-load budget
        // applies, less what the first byte already spent (as hls.js's own
        // loaders do).
        const s = this.stats;
        s.loading.first = Math.max(performance.now(), s.loading.start);
        this.arm(maxLoadTimeMs - (s.loading.first - s.loading.start));
        if (!res.ok) return this.fail(res.status, res.statusText || `HTTP ${res.status}`);
        let bytes = await res.arrayBuffer();
        if (rangeEnd && res.status !== 206) bytes = bytes.slice(rangeStart, rangeEnd);
        if (rangeEnd && bytes.byteLength !== rangeEnd - rangeStart) {
          return this.fail(res.status, `range ${rangeStart}-${rangeEnd - 1} returned ${bytes.byteLength} bytes`);
        }
        this.succeed(bytes, res.status);
      })
      .catch((err: unknown) => this.fail(0, err instanceof Error ? err.message : String(err)));
  }

  abort(): void {
    if (this.done) return;
    this.stop();
    this.callbacks?.onAbort?.(this.stats, this.context as T, null);
  }

  destroy(): void {
    if (!this.done) this.stop();
    this.callbacks = null;
    this.context = null;
  }

  private arm(ms: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (this.done) return;
      this.stop();
      this.callbacks?.onTimeout(this.stats, this.context as T, null);
    }, Math.max(0, ms));
  }

  // Settles the load with no further callback and cancels the fetch.
  private stop(): void {
    this.finish();
    this.stats.aborted = true;
    this.controller?.abort();
  }

  private finish(): void {
    this.done = true;
    clearTimeout(this.timer);
  }

  private succeed(data: ArrayBuffer, code: number): void {
    if (this.done) return;
    this.finish();
    const ctx = this.context as T;
    const s = this.stats;
    s.loading.end = Math.max(performance.now(), s.loading.first);
    s.loaded = s.total = data.byteLength;
    s.bwEstimate = (s.total * 8000) / Math.max(1, s.loading.end - s.loading.first);
    const payload = ctx.responseType === "text" ? new TextDecoder().decode(data) : data;
    this.callbacks?.onSuccess({ url: ctx.url, data: payload, code }, s, ctx, null);
  }

  private fail(code: number, text: string): void {
    if (this.done) return;
    this.finish();
    this.controller?.abort();
    this.callbacks?.onError({ code, text }, this.context as T, null, this.stats);
  }
}

/**
 * Loader classes for `new Hls({ fLoader, pLoader })`. `origin` is the page's
 * own origin (`window.location.origin`) and must be a bare origin.
 */
export function makeVerifiedLoaders({ origin }: { origin: string }) {
  if (new URL(origin).origin !== origin) throw new Error(`not a bare origin: ${origin}`);
  class FragmentLoader extends VerifiedLoader<FragmentLoaderContext> {
    constructor() {
      super(origin);
    }
  }
  class PlaylistLoader extends VerifiedLoader<PlaylistLoaderContext> {
    constructor() {
      super(origin);
    }
  }
  return { fLoader: FragmentLoader, pLoader: PlaylistLoader };
}
