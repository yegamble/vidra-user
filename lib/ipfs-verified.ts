// THE VERIFIED-IPFS SESSION FIELD, PARSED DEFENSIVELY.
//
// A playback session may carry `ipfs_verified {root_cid, path, gateway_path}`:
// a copy of the session's own generation, pinned on this site's IPFS node, to
// be read only through lib/ipfs-verified-loader (which hash-checks every block
// against root_cid). An older core never sends it.
//
// The player will hand gateway_path to hls.js. A string that resolved anywhere
// but this page's own /ipfs/<root_cid>/ would point the player at bytes no one
// checked against the root it was told to verify, or at another origin
// entirely. So this module accepts only the exact shape core documents and
// answers null for everything else; null means "no verified copy", and the
// player plays the authoritative HLS exactly as before.

import { storageKey } from "@/lib/storage-keys";

export interface IpfsVerified {
  /** CIDv1, base32: the generation's wrapped playback directory. */
  rootCid: string;
  /** The master playlist's path inside rootCid, e.g. "master.m3u8". */
  path: string;
  /** `/ipfs/<rootCid>/<path>`: origin-relative, same-origin by construction. */
  gatewayPath: string;
}

// A CIDv1 in multibase base32 ("b", lowercase RFC 4648 alphabet) over a
// 36-byte binary CID: version, codec, sha2-256 multihash. That is what core's
// reference node produces (bafybei...). Anything else, CIDv0 included, is not
// what core sends, and its alphabet can carry no separator.
const CID_V1_BASE32 = /^b[a-z2-7]{58}$/;

// One path segment: plain filename characters only. No "%" (a percent-encoded
// ".." is still a dot segment once a URL parser reads it), no "\" (which a URL
// parser treats as "/"), no "?", "#", ":", whitespace or controls.
const SEGMENT = /^[A-Za-z0-9._-]+$/;

function isSafePath(path: string): boolean {
  return path.split("/").every((s) => SEGMENT.test(s) && s !== "." && s !== "..");
}

/**
 * parseIpfsVerified reads a playback session's `ipfs_verified` field
 * (PlaybackSession["ipfs_verified"]), typed `unknown` on purpose: it trusts
 * nothing about the wire value, not even that the session is an object. It
 * returns the three values, or null when the field is absent (an older core),
 * malformed, or anything other than a same-origin `/ipfs/<root_cid>/<path>`.
 */
export function parseIpfsVerified(session: unknown): IpfsVerified | null {
  if (!session || typeof session !== "object") return null;
  const field: unknown = (session as { ipfs_verified?: unknown }).ipfs_verified;
  if (!field || typeof field !== "object" || Array.isArray(field)) return null;
  const { root_cid: rootCid, path, gateway_path: gatewayPath } = field as Record<string, unknown>;
  if (typeof rootCid !== "string" || typeof path !== "string" || typeof gatewayPath !== "string") {
    return null;
  }
  if (!CID_V1_BASE32.test(rootCid) || !isSafePath(path)) return null;
  // Exact equality: no scheme, host, query, fragment or traversal can survive
  // it, because both parts were already checked to contain none.
  if (gatewayPath !== `/ipfs/${rootCid}/${path}`) return null;
  return { rootCid, path, gatewayPath };
}

// The viewer's own choice, remembered in this browser only: "1" on, "0" off,
// anything else (or no storage at all) means they have not chosen.
const CHOICE_KEY = storageKey("ipfs-verified");

export function readIpfsVerifiedChoice(): boolean | null {
  try {
    const raw = window.localStorage.getItem(CHOICE_KEY);
    return raw === "1" ? true : raw === "0" ? false : null;
  } catch {
    return null;
  }
}

export function storeIpfsVerifiedChoice(on: boolean): void {
  try {
    window.localStorage.setItem(CHOICE_KEY, on ? "1" : "0");
  } catch {
    // Private mode: the choice still applies to this video.
  }
}
