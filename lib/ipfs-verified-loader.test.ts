import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import type { LoaderCallbacks, LoaderConfiguration, LoaderContext } from "hls.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The library is mocked: these tests pin the loader's contract with hls.js and
// the configuration it hands verified-fetch. They are NOT evidence that the
// real library verifies blocks against a real Kubo gateway.
const createVerifiedFetch = vi.fn();
vi.mock("@helia/verified-fetch", () => ({ createVerifiedFetch }));

const ORIGIN = "https://video.example.com";
const CID = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";
const SEG_URL = `${ORIGIN}/ipfs/${CID}/720p/seg-1.m4s`;

type Ctx = LoaderContext;

async function freshLoaders() {
  vi.resetModules();
  const mod = await import("./ipfs-verified-loader");
  return mod.makeVerifiedLoaders({ origin: ORIGIN });
}

function config(ttfb = 1000, total = 5000): LoaderConfiguration {
  return {
    loadPolicy: { maxTimeToFirstByteMs: ttfb, maxLoadTimeMs: total, timeoutRetry: null, errorRetry: null },
    maxRetry: 0,
    timeout: 0,
    retryDelay: 0,
    maxRetryDelay: 0,
  };
}

function callbacks() {
  return {
    onSuccess: vi.fn(),
    onError: vi.fn(),
    onTimeout: vi.fn(),
    onAbort: vi.fn(),
  } satisfies LoaderCallbacks<Ctx>;
}

function ctx(url: string, extra: Partial<Ctx> = {}): never {
  return { url, responseType: "arraybuffer", type: "manifest", ...extra } as never;
}

