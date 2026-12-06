// Reads the `ipfs_reference_ledger` component of GET /admin/system (vidra-core
// internal/httpapi/system_ipfs_reference_ledger.go). Every detail value is a
// decimal-string integer; a missing or malformed one is null ("unknown"),
// never 0, so a half-read ledger cannot pass for an idle one.

export const LEDGER_PIN_STATES = [
  "enrolling", "pinned", "withdrawing", "withdrawn", "failed_retryable", "failed_permanent",
] as const;
export type LedgerPinState = (typeof LEDGER_PIN_STATES)[number];

export type Ledger = {
  pins: Record<LedgerPinState, number | null>;
  enrolment: number | null;
  swarm: number | null;
  gateway: number | null;
  cap: number | null;
  /** enrolment + swarm: the only bytes the daily cap measures (owner ruling 2026-12-05). */
  capped: number | null;
  /** capped / cap, clamped to 0..1; null when either side is unknown or the cap is 0. */
  capFraction: number | null;
  holdbackDays: number | null;
};

function int(value: string | undefined): number | null {
  if (value === undefined || !/^\d+$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : null;
}

export function readLedger(detail: Record<string, string> = {}): Ledger {
  const enrolment = int(detail.enrolment_bytes_today);
  const swarm = int(detail.swarm_bytes_today);
  const cap = int(detail.daily_cap_bytes);
  // Gateway (viewer) bytes are deliberately NOT part of this sum: they replace
  // regular HLS bytes one for one and are limited by a throughput ceiling.
  const capped = enrolment === null || swarm === null ? null : enrolment + swarm;
  return {
    pins: Object.fromEntries(LEDGER_PIN_STATES.map((s) => [s, int(detail[`pins_${s}`])])) as Ledger["pins"],
    enrolment, swarm, gateway: int(detail.gateway_bytes_today), cap, capped,
    capFraction: capped === null || !cap ? null : Math.min(1, capped / cap),
    holdbackDays: int(detail.holdback_days),
  };
}

export type BinaryUnit = "B" | "KiB" | "MiB" | "GiB" | "TiB";

/** Bytes in 1024-step units with one locale-formatted decimal (whole bytes below 1 KiB). */
export function binaryBytes(bytes: number, locale: string): { value: string; unit: BinaryUnit } {
  const units: BinaryUnit[] = ["B", "KiB", "MiB", "GiB", "TiB"];
  let value = Math.max(0, bytes);
  let i = 0;
  while (value >= 1024 && i < units.length - 1) { value /= 1024; i += 1; }
  const digits = i === 0 ? 0 : 1;
  return { value: new Intl.NumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value), unit: units[i] };
}
