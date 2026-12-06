import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import type { LoaderConfiguration } from "hls.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The libraries are mocked: these tests pin the loader's contract with hls.js
// and the node it builds. ipfs-verified-loader.real.test.ts runs the real
// libraries against a stubbed fetch; neither is evidence against a real Kubo.
const lib = {
  createVerifiedFetch: vi.fn(),
  createVerifiedFetchWithHelia: vi.fn(),
  createHeliaLight: vi.fn(),
  withHTTP: vi.fn(),
  dns: vi.fn(),
};
vi.mock("@helia/verified-fetch", () => ({
  createVerifiedFetch: lib.createVerifiedFetch,
  createVerifiedFetchWithHelia: lib.createVerifiedFetchWithHelia,
}));
vi.mock("helia/light", () => ({ createHeliaLight: lib.createHeliaLight }));
vi.mock("@helia/http", () => ({ withHTTP: lib.withHTTP }));
vi.mock("@multiformats/dns", () => ({ dns: lib.dns }));

const ORIGIN = "https://video.example.com";
const CID = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";
const SEG = `${ORIGIN}/ipfs/${CID}/720p/seg-1.m4s`;
const settle = () => new Promise((r) => setTimeout(r, 0));
const policy = (ttfb = 1000, total = 5000) =>
  ({ loadPolicy: { maxTimeToFirstByteMs: ttfb, maxLoadTimeMs: total } }) as LoaderConfiguration;

let vf: ReturnType<typeof vi.fn> & { stop?: ReturnType<typeof vi.fn> };
let helia: { start: ReturnType<typeof vi.fn>; addRouter: ReturnType<typeof vi.fn> };
beforeEach(() => {
  Object.values(lib).forEach((f) => f.mockReset());
  vf = Object.assign(vi.fn(), { stop: vi.fn(async () => {}) });
  helia = { start: vi.fn(async () => {}), addRouter: vi.fn() };
  lib.dns.mockImplementation((init: unknown) => ({ init }));
  lib.createHeliaLight.mockImplementation((init: unknown) => ({ light: init }));
  lib.withHTTP.mockReturnValue(helia);
  lib.createVerifiedFetchWithHelia.mockResolvedValue(vf);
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
    expect(lib.createHeliaLight).not.toHaveBeenCalled();
    expect(() => makeVerifiedLoaders({ origin: `${ORIGIN}/ipfs` })).toThrow();
  });

  it("builds an HTTP-only node: own gateway only, no routers, refusing DNS, no libp2p", async () => {
    vf.mockResolvedValue(new Response("#EXTM3U\n"));
    const { cb } = await start(`${ORIGIN}/ipfs/${CID}/master.m3u8`, { responseType: "text" });
    await settle();
    expect(lib.createVerifiedFetch).not.toHaveBeenCalled(); // that path starts libp2p + bitswap
    const [light, http] = lib.withHTTP.mock.calls[0];
    expect(http).toMatchObject({ delegatedRouters: [], recursiveGateways: [ORIGIN], allowInsecure: false });
    const resolver = light.light.dns.init.resolvers["."];
    await expect(resolver("example.org")).rejects.toThrow(/disabled/);
    // The only router added beside withHTTP's is the no-op one (see the loader).
    expect(helia.addRouter).toHaveBeenCalledTimes(1);
    const [router] = helia.addRouter.mock.calls[0];
    expect(await Array.fromAsync(router.findProviders())).toEqual([]);
    expect(helia.start).toHaveBeenCalledTimes(1);
    expect(lib.createVerifiedFetchWithHelia).toHaveBeenCalledWith(helia);
    expect(vf.mock.calls[0][0]).toBe(`ipfs://${CID}/master.m3u8`);
    expect(cb.onSuccess.mock.calls[0][0].data).toBe("#EXTM3U\n");
  });

  it("stop() shuts the node down and the next load starts a fresh one", async () => {
    vf.mockImplementation(async () => new Response("x"));
    const { stop, fLoader } = await (async () => {
      vi.resetModules();
      return (await import("./ipfs-verified-loader")).makeVerifiedLoaders({ origin: ORIGIN });
    })();
    const cb = () => ({ onSuccess: vi.fn(), onError: vi.fn(), onTimeout: vi.fn() });
    const ctx = { url: SEG, responseType: "arraybuffer" } as never;
    new fLoader().load(ctx, policy(), cb());
    await settle();
    await stop();
    expect(vf.stop).toHaveBeenCalledTimes(1);
    await stop(); // idempotent
    expect(vf.stop).toHaveBeenCalledTimes(1);
    const second = cb();
    new fLoader().load(ctx, policy(), second);
    await settle();
    expect(lib.createHeliaLight).toHaveBeenCalledTimes(2);
    expect(second.onSuccess).toHaveBeenCalledTimes(1);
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
    ["a node that fails to start", () => helia.start.mockRejectedValue(new Error("x")), 0],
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
  // Any module specifier naming the IPFS stack, in import, export-from,
  // dynamic import or require form.
  const STACK = /["'](?:@helia\/[^"']+|helia(?:\/[^"']*)?|@multiformats\/dns|libp2p|@libp2p\/[^"']+)["']/;
  const walk = (p: string): string[] =>
    readdirSync(p, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(join(p, e.name)) : /(?<!\.test)\.(m?[jt]sx?)$/.test(e.name) ? [join(p, e.name)] : [],
    );

  it("the specifier pattern catches imports and re-exports alike", () => {
    for (const line of [
      'import { x } from "@helia/verified-fetch";',
      'export { createVerifiedFetch } from "@helia/verified-fetch";',
      "export * from 'helia/light';",
      'export type { DNS } from "@multiformats/dns";',
      'const m = await import("@helia/http");',
    ]) {
      expect(line).toMatch(STACK);
    }
    expect('import { Helia } from "./helia-ish";').not.toMatch(STACK);
  });

  it("no module except the loader names the IPFS stack (app, components, lib, proxy, instrumentation)", () => {
    const files = [
      ...walk(join(ROOT, "app")),
      ...walk(join(ROOT, "components")),
      ...walk(join(ROOT, "lib")),
      join(ROOT, "proxy.ts"),
      join(ROOT, "instrumentation.ts"),
    ];
    const offenders = files.filter((f) => STACK.test(readFileSync(f, "utf8")));
    expect(offenders.map((f) => relative(ROOT, f))).toEqual([OWNER]);
  });

  it("the loader reaches the stack only by dynamic import (no static import or re-export)", () => {
    const src = readFileSync(join(ROOT, OWNER), "utf8");
    const statics = src.match(/^\s*(?:import|export)\s[^;]*?\sfrom\s*["'][^"']+["']/gm) ?? [];
    const valueStatics = statics.filter((s) => STACK.test(s) && !/^\s*import\s+type\b/.test(s));
    expect(valueStatics).toEqual([]);
    for (const pkg of ["helia/light", "@helia/http", "@multiformats/dns", "@helia/verified-fetch"]) {
      expect(src).toContain(`import("${pkg}")`);
    }
  });
});