// Resolves once every pending microtask/promise chain has run.
const settle = () => new Promise((r) => setTimeout(r, 0));

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn();
  createVerifiedFetch.mockReset();
  createVerifiedFetch.mockResolvedValue(fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("makeVerifiedLoaders", () => {
  it("does not start the library until the first load", async () => {
    await freshLoaders();
    expect(createVerifiedFetch).not.toHaveBeenCalled();
  });

  it("configures only the site's own gateway, no routers, and refuses DNS", async () => {
    const { fLoader, pLoader } = await freshLoaders();
    fetchMock.mockResolvedValue(new Response("#EXTM3U\n"));
    const cb = callbacks();
    new pLoader().load(ctx(`${ORIGIN}/ipfs/${CID}/master.m3u8`, { responseType: "text" }), config(), cb);
    new fLoader().load(ctx(SEG_URL), config(), callbacks());
    await settle();

    expect(createVerifiedFetch).toHaveBeenCalledTimes(1);
    const init = createVerifiedFetch.mock.calls[0][0];
    expect(init.gateways).toEqual([ORIGIN]);
    expect(init.routers).toEqual([]);
    expect(init.dnsResolvers).toHaveLength(1);
    await expect(init.dnsResolvers[0]("example.org")).rejects.toThrow();
    expect(fetchMock.mock.calls[0][0]).toBe(`ipfs://${CID}/master.m3u8`);
    expect(cb.onSuccess).toHaveBeenCalledTimes(1);
    expect(cb.onSuccess.mock.calls[0][0].data).toBe("#EXTM3U\n");
  });

  it("rejects an origin that is not a bare origin", async () => {
    vi.resetModules();
    const { makeVerifiedLoaders } = await import("./ipfs-verified-loader");
    expect(() => makeVerifiedLoaders({ origin: `${ORIGIN}/ipfs` })).toThrow();
  });
});

describe("VerifiedLoader.load", () => {
  it("requests a byte range and returns exactly those bytes", async () => {
    const { fLoader } = await freshLoaders();
    fetchMock.mockResolvedValue(new Response(new Uint8Array([4, 5, 6]), { status: 206 }));
    const cb = callbacks();
    new fLoader().load(ctx(SEG_URL, { rangeStart: 4, rangeEnd: 7 }), config(), cb);
    await settle();

    const init = fetchMock.mock.calls[0][1];
    expect(new Headers(init.headers).get("range")).toBe("bytes=4-6");
    expect(new Uint8Array(cb.onSuccess.mock.calls[0][0].data)).toEqual(new Uint8Array([4, 5, 6]));
    expect(cb.onSuccess.mock.calls[0][1].loaded).toBe(3);
  });

  it("slices a whole-file 200 down to the requested range", async () => {
    const { fLoader } = await freshLoaders();
    fetchMock.mockResolvedValue(new Response(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7])));
    const cb = callbacks();
    new fLoader().load(ctx(SEG_URL, { rangeStart: 2, rangeEnd: 5 }), config(), cb);
    await settle();
    expect(new Uint8Array(cb.onSuccess.mock.calls[0][0].data)).toEqual(new Uint8Array([2, 3, 4]));
  });

  it("errors when a range response is short instead of accepting it", async () => {
    const { fLoader } = await freshLoaders();
    fetchMock.mockResolvedValue(new Response(new Uint8Array([4]), { status: 206 }));
    const cb = callbacks();
    new fLoader().load(ctx(SEG_URL, { rangeStart: 4, rangeEnd: 7 }), config(), cb);
    await settle();
    expect(cb.onSuccess).not.toHaveBeenCalled();
    expect(cb.onError).toHaveBeenCalledTimes(1);
  });

  it("reports a verification failure through onError, never onSuccess", async () => {
    const { fLoader } = await freshLoaders();
    fetchMock.mockRejectedValue(new Error("hash mismatch for block"));
    const cb = callbacks();
    new fLoader().load(ctx(SEG_URL), config(), cb);
    await settle();
    expect(cb.onSuccess).not.toHaveBeenCalled();
    expect(cb.onError).toHaveBeenCalledTimes(1);
    expect(cb.onError.mock.calls[0][0].text).toMatch(/hash mismatch/);
  });

  it("reports a non-OK response through onError", async () => {
    const { fLoader } = await freshLoaders();
    fetchMock.mockResolvedValue(new Response("bad gateway", { status: 502 }));
    const cb = callbacks();
    new fLoader().load(ctx(SEG_URL), config(), cb);
    await settle();
    expect(cb.onSuccess).not.toHaveBeenCalled();
    expect(cb.onError.mock.calls[0][0].code).toBe(502);
  });

  it("reports a library that fails to start through onError", async () => {
    const { fLoader } = await freshLoaders();
    createVerifiedFetch.mockRejectedValueOnce(new Error("no helia"));
    const cb = callbacks();
    new fLoader().load(ctx(SEG_URL), config(), cb);
    await settle();
    expect(cb.onError).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["another origin", `https://gateway.example.org/ipfs/${CID}/a.m4s`],
    ["a non-IPFS path", `${ORIGIN}/api/v1/videos/1/hls/master.m3u8`],
    ["a CID that is not CIDv1 base32", `${ORIGIN}/ipfs/QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG/a.m4s`],
    ["a query string", `${ORIGIN}/ipfs/${CID}/a.m4s?filename=x`],
  ])("refuses %s without touching the library", async (_label, url) => {
    const { fLoader } = await freshLoaders();
    const cb = callbacks();
    new fLoader().load(ctx(url), config(), cb);
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(cb.onError).toHaveBeenCalledTimes(1);
    expect(cb.onSuccess).not.toHaveBeenCalled();
  });

  it("times out at maxTimeToFirstByteMs and aborts the fetch", async () => {
    vi.useFakeTimers();
    const { fLoader } = await freshLoaders();
    let signal: AbortSignal | undefined;
    fetchMock.mockImplementation((_r: string, init: RequestInit) => {
      signal = init.signal ?? undefined;
      return new Promise(() => {});
    });
    const cb = callbacks();
    new fLoader().load(ctx(SEG_URL), config(1000, 5000), cb);
    await vi.advanceTimersByTimeAsync(999);
    expect(cb.onTimeout).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(cb.onTimeout).toHaveBeenCalledTimes(1);
    expect(signal?.aborted).toBe(true);
    expect(cb.onError).not.toHaveBeenCalled();
  });

  it("times out at maxLoadTimeMs once the response has started", async () => {
    vi.useFakeTimers();
    const { fLoader } = await freshLoaders();
    const body = new ReadableStream<Uint8Array>({ start() {} }); // never closes
    fetchMock.mockResolvedValue(new Response(body));
    const cb = callbacks();
    new fLoader().load(ctx(SEG_URL), config(1000, 5000), cb);
    await vi.advanceTimersByTimeAsync(1500);
    expect(cb.onTimeout).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3600);
    expect(cb.onTimeout).toHaveBeenCalledTimes(1);
    expect(cb.onSuccess).not.toHaveBeenCalled();
  });

  it("abort() cancels the fetch, calls onAbort, and suppresses a late result", async () => {
    const { fLoader } = await freshLoaders();
    let resolve!: (r: Response) => void;
    let signal: AbortSignal | undefined;
    fetchMock.mockImplementation((_r: string, init: RequestInit) => {
      signal = init.signal ?? undefined;
      return new Promise<Response>((r) => (resolve = r));
    });
    const cb = callbacks();
    const loader = new fLoader();
    loader.load(ctx(SEG_URL), config(), cb);
    await settle();
    loader.abort();
    expect(signal?.aborted).toBe(true);
    expect(loader.stats.aborted).toBe(true);
    expect(cb.onAbort).toHaveBeenCalledTimes(1);
    resolve(new Response(new Uint8Array([1])));
    await settle();
    expect(cb.onSuccess).not.toHaveBeenCalled();
    expect(cb.onError).not.toHaveBeenCalled();
  });
});

describe("dependency containment", () => {
  const ROOT = join(__dirname, "..");
  const OWNER = "lib/ipfs-verified-loader.ts";

  function sources(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      if (e.name.startsWith(".") || e.name === "node_modules") return [];
      const p = join(dir, e.name);
      if (e.isDirectory()) return sources(p);
      return /\.(ts|tsx|mts|js|mjs)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [p] : [];
    });
  }

  it("no module except the loader references @helia/verified-fetch", () => {
    const offenders = ["app", "components", "lib", "proxy.ts", "instrumentation.ts"]
      .flatMap((p) => {
        const abs = join(ROOT, p);
        return /\.ts$/.test(p) ? [abs] : sources(abs);
      })
      .filter((f) => readFileSync(f, "utf8").includes("@helia/verified-fetch"))
      .map((f) => relative(ROOT, f));
    expect(offenders).toEqual([OWNER]);
  });

  it("the loader loads the library only by dynamic import", () => {
    const src = readFileSync(join(ROOT, OWNER), "utf8");
    expect(src).not.toMatch(/^\s*import\s+(?!type\b)[^;]*["']@helia\/verified-fetch["']/m);
    expect(src).toMatch(/import\(\s*["']@helia\/verified-fetch["']\s*\)/);
  });
});
