import type { LoaderConfiguration } from "hls.js";
import { CID } from "multiformats/cid";
import * as raw from "multiformats/codecs/raw";
import { sha256 } from "multiformats/hashes/sha2";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The REAL helia/light, @helia/http and @helia/verified-fetch, with only the
// network (globalThis.fetch) stubbed as the site's gateway. Evidence that the
// node this module builds verifies bytes and asks nobody but the origin. NOT
// evidence against a real Kubo gateway or in a browser.
const seen = vi.hoisted(() => ({ helia: [] as Record<string, unknown>[], libp2pPath: 0 }));
vi.mock("@helia/verified-fetch", async (importOriginal) => {
  const real = await importOriginal<typeof import("@helia/verified-fetch")>();
  return {
    ...real,
    // The libp2p + bitswap path: must never be taken.
    createVerifiedFetch: () => {
      seen.libp2pPath++;
      throw new Error("createVerifiedFetch starts libp2p");
    },
    createVerifiedFetchWithHelia: (helia: Record<string, unknown>, opts?: object) => {
      seen.helia.push(helia);
      return real.createVerifiedFetchWithHelia(helia as never, opts);
    },
  };
});

const ORIGIN = "https://video.example.com";
const BODY = new TextEncoder().encode("#EXTM3U\n#EXT-X-VERSION:7\n");
const policy = (ms = 3000) => ({ loadPolicy: { maxTimeToFirstByteMs: ms, maxLoadTimeMs: ms } }) as LoaderConfiguration;

let cid: string;
let served: Uint8Array;
const requested: string[] = [];
const sockets = vi.fn();

beforeEach(async () => {
  cid = CID.createV1(raw.code, await sha256.digest(BODY)).toString();
  served = BODY;
  requested.length = 0;
  seen.helia.length = 0;
  seen.libp2pPath = 0;
  sockets.mockReset();
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    requested.push(url);
    return url.includes(cid) ? new Response(served.slice()) : new Response("", { status: 404 });
  });
  vi.stubGlobal(
    "WebSocket",
    class {
      constructor(url: string) {
        sockets(url);
        throw new Error("no sockets");
      }
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

async function load(url: string, ms?: number) {
  vi.resetModules();
  const loaders = (await import("./ipfs-verified-loader")).makeVerifiedLoaders({ origin: ORIGIN });
  const cb = { onSuccess: vi.fn(), onError: vi.fn(), onTimeout: vi.fn(), onAbort: vi.fn() };
  new loaders.fLoader().load({ url, responseType: "text" } as never, policy(ms), cb);
  const settled = () => cb.onSuccess.mock.calls.length + cb.onError.mock.calls.length + cb.onTimeout.mock.calls.length;
  await vi.waitFor(() => expect(settled()).toBe(1), { timeout: 4000 });
  return { cb, stop: loaders.stop };
}

it("verifies the bytes, asks only the origin, and builds no libp2p node", async () => {
  const { cb, stop } = await load(`${ORIGIN}/ipfs/${cid}`);
  expect(cb.onError).not.toHaveBeenCalled();
  expect(cb.onSuccess.mock.calls[0][0].data).toBe("#EXTM3U\n#EXT-X-VERSION:7\n");
  expect(requested.length).toBeGreaterThan(0);
  expect(requested.map((u) => new URL(u).origin)).toEqual(requested.map(() => ORIGIN));
  expect(seen.libp2pPath).toBe(0);
  expect(seen.helia).toHaveLength(1);
  expect(seen.helia[0].libp2p).toBeUndefined();
  expect(sockets).not.toHaveBeenCalled();
  await stop();
});

// The library rejects the block (InvalidMultihashError) but its session then
// keeps looking for another provider instead of failing the request, so the
// load ends at the loader's first-byte timeout, not as a fast onError. Safe
// (never onSuccess) but slow: the engine seam should keep that timeout short.
it("never delivers bytes that do not hash to the CID", async () => {
  served = new TextEncoder().encode("#EXTM3U\n#EXT-X-VERSION:6\n");
  const { cb, stop } = await load(`${ORIGIN}/ipfs/${cid}`, 1000);
  expect(cb.onSuccess).not.toHaveBeenCalled();
  expect(cb.onTimeout).toHaveBeenCalledTimes(1);
  expect(requested.length).toBeGreaterThan(0);
  expect(requested.every((u) => new URL(u).origin === ORIGIN)).toBe(true);
  await stop();
});

it("stop() stops the Helia node", async () => {
  const { stop } = await load(`${ORIGIN}/ipfs/${cid}`);
  const helia = seen.helia[0] as { stop: () => Promise<void> };
  const spy = vi.spyOn(helia, "stop");
  await stop();
  expect(spy).toHaveBeenCalledTimes(1);
});
