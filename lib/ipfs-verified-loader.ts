// hls.js loaders that read playlists and segments by content address from the
// site's OWN /ipfs/ gateway through @helia/verified-fetch, which hash-checks
// every block. Dark: nothing hands these to hls.js yet. The engine relies on:
// - the libraries arrive only by the dynamic imports below, on the first load;
// - the node is an HTTP-only Helia built here, so no libp2p node, bitswap,
//   peer dialling or listening exists at all. Its only gateway is the page's
//   own origin, with no delegated routers and a DNS resolver that refuses, so
//   it cannot contact a third party. This holds by construction, not because
//   the library's defaults happen to merge that way (createVerifiedFetch
//   without a Helia starts libp2p + bitswap with whatever options it is given);
// - every refusal, verification failure, non-OK result, short range or timeout
//   reaches onError/onTimeout, never onSuccess, so hls.js can fall back to
//   authoritative HLS. No internal retries: fall back fast instead.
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

// CIDv1 base32, the only form the reference node emits.
const IPFS_PATH = /^\/ipfs\/(b[a-z2-7]{58})(\/[^?#]*)?$/;

let library: { origin: string; vf: Promise<VerifiedFetch> } | null = null;

async function startNode(origin: string): Promise<VerifiedFetch> {
  const [{ createHeliaLight }, { withHTTP }, { dns }, { createVerifiedFetchWithHelia }] = await Promise.all([
    import("helia/light"),
    import("@helia/http"),
    import("@multiformats/dns"),
    import("@helia/verified-fetch"),
  ]);
  const refuse = async (domain: string): Promise<never> => {
    throw new Error(`DNS lookups are disabled (${domain})`);
  };
  const helia = withHTTP(createHeliaLight({ dns: dns({ resolvers: { ".": refuse } }) }), {
    delegatedRouters: [],
    recursiveGateways: [origin],
    // The page's own origin: a plain-http or private-address dev origin must
    // not be filtered out, which would leave no gateway at all.
    allowInsecure: origin.startsWith("http:"),
    allowLocal: true,
  });
  // helia 7.2.0 hangs in findProviders when no non-fallback router exists: its
  // idle signal fires only as a router finishes, so with none it never reaches
  // the fallback router that yields our gateway. This router finds nothing and
  // finishes at once. Remove it only with a test against the real library.
  helia.addRouter({ name: "no-delegated-routing", async *findProviders() {} });
  await helia.start();
  return createVerifiedFetchWithHelia(helia);
}

// One node per page; a failed start is forgotten so a later load retries.
function verifiedFetchFor(origin: string): Promise<VerifiedFetch> {
  if (library?.origin !== origin) {
    const vf = startNode(origin);
    vf.catch(() => {
      if (library?.vf === vf) library = null;
    });
    library = { origin, vf };
  }
  return library.vf;
}

// Shuts the node down; the next load starts a fresh one.
async function stopNode(): Promise<void> {
  const current = library;
  library = null;
  const vf = await current?.vf.catch(() => null);
  await vf?.stop();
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

class VerifiedLoader<T extends LoaderContext> implements Loader<T> {
  context: T | null = null;
  stats: LoaderStats = {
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
  private callbacks: LoaderCallbacks<T> | null = null;
  private controller = new AbortController();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private done = false;

  constructor(private readonly origin: string) {}

  load(context: T, config: LoaderConfiguration, callbacks: LoaderCallbacks<T>): void {
    if (this.stats.loading.start) throw new Error("Loader can only be used once.");
    this.context = context;
    this.callbacks = callbacks;
    const s = this.stats;
    s.loading.start = performance.now();
    const { maxTimeToFirstByteMs: ttfb, maxLoadTimeMs } = config.loadPolicy;
    this.arm(Number.isFinite(ttfb) && ttfb > 0 ? ttfb : maxLoadTimeMs);

    const target = toIpfsUrl(context.url, this.origin);
    if (!target) {
      // Deferred, like a network error: hls.js expects no callback inside load().
      queueMicrotask(() => this.fail(0, `not a same-origin /ipfs/ URL: ${context.url}`));
      return;
    }
    const { rangeStart = 0, rangeEnd } = context;
    const headers = new Headers(context.headers);
    if (rangeEnd) headers.set("Range", `bytes=${rangeStart}-${rangeEnd - 1}`);

    verifiedFetchFor(this.origin)
      .then((vf) => vf(target, { headers, signal: this.controller.signal }))
      .then(async (res) => {
        if (this.done) return;
        // The response head is the first byte: from here the whole-load budget
        // applies, less what the first byte spent (as hls.js's own loaders do).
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
    if (this.settle(true)) this.callbacks?.onAbort?.(this.stats, this.context as T, null);
  }

  destroy(): void {
    this.settle(true);
    this.callbacks = null;
    this.context = null;
  }

  private arm(ms: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (this.settle(true)) this.callbacks?.onTimeout(this.stats, this.context as T, null);
    }, Math.max(0, ms));
  }

  // Ends the load exactly once, cancelling the fetch unless it completed;
  // false if it had already ended.
  private settle(aborted: boolean, completed = false): boolean {
    if (this.done) return false;
    this.done = true;
    clearTimeout(this.timer);
    this.stats.aborted = aborted;
    if (!completed) this.controller.abort();
    return true;
  }

  private succeed(data: ArrayBuffer, code: number): void {
    if (!this.settle(false, true)) return;
    const ctx = this.context as T;
    const s = this.stats;
    s.loading.end = Math.max(performance.now(), s.loading.first);
    s.loaded = s.total = data.byteLength;
    s.bwEstimate = (s.total * 8000) / Math.max(1, s.loading.end - s.loading.first);
    const payload = ctx.responseType === "text" ? new TextDecoder().decode(data) : data;
    this.callbacks?.onSuccess({ url: ctx.url, data: payload, code }, s, ctx, null);
  }

  private fail(code: number, text: string): void {
    if (this.settle(false)) this.callbacks?.onError({ code, text }, this.context as T, null, this.stats);
  }
}

/**
 * Loader classes for `new Hls({ fLoader, pLoader })`. `origin` is the page's
 * own origin (`window.location.origin`) and must be a bare origin. `stop()`
 * shuts the shared node down (call it when verified playback ends); loads in
 * flight then fail and fall back.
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
  return { fLoader: FragmentLoader, pLoader: PlaylistLoader, stop: stopNode };
}
