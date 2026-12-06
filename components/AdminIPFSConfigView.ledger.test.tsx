// @vitest-environment jsdom

// The page wiring, not the card: a save in the verified-playback settings form
// must reload the ledger card above it, because the cap and hold-back it
// reports are what the admin just changed.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ApiError, api, type InstanceSetting, type InstanceSettingsResponse, type SystemStatus } from "@/lib/api";

import { AdminIPFSConfigView } from "./AdminIPFSConfigView";

vi.mock("@/components/auth/AuthProvider", () => ({
  useSession: () => ({ status: "authed", user: { role: "admin" } }),
}));
vi.mock("@/lib/instance-features", () => ({ refreshInstanceFeatures: vi.fn() }));

const GIB = 1024 ** 3;
const ledger = (holdback: number, pinned: number) => ({
  components: {
    ipfs_reference_ledger: {
      status: "ok",
      detail: {
        pins_enrolling: "0", pins_pinned: String(pinned), pins_withdrawing: "0", pins_withdrawn: "0",
        pins_failed_retryable: "0", pins_failed_permanent: "0",
        enrolment_bytes_today: String(GIB), swarm_bytes_today: "0",
        gateway_bytes_today: "0", daily_cap_bytes: String(25 * GIB), holdback_days: String(holdback),
      },
    },
  },
}) as unknown as SystemStatus;
const row = (key: string, value: number | boolean): InstanceSetting => ({
  key, type: typeof value === "boolean" ? "bool" : "int", value, default: value,
  overridden: false, page: "advanced", section: "ipfs_reference",
});
const settings = (holdback: number): InstanceSettingsResponse => ({
  settings: [
    row("ipfs_reference_holdback_days", holdback),
    row("ipfs_reference_daily_budget_bytes", 25 * GIB),
    row("ipfs_reference_gateway_bytes_per_second", 12_500_000),
    row("player_ipfs_verified_default", false),
  ],
});

beforeEach(() => {
  // The neighbouring surfaces answer "not configured" so only the two IPFS
  // reference components carry state.
  vi.spyOn(api, "getIPFSConfig").mockRejectedValue(new ApiError({ status: 501, code: "not_implemented", message: "off" }));
  vi.spyOn(api, "getIPFSStatus").mockRejectedValue(new ApiError({ status: 503, code: "unavailable", message: "off" }));
  vi.spyOn(api, "getInstance").mockResolvedValue({ ipfs_playback: { reference_enrolment: true, verified_default: false, holdback_days: 7 } } as Awaited<ReturnType<typeof api.getInstance>>);
  vi.spyOn(api, "getInstanceSettings").mockResolvedValue(settings(7));
  vi.spyOn(api, "updateInstanceSettings").mockResolvedValue(settings(30));
  vi.spyOn(api, "getSystemStatus").mockResolvedValue(ledger(7, 40));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("reloads the ledger card after a settings save on the same page", async () => {
  render(<AdminIPFSConfigView />);
  expect(await screen.findByText("7 days")).toBeTruthy();
  expect(api.getSystemStatus).toHaveBeenCalledTimes(1);

  vi.mocked(api.getSystemStatus).mockResolvedValue(ledger(30, 41));
  fireEvent.change(await screen.findByLabelText("Hold-back (days)"), { target: { value: "30" } });
  fireEvent.click(screen.getByRole("button", { name: "Save verified playback settings" }));

  expect(await screen.findByText("30 days")).toBeTruthy();
  await waitFor(() => expect(screen.getByText("Pinned").nextSibling?.textContent).toBe("41"));
  expect(api.getSystemStatus).toHaveBeenCalledTimes(2);
});
