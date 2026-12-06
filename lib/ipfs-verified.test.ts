import { describe, expect, it } from "vitest";

import { parseIpfsVerified } from "./ipfs-verified";

// The example core's OpenAPI documents (PlaybackSessionIPFSVerified).
const CID = "bafybeifwdekoqkyq7ckex26dbtejaxmbvzfwbfdkuokbmahbvnhupx7zjy";
const GOOD = { root_cid: CID, path: "master.m3u8", gateway_path: `/ipfs/${CID}/master.m3u8` };

const withField = (ipfs_verified: unknown) => ({ ipfs_verified });
const tweak = (patch: Record<string, unknown>) => withField({ ...GOOD, ...patch });

describe("parseIpfsVerified", () => {
  it("parses the documented shape", () => {
    expect(parseIpfsVerified(withField(GOOD))).toEqual({
      rootCid: CID,
      path: "master.m3u8",
      gatewayPath: `/ipfs/${CID}/master.m3u8`,
    });
  });

  it("accepts a nested path inside the root", () => {
    const r = parseIpfsVerified(tweak({ path: "hls/master.m3u8", gateway_path: `/ipfs/${CID}/hls/master.m3u8` }));
    expect(r?.gatewayPath).toBe(`/ipfs/${CID}/hls/master.m3u8`);
  });

  // An older core does not send the field; no session at all is the same answer.
  it.each([
    ["old core: field absent", {}],
    ["field null", withField(null)],
    ["session null", null],
    ["session undefined", undefined],
    ["session not an object", "nope"],
    ["field not an object", withField("bafy")],
    ["field an array", withField([GOOD])],
  ])("%s is null", (_label, session) => {
    expect(parseIpfsVerified(session)).toBeNull();
  });

  it.each<[string, Record<string, unknown>]>([
    ["missing root_cid", { root_cid: undefined }],
    ["missing path", { path: undefined }],
    ["missing gateway_path", { gateway_path: undefined }],
    ["empty root_cid", { root_cid: "" }],
    ["empty path", { path: "", gateway_path: `/ipfs/${CID}/` }],
    ["empty gateway_path", { gateway_path: "" }],
    ["non-string root_cid", { root_cid: 42 }],
    ["non-string path", { path: ["master.m3u8"] }],
    ["non-string gateway_path", { gateway_path: { href: "/ipfs/x" } }],
  ])("%s is null", (_label, patch) => {
    expect(parseIpfsVerified(tweak(patch))).toBeNull();
  });

  // root_cid must be a CIDv1 in base32: CIDv0, other bases, odd lengths and
  // anything that could carry a separator are refused.
  it.each([
    ["CIDv0", "QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG"],
    ["uppercase base32", CID.toUpperCase()],
    ["base58btc multibase", "zdj7WWeQ43G6JJvLWQWZpyHuAMq6uYWRjkBXFad11vE2LHhQ7"],
    ["too short", CID.slice(0, -1)],
    ["too long", `${CID}a`],
    ["non-base32 digit", `${CID.slice(0, -1)}1`],
    ["trailing slash", `${CID}/`],
    ["embedded dot-dot", `${CID.slice(0, -2)}..`],
  ])("root_cid %s is null", (_label, cid) => {
    expect(parseIpfsVerified(tweak({ root_cid: cid, gateway_path: `/ipfs/${cid}/master.m3u8` }))).toBeNull();
  });

  it.each([
    ["parent segment", "../master.m3u8"],
    ["parent mid-path", "a/../../master.m3u8"],
    ["dot segment", "./master.m3u8"],
    ["percent-encoded parent", "%2e%2e/master.m3u8"],
    ["leading slash", "/master.m3u8"],
    ["empty segment", "a//master.m3u8"],
    ["trailing slash", "hls/"],
    ["query", "master.m3u8?x=1"],
    ["fragment", "master.m3u8#x"],
    ["backslash", "..\\master.m3u8"],
    ["whitespace", "master .m3u8"],
    ["control character", "master\n.m3u8"],
    ["scheme-looking", "https:master.m3u8"],
  ])("path with %s is null", (_label, path) => {
    expect(parseIpfsVerified(tweak({ path, gateway_path: `/ipfs/${CID}/${path}` }))).toBeNull();
  });

  // gateway_path must be EXACTLY /ipfs/<root_cid>/<path>: never another origin,
  // another CID, a protocol-relative URL or something with a query.
  it.each([
    ["absolute URL elsewhere", `https://evil.example/ipfs/${CID}/master.m3u8`],
    ["absolute URL same shape", `http://localhost/ipfs/${CID}/master.m3u8`],
    ["protocol-relative", `//evil.example/ipfs/${CID}/master.m3u8`],
    ["backslash host", `\\\\evil.example/ipfs/${CID}/master.m3u8`],
    ["no leading slash", `ipfs/${CID}/master.m3u8`],
    ["ipns", `/ipns/${CID}/master.m3u8`],
    ["another CID", `/ipfs/bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi/master.m3u8`],
    ["another path", `/ipfs/${CID}/other.m3u8`],
    ["query", `/ipfs/${CID}/master.m3u8?filename=x`],
    ["fragment", `/ipfs/${CID}/master.m3u8#x`],
    ["traversal out of /ipfs", `/ipfs/${CID}/../../api/v1/master.m3u8`],
    ["double slash", `/ipfs/${CID}//master.m3u8`],
    ["trailing slash", `/ipfs/${CID}/master.m3u8/`],
    ["uppercase prefix", `/IPFS/${CID}/master.m3u8`],
  ])("gateway_path %s is null", (_label, gateway_path) => {
    expect(parseIpfsVerified(tweak({ gateway_path }))).toBeNull();
  });

  it("a parsed gateway_path never leaves the page's origin", () => {
    const r = parseIpfsVerified(withField(GOOD));
    for (const origin of ["https://video.example.com", "http://localhost:3000"]) {
      const u = new URL(r!.gatewayPath, origin);
      expect(u.origin).toBe(origin);
      expect(u.pathname).toBe(r!.gatewayPath);
      expect(u.search + u.hash).toBe("");
    }
  });

  it("ignores extra fields and returns only the three it understands", () => {
    const r = parseIpfsVerified(withField({ ...GOOD, origin: "https://evil.example" }));
    expect(r).toEqual({ rootCid: CID, path: "master.m3u8", gatewayPath: GOOD.gateway_path });
  });
});
