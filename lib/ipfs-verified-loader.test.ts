import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import type { LoaderConfiguration } from "hls.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The library is mocked: these tests pin the loader's contract with hls.js and
// the configuration it hands verified-fetch. They are NOT evidence that the
// real library verifies blocks against a real Kubo gateway.
const createVerifiedFetch = vi.fn();
vi.mock("@helia/verified-fetch", () => ({ createVerifiedFetch }));

const ORIGIN = "https://video.example.com";
const CID = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";
const SEG = `${ORIGIN}/ipfs/${CID}/720p/seg-1.m4s`;
const settle = () => new Promise((r) => setTimeout(r, 0));
const policy = (ttfb = 1000, total = 5000) =>
  ({ loadPolicy: { maxTimeToFirstByteMs: ttfb, maxLoadTimeMs: total } }) as LoaderConfiguration;

let vf: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vf = vi.fn();
  createVerifiedFetch.mockReset().mockResolvedValue(vf);
});
afterEach(() => vi.useRealTimers());

async function start(url: string, extra: object = {}, config = policy()) {
  vi.resetModules();
  const { makeVerifiedLoaders } = await import("./ipfs-verified-loader");
  const loader = new (makeVerifiedLoaders({ origin: ORIGIN }).fLoader)();
  const cb = { onSuccess: vi.fn(), onError: vi.fn(), onTimeout: vi.fn(), onAbort: vi.fn() };
  loader.load({ url, responseType: "arraybuffer", type: "manifest", ...extra } as never, config, cb);
  return { loader, cb };
}

describe("makeVerifiedLoaders", () => {
  it("does not start the library until the first load", async () => {
    vi.resetModules();
    const { makeVerifiedLoaders } = await import("./ipfs-verified-loader");
    makeVerifiedLoaders({ origin: ORIGIN });
    expect(createVerifiedFetch).not.toHaveBeenCalled();
    expect(() => makeVerifiedLoaders({ origin: `${ORIGIN}/ipfs` })).toThrow();
  });

  it("configures only the site's own gateway, no routers, and refuses DNS", async () => {
    vf.mockResolvedValue(new Response("#EXTM3U\n"));
    const { cb } = await start(`${ORIGIN}/ipfs/${CID}/master.m3u8`, { responseType: "text" });
    await settle();
    const init = createVerifiedFetch.mock.calls[0][0];
    expect(init.gateways).toEqual([ORIGIN]);
    expect(init.routers).toEqual([]);
    expect(init.dnsResolvers).toHaveLength(1);
    await expect(init.dnsResolvers[0]("example.org")).rejects.toThrow();
    expect(vf.mock.calls[0][0]).toBe(`ipfs://${CID}/master.m3u8`);
    expect(cb.onSuccess.mock.calls[0][0].data).toBe("#EXTM3U\n");
  });
});

