// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@/components/I18nProvider";
import { fr } from "@/lib/i18n/fr";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, type SystemStatus, type SystemStatusComponent } from "@/lib/api";
import { IPFSReferenceLedgerStatus } from "./IPFSReferenceLedgerStatus";

const GIB = 1024 ** 3;
const detail = {
  pins_enrolling: "1", pins_pinned: "40", pins_withdrawing: "0", pins_withdrawn: "2",
  pins_failed_retryable: "0", pins_failed_permanent: "0",
  enrolment_bytes_today: String(2 * GIB), swarm_bytes_today: String(3 * GIB),
  gateway_bytes_today: String(500 * GIB), daily_cap_bytes: String(25 * GIB), holdback_days: "7",
};
const withLedger = (ledger?: SystemStatusComponent) =>
  ({ components: ledger ? { postgres: { status: "ok" }, ipfs_reference_ledger: ledger } : { postgres: { status: "ok" } } }) as unknown as SystemStatus;

beforeEach(() => { vi.spyOn(api, "getSystemStatus").mockResolvedValue(withLedger({ status: "ok", detail })); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("shows the verdict, counts by state, hold-back, and the cap made of enrolment + swarm only", async () => {
  render(<IPFSReferenceLedgerStatus />);
  expect(await screen.findByText("Healthy")).toBeTruthy();
  expect(screen.getByText("Pinned").nextSibling?.textContent).toBe("40");
  expect(screen.getByText("Withdrawn").nextSibling?.textContent).toBe("2");
  expect(screen.getByText("7 days")).toBeTruthy();
  // 2 + 3 GiB against 25 GiB; the 500 GiB of viewer bytes is not in the sum.
  expect(screen.getByText("5.0 GiB of 25.0 GiB (20%)")).toBeTruthy();
  expect(screen.getByRole("meter", { name: /daily cap/i }).getAttribute("aria-valuenow")).toBe(String(5 * GIB));
  expect(screen.getByText("Viewer playback (gateway)").nextSibling?.textContent).toBe("500.0 GiB — not capped");
});


it("degrades gracefully on a reason code this console does not know", async () => {
  vi.mocked(api.getSystemStatus).mockResolvedValue(withLedger({ status: "degraded", detail: { ...detail, reason: "new_reason" } }));
  render(<IPFSReferenceLedgerStatus />);
  const status = await screen.findByText(/new_reason/);
  expect(status.getAttribute("role")).toBe("status");
  expect(status.textContent).not.toContain("undefined");
});

it("says the ledger could not be read when the component is down", async () => {
  vi.mocked(api.getSystemStatus).mockResolvedValue(withLedger({ status: "down", error: "The verified IPFS reference ledger or its budget table could not be read." }));
  render(<IPFSReferenceLedgerStatus />);
  expect((await screen.findByRole("alert")).textContent).toMatch(/could not be read/);
  expect(screen.queryByText("Pinned")).toBeNull();
});

it("reads an absent component as off, not as zeros", async () => {
  vi.mocked(api.getSystemStatus).mockResolvedValue(withLedger());
  render(<IPFSReferenceLedgerStatus />);
  expect(await screen.findByText(/Verified IPFS playback is off on this server/)).toBeTruthy();
  expect(screen.queryByText("Pinned")).toBeNull();
  expect(screen.queryByText(/0 B/)).toBeNull();
});

it("shows unknown values as unknown instead of zero", async () => {
  vi.mocked(api.getSystemStatus).mockResolvedValue(withLedger({ status: "ok", detail: { ...detail, swarm_bytes_today: "" } }));
  render(<IPFSReferenceLedgerStatus />);
  expect((await screen.findByText("Swarm reads")).nextSibling?.textContent).toBe("Unknown");
  expect(screen.queryByRole("meter")).toBeNull();
});

it("offers a retry when the status cannot be loaded", async () => {
  vi.mocked(api.getSystemStatus).mockRejectedValueOnce(new Error("boom"));
  render(<IPFSReferenceLedgerStatus />);
  fireEvent.click(await screen.findByRole("button", { name: /Retry|Try again/ }));
  expect(await screen.findByText("Healthy")).toBeTruthy();
});

it.each([
  ["enroller_missing", /enroller is not running.*deployment documentation/],
  ["enroller_stale", /enroller has stopped checking in.*Processes on Admin → System/],
  ["enroller_unverified", /could not read the process heartbeats.*Processes on Admin → System/],
  ["failed_retryable", /will be retried.*not yet shown/],
  ["failed_permanent", /cannot succeed until the video changes.*not yet shown/],
  ["daily_cap_reached", /reached the daily cap.*raise the cap in the settings below/],
])("renders the %s reason as a sentence, as a status rather than an alert", async (reason, sentence) => {
  vi.mocked(api.getSystemStatus).mockResolvedValue(withLedger({ status: "degraded", error: "server text", detail: { ...detail, reason } }));
  render(<IPFSReferenceLedgerStatus />);
  // The spinner is a status too, so find the sentence first, then its role.
  expect((await screen.findByText(sentence)).getAttribute("role")).toBe("status");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText("Degraded")).toBeTruthy();
});

it("points to Admin → System when degraded without a reason", async () => {
  vi.mocked(api.getSystemStatus).mockResolvedValue(withLedger({ status: "degraded", detail }));
  render(<IPFSReferenceLedgerStatus />);
  expect((await screen.findByText(/without naming a reason.*Admin → System/)).getAttribute("role")).toBe("status");
});

it("shows a status this console does not know, and survives a missing one", async () => {
  vi.mocked(api.getSystemStatus).mockResolvedValue(withLedger({ status: "warming_up", detail }));
  render(<IPFSReferenceLedgerStatus />);
  expect(await screen.findByText("warming up")).toBeTruthy();
  cleanup();
  vi.mocked(api.getSystemStatus).mockResolvedValue(withLedger({ detail } as unknown as SystemStatusComponent));
  render(<IPFSReferenceLedgerStatus />);
  // A missing status is not a server word: it reads as the translated "Unknown".
  expect((await screen.findByText("Unknown", { selector: "h2 ~ *" }))).toBeTruthy();
  expect(screen.queryByText("unknown")).toBeNull();
});

it("translates a missing status in the badge under the fr locale", async () => {
  vi.mocked(api.getSystemStatus).mockResolvedValue(withLedger({ detail } as unknown as SystemStatusComponent));
  render(<I18nProvider locale="fr" messages={fr}><IPFSReferenceLedgerStatus /></I18nProvider>);
  expect(await screen.findByText("Inconnu", { selector: "h2 ~ *" })).toBeTruthy();
});

it.each([
  ["enroller_stale", /section « Processes » dans Administration → System/],
  ["enroller_unverified", /section « Processes » dans Administration → System/],
  [undefined, /Administration → System pour/],
  ["new_reason", /Administration → System pour/],
])("names the System page as it appears (unlocalised) in fr for reason %s", async (reason, sentence) => {
  vi.mocked(api.getSystemStatus).mockResolvedValue(withLedger({ status: "degraded", detail: { ...detail, ...(reason ? { reason } : {}) } }));
  render(<I18nProvider locale="fr" messages={fr}><IPFSReferenceLedgerStatus /></I18nProvider>);
  expect(await screen.findByText(sentence)).toBeTruthy();
  expect(screen.queryByText(/Système|Processus/)).toBeNull();
});

it("names the System page as it appears in fr when the ledger is unreadable", async () => {
  vi.mocked(api.getSystemStatus).mockResolvedValue(withLedger({ status: "down" }));
  render(<I18nProvider locale="fr" messages={fr}><IPFSReferenceLedgerStatus /></I18nProvider>);
  expect((await screen.findByRole("alert")).textContent).toMatch(/Administration → System\.$/);
});

it("says when it last checked, and a failed refresh keeps that time", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const first = new Date("2026-12-06T09:15:30Z");
    vi.setSystemTime(first);
    render(<IPFSReferenceLedgerStatus />);
    const at = (d: Date) => `Checked at ${new Intl.DateTimeFormat("en", { timeStyle: "medium" }).format(d)}`;
    expect(await screen.findByText(at(first))).toBeTruthy();
    vi.setSystemTime(new Date("2026-12-06T09:20:00Z"));
    vi.mocked(api.getSystemStatus).mockRejectedValueOnce(new Error("boom"));
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await screen.findByRole("alert");
    expect(screen.getByText(at(first))).toBeTruthy();
    const third = new Date("2026-12-06T10:00:05Z");
    vi.setSystemTime(third);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByText(at(third))).toBeTruthy();
  } finally { vi.useRealTimers(); }
});

