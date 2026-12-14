// Balanced ABR defaults for a heterogeneous, federated audience. A recent
// server-origin measurement avoids hls.js's very low cold-start default on a
// known-fast connection, while a short TTL and network-quality caps keep stale
// estimates from overriding Save-Data or a newly constrained connection.

import { storageKey } from "@/lib/storage-keys";

/**
 * The cold-start throughput a viewer with NO stored measurement opens on — the
 * first watch of a session, and every watch by someone whose storage is
 * unavailable.
 *
 * It has to be pessimistic, because hls.js applies no safety discount to its
 * OPENING pick the way it does to later ABR decisions: whatever this claims is
 * taken at face value against the ladder, so a generous seed puts a cold visitor
 * straight onto the top rung and makes them pay for the mistake in start-up
 * latency (and often an immediate step back down). A seed that is too low costs
 * only one fragment at a lower rung — ABR measures the real throughput from the
 * first fragment and climbs. The asymmetry is why this is 2 Mbps and not the
 * "typical broadband" number it looks like it should be.
 *
 * A remembered measurement always wins over this (see readStoredBandwidthEstimate):
 * this is the answer for a path nothing has measured YET, not a ceiling.
 */
export const HLS_ABR_DEFAULT_ESTIMATE = 2_000_000;
export const HLS_BANDWIDTH_STORAGE_KEY = storageKey("hls-bandwidth-estimate:v1");
export const HLS_BANDWIDTH_MAX_AGE_MS = 6 * 60 * 60 * 1000;

const MIN_ESTIMATE = 100_000;
const MAX_ESTIMATE = 100_000_000;

export interface NetworkInformationLike {
  saveData?: boolean;
  effectiveType?: string;
}

type EstimateStorage = Pick<Storage, "getItem" | "setItem">;

function localEstimateStorage(): EstimateStorage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readStoredBandwidthEstimate(
  storage: EstimateStorage | null = localEstimateStorage(),
  now = Date.now(),
): number {
  if (!storage) return HLS_ABR_DEFAULT_ESTIMATE;
  try {
    const parsed = JSON.parse(storage.getItem(HLS_BANDWIDTH_STORAGE_KEY) ?? "null") as {
      bitsPerSecond?: unknown;
      measuredAt?: unknown;
    } | null;
    if (
      !parsed ||
      typeof parsed.bitsPerSecond !== "number" ||
      !Number.isFinite(parsed.bitsPerSecond) ||
      parsed.bitsPerSecond < MIN_ESTIMATE ||
      parsed.bitsPerSecond > MAX_ESTIMATE ||
      typeof parsed.measuredAt !== "number" ||
      now - parsed.measuredAt < 0 ||
      now - parsed.measuredAt > HLS_BANDWIDTH_MAX_AGE_MS
    ) {
      return HLS_ABR_DEFAULT_ESTIMATE;
    }
    return parsed.bitsPerSecond;
  } catch {
    return HLS_ABR_DEFAULT_ESTIMATE;
  }
}

export function storeBandwidthEstimate(
  bitsPerSecond: number,
  storage: EstimateStorage | null = localEstimateStorage(),
  measuredAt = Date.now(),
): void {
  if (
    !storage ||
    !Number.isFinite(bitsPerSecond) ||
    bitsPerSecond < MIN_ESTIMATE ||
    bitsPerSecond > MAX_ESTIMATE
  ) {
    return;
  }
  try {
    storage.setItem(
      HLS_BANDWIDTH_STORAGE_KEY,
      JSON.stringify({ bitsPerSecond: Math.round(bitsPerSecond), measuredAt }),
    );
  } catch {
    // Storage can be unavailable or full. ABR continues with its in-memory EWMA.
  }
}

export function browserNetworkInformation(): NetworkInformationLike | undefined {
  if (typeof navigator === "undefined") return undefined;
  return (navigator as Navigator & { connection?: NetworkInformationLike }).connection;
}

/** Whether optional media should avoid spending bytes on this connection. */
export function shouldConserveData(connection?: NetworkInformationLike): boolean {
  if (!connection) return false;
  const effectiveType = connection.effectiveType?.toLowerCase();
  return (
    connection.saveData === true ||
    effectiveType === "slow-2g" ||
    effectiveType === "2g" ||
    effectiveType === "3g"
  );
}

/**
 * autoHeightCapForNetwork returns the tallest rendition HEIGHT Auto may climb to
 * on this connection, or null when the browser reports no constrained-network
 * signal. Manual quality picks remain available; this limits Auto only.
 *
 * This is pure network policy and deliberately knows nothing about any playback
 * engine — a height is the same statement to hls.js, to DASH, and to a reader.
 * Translating it into whatever handle the engine caps with is the adapter's job
 * (lib/hls.ts levelIndexForHeightCap), which is also what keeps the cap and the
 * quality menu speaking the same language.
 */
export function autoHeightCapForNetwork(
  connection?: NetworkInformationLike,
): number | null {
  if (!connection) return null;
  const effectiveType = connection.effectiveType?.toLowerCase();
  if (connection.saveData === true || effectiveType === "slow-2g" || effectiveType === "2g") {
    return 480;
  }
  if (effectiveType === "3g") return 720;
  return null;
}