describe("load", () => {
  it("requests a byte range and returns exactly those bytes", async () => {
    vf.mockResolvedValue(new Response(new Uint8Array([4, 5, 6]), { status: 206 }));
    const { cb } = await start(SEG, { rangeStart: 4, rangeEnd: 7 });
    await settle();
    expect(new Headers(vf.mock.calls[0][1].headers).get("range")).toBe("bytes=4-6");
    expect(new Uint8Array(cb.onSuccess.mock.calls[0][0].data)).toEqual(new Uint8Array([4, 5, 6]));
    expect(cb.onSuccess.mock.calls[0][1].loaded).toBe(3);
  });

  it("slices a whole-file 200 down to the requested range", async () => {
    vf.mockResolvedValue(new Response(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7])));
    const { cb } = await start(SEG, { rangeStart: 2, rangeEnd: 5 });
    await settle();
    expect(new Uint8Array(cb.onSuccess.mock.calls[0][0].data)).toEqual(new Uint8Array([2, 3, 4]));
  });

  it.each([
    ["a verification throw", () => vf.mockRejectedValue(new Error("hash mismatch")), 0],
    ["a non-OK response", () => vf.mockResolvedValue(new Response("", { status: 502 })), 502],
    ["a short range", () => vf.mockResolvedValue(new Response(new Uint8Array([4]), { status: 206 })), 206],
    ["a library that fails to start", () => createVerifiedFetch.mockRejectedValue(new Error("x")), 0],
  ])("reports %s through onError, never onSuccess", async (_l, arrange, code) => {
    arrange();
    const { cb } = await start(SEG, { rangeStart: 4, rangeEnd: 7 });
    await settle();
    expect(cb.onSuccess).not.toHaveBeenCalled();
    expect(cb.onError).toHaveBeenCalledTimes(1);
    expect(cb.onError.mock.calls[0][0].code).toBe(code);
  });

  it.each([
    ["another origin", `https://gateway.example.org/ipfs/${CID}/a.m4s`],
    ["a non-IPFS path", `${ORIGIN}/api/v1/videos/1/hls/master.m3u8`],
    ["a CIDv0", `${ORIGIN}/ipfs/QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG/a.m4s`],
    ["a query string", `${SEG}?filename=x`],
  ])("refuses %s without touching the library", async (_l, url) => {
    const { cb } = await start(url);
    await settle();
    expect(vf).not.toHaveBeenCalled();
    expect(cb.onError).toHaveBeenCalledTimes(1);
  });

  it("times out at maxTimeToFirstByteMs and aborts the fetch", async () => {
    vi.useFakeTimers();
    vf.mockReturnValue(new Promise(() => {}));
    const { cb } = await start(SEG, {}, policy(1000, 5000));
    await vi.advanceTimersByTimeAsync(999);
    expect(cb.onTimeout).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(cb.onTimeout).toHaveBeenCalledTimes(1);
    expect((vf.mock.calls[0][1].signal as AbortSignal).aborted).toBe(true);
    expect(cb.onError).not.toHaveBeenCalled();
  });

  it("times out at maxLoadTimeMs once the response has started", async () => {
    vi.useFakeTimers();
    vf.mockResolvedValue(new Response(new ReadableStream({ start() {} })));
    const { cb } = await start(SEG, {}, policy(1000, 5000));
    await vi.advanceTimersByTimeAsync(1500);
    expect(cb.onTimeout).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3600);
    expect(cb.onTimeout).toHaveBeenCalledTimes(1);
    expect(cb.onSuccess).not.toHaveBeenCalled();
  });

  it("abort() cancels the fetch, calls onAbort, and suppresses a late result", async () => {
    let resolve!: (r: Response) => void;
    vf.mockReturnValue(new Promise<Response>((r) => (resolve = r)));
    const { loader, cb } = await start(SEG);
    await settle();
    loader.abort();
    expect((vf.mock.calls[0][1].signal as AbortSignal).aborted).toBe(true);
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
  const walk = (p: string): string[] =>
    readdirSync(p, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(join(p, e.name)) : /(?<!\.test)\.(m?[jt]sx?)$/.test(e.name) ? [join(p, e.name)] : [],
    );

  it("no module except the loader references @helia/verified-fetch", () => {
    const files = [...walk(join(ROOT, "app")), ...walk(join(ROOT, "components")), ...walk(join(ROOT, "lib"))];
    const offenders = files.filter((f) => readFileSync(f, "utf8").includes("@helia/verified-fetch"));
    expect(offenders.map((f) => relative(ROOT, f))).toEqual([OWNER]);
  });

  it("the loader reaches the library only by dynamic import", () => {
    const src = readFileSync(join(ROOT, OWNER), "utf8");
    expect(src).not.toMatch(/^\s*import\s+(?!type\b)[^;]*["']@helia\/verified-fetch["']/m);
    expect(src).toMatch(/import\(\s*["']@helia\/verified-fetch["']\s*\)/);
  });
});