it("formats the checked-at time for the fr locale", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const when = new Date("2026-12-06T21:05:09Z");
    vi.setSystemTime(when);
    render(<I18nProvider locale="fr" messages={fr}><IPFSReferenceLedgerStatus /></I18nProvider>);
    expect(await screen.findByText(`Vérifié à ${new Intl.DateTimeFormat("fr", { timeStyle: "medium" }).format(when)}`)).toBeTruthy();
  } finally { vi.useRealTimers(); }
});

it("shows a visible busy state on Refresh while a request is in flight", async () => {
  render(<IPFSReferenceLedgerStatus />);
  const button = await screen.findByRole("button", { name: "Refresh" });
  expect(button.getAttribute("aria-disabled")).toBeNull();
  let resolve: (value: SystemStatus) => void = () => {};
  vi.mocked(api.getSystemStatus).mockReturnValueOnce(new Promise((r) => { resolve = r; }));
  fireEvent.click(button);
  expect(button.textContent).toBe("Refreshing…");
  expect(button.getAttribute("aria-disabled")).toBe("true");
  // A second click while busy does not start another request.
  fireEvent.click(button);
  expect(api.getSystemStatus).toHaveBeenCalledTimes(2);
  await act(async () => { resolve(withLedger({ status: "ok", detail })); });
  expect(button.textContent).toBe("Refresh");
  expect(button.getAttribute("aria-disabled")).toBeNull();
});

