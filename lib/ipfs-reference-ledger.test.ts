import { describe, expect, it } from "vitest";

import { binaryBytes, readLedger } from "./ipfs-reference-ledger";

const GIB = 1024 ** 3;
const detail = (over: Record<string, string> = {}) => ({
  pins_enrolling: "1", pins_pinned: "40", pins_withdrawing: "0", pins_withdrawn: "2",
  pins_failed_retryable: "3", pins_failed_permanent: "0",
  enrolment_bytes_today: String(2 * GIB), swarm_bytes_today: String(3 * GIB),
  gateway_bytes_today: String(500 * GIB), daily_cap_bytes: String(25 * GIB), holdback_days: "7",
  ...over,
});

describe("readLedger", () => {
  it("counts enrolment + swarm against the cap and never the viewer (gateway) bytes", () => {
    const ledger = readLedger(detail());
    expect(ledger.capped).toBe(5 * GIB);
    expect(ledger.capFraction).toBeCloseTo(0.2);
    // 500 GiB of viewer bytes is twenty times the cap and still leaves it at 20%.
    expect(ledger.gateway).toBe(500 * GIB);
  });

  it("reads the row counts by state and the hold-back", () => {
    const ledger = readLedger(detail());
    expect(ledger.pins).toEqual({ enrolling: 1, pinned: 40, withdrawing: 0, withdrawn: 2, failed_retryable: 3, failed_permanent: 0 });
    expect(ledger.holdbackDays).toBe(7);
  });

  it("reports a missing or malformed value as unknown, not zero, and leaves the cap arithmetic unknown", () => {
    const ledger = readLedger(detail({ swarm_bytes_today: "n/a", pins_pinned: "" }));
    expect(ledger.swarm).toBeNull();
    expect(ledger.pins.pinned).toBeNull();
    expect(ledger.capped).toBeNull();
    expect(ledger.capFraction).toBeNull();
  });

  it("caps the fraction at 1 when today's capped bytes passed the cap", () => {
    expect(readLedger(detail({ swarm_bytes_today: String(30 * GIB) })).capFraction).toBe(1);
  });

  it("has no cap fraction when the cap is zero or absent", () => {
    expect(readLedger(detail({ daily_cap_bytes: "0" })).capFraction).toBeNull();
    const rest: Record<string, string> = detail();
    delete rest.daily_cap_bytes;
    expect(readLedger(rest).cap).toBeNull();
  });
});

describe("binaryBytes", () => {
  it("formats in binary units with the locale's decimal separator", () => {
    expect(binaryBytes(5 * 1024 ** 3, "en")).toEqual({ value: "5.0", unit: "GiB" });
    expect(binaryBytes(1.5 * 1024 ** 3, "fr")).toEqual({ value: "1,5", unit: "GiB" });
    expect(binaryBytes(512, "en")).toEqual({ value: "512", unit: "B" });
  });
});