it("clamps the meter's value to the cap when today's reads passed it", async () => {
  vi.mocked(api.getSystemStatus).mockResolvedValue(withLedger({ status: "ok", detail: { ...detail, enrolment_bytes_today: String(40 * GIB) } }));
  render(<IPFSReferenceLedgerStatus />);
  expect((await screen.findByRole("meter")).getAttribute("aria-valuenow")).toBe(String(25 * GIB));
});

it("hides the swarm row when it is zero but keeps it in the cap arithmetic", async () => {
  vi.mocked(api.getSystemStatus).mockResolvedValue(withLedger({ status: "ok", detail: { ...detail, swarm_bytes_today: "0" } }));
  render(<IPFSReferenceLedgerStatus />);
  expect(await screen.findByText("2.0 GiB of 25.0 GiB (8%)")).toBeTruthy();
  expect(screen.queryByText("Swarm reads")).toBeNull();
});

it("keeps the last status on screen and focus on Refresh while refreshing", async () => {
  render(<IPFSReferenceLedgerStatus />);
  const button = await screen.findByRole("button", { name: "Refresh" });
  let resolve: (value: SystemStatus) => void = () => {};
  vi.mocked(api.getSystemStatus).mockReturnValueOnce(new Promise((r) => { resolve = r; }));
  button.focus();
  fireEvent.click(button);
  expect(screen.getByText("Pinned").nextSibling?.textContent).toBe("40");
  expect(document.activeElement).toBe(button);
  await act(async () => { resolve(withLedger({ status: "ok", detail: { ...detail, pins_pinned: "41" } })); });
  expect(screen.getByText("Pinned").nextSibling?.textContent).toBe("41");
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Refresh" }));
});

it("keeps the last status when a refresh fails", async () => {
  render(<IPFSReferenceLedgerStatus />);
  const button = await screen.findByRole("button", { name: "Refresh" });
  vi.mocked(api.getSystemStatus).mockRejectedValueOnce(new Error("boom"));
  fireEvent.click(button);
  expect((await screen.findByRole("alert")).textContent).toMatch(/showing the last status/);
  expect(screen.getByText("Pinned").nextSibling?.textContent).toBe("40");
});

it("reloads when the page says a settings save changed what it reports", async () => {
  const { rerender } = render(<IPFSReferenceLedgerStatus refreshKey={0} />);
  await screen.findByText("Healthy");
  vi.mocked(api.getSystemStatus).mockResolvedValue(withLedger({ status: "ok", detail: { ...detail, pins_pinned: "41", holdback_days: "14" } }));
  rerender(<IPFSReferenceLedgerStatus refreshKey={1} />);
  // The new numbers render, not merely a second fetch.
  await vi.waitFor(() => expect(screen.getByText("Pinned").nextSibling?.textContent).toBe("41"));
  expect(screen.getByText("14 days")).toBeTruthy();
  expect(api.getSystemStatus).toHaveBeenCalledTimes(2);
});

it("uses French units and number formatting under the fr locale", async () => {
  render(<I18nProvider locale="fr" messages={fr}><IPFSReferenceLedgerStatus /></I18nProvider>);
  expect(await screen.findByText(/^5,0\s?Gio sur 25,0\s?Gio \(20\s?%\)$/)).toBeTruthy();
});
