// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError, api, type InstanceSetting, type InstanceSettingsResponse } from "@/lib/api";
import { refreshInstanceFeatures } from "@/lib/instance-features";
import { IPFSReferenceSettingsForm } from "./IPFSReferenceSettingsForm";
vi.mock("@/lib/instance-features", () => ({ refreshInstanceFeatures: vi.fn() }));

// The four keys and bounds are vidra-core internal/instancesettings/service.go:
// holdback 0..365 days, daily cap >= 1 GiB, viewer ceiling >= 125000 B/s (1 Mbit/s).
const row = (key: string, value: number | boolean): InstanceSetting => ({
  key, type: typeof value === "boolean" ? "bool" : "int", value, default: value,
  overridden: false, page: "advanced", section: "ipfs_reference",
});
const doc = (over: Record<string, number | boolean> = {}): InstanceSettingsResponse => ({
  settings: [
    row("instance_name", 0),
    row("ipfs_reference_holdback_days", 7),
    row("ipfs_reference_daily_budget_bytes", 25 * 1024 ** 3),
    row("ipfs_reference_gateway_bytes_per_second", 12_500_000),
    row("player_ipfs_verified_default", false),
  ].map((s) => (s.key in over ? { ...s, value: over[s.key] } : s)),
});

beforeEach(() => {
  vi.spyOn(api, "getInstanceSettings").mockResolvedValue(doc());
  vi.spyOn(api, "updateInstanceSettings").mockImplementation(async (patch) => doc(patch as Record<string, number | boolean>));
  vi.spyOn(api, "getInstance").mockResolvedValue(instance(true));
});
const instance = (on: boolean | undefined) =>
  (on === undefined ? {} : { ipfs_playback: { reference_enrolment: on, verified_default: false, holdback_days: 7 } }) as Awaited<ReturnType<typeof api.getInstance>>;
const save = () => fireEvent.click(screen.getByRole("button", { name: "Save verified playback settings" }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("shows each stored value in readable units", async () => {
  render(<IPFSReferenceSettingsForm />);
  expect((await screen.findByLabelText("Hold-back (days)") as HTMLInputElement).value).toBe("7");
  expect((screen.getByLabelText("Daily cap (GiB/day)") as HTMLInputElement).value).toBe("25");
  expect((screen.getByLabelText("Viewer throughput ceiling (Mbit/s)") as HTMLInputElement).value).toBe("100");
  expect((screen.getByRole("checkbox", { name: /Make verified IPFS the default/ }) as HTMLInputElement).checked).toBe(false);
});

it("round-trips every setting, sending only changed keys in the contract's units", async () => {
  render(<IPFSReferenceSettingsForm />);
  fireEvent.change(await screen.findByLabelText("Hold-back (days)"), { target: { value: "0" } });
  fireEvent.change(screen.getByLabelText("Daily cap (GiB/day)"), { target: { value: "1.5" } });
  fireEvent.change(screen.getByLabelText("Viewer throughput ceiling (Mbit/s)"), { target: { value: "40" } });
  fireEvent.click(screen.getByRole("checkbox", { name: /Make verified IPFS the default/ }));
  fireEvent.click(screen.getByRole("button", { name: "Save verified playback settings" }));
  await waitFor(() => expect(api.updateInstanceSettings).toHaveBeenCalledWith({
    ipfs_reference_holdback_days: 0,
    ipfs_reference_daily_budget_bytes: 1.5 * 1024 ** 3,
    ipfs_reference_gateway_bytes_per_second: 5_000_000,
    player_ipfs_verified_default: true,
  }));
  await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Verified playback settings saved."));
  // The server's answer is adopted: the draft now reads back what was stored.
  expect((screen.getByLabelText("Daily cap (GiB/day)") as HTMLInputElement).value).toBe("1.5");
  expect((screen.getByLabelText("Viewer throughput ceiling (Mbit/s)") as HTMLInputElement).value).toBe("40");
});

it("sends only the key that changed, leaving untouched values as stored", async () => {
  render(<IPFSReferenceSettingsForm />);
  fireEvent.change(await screen.findByLabelText("Hold-back (days)"), { target: { value: "14" } });
  fireEvent.click(screen.getByRole("button", { name: "Save verified playback settings" }));
  await waitFor(() => expect(api.updateInstanceSettings).toHaveBeenCalledWith({ ipfs_reference_holdback_days: 14 }));
});

it.each([
  ["Hold-back (days)", "366"],
  ["Hold-back (days)", "-1"],
  ["Hold-back (days)", "2.5"],
  ["Daily cap (GiB/day)", "0.5"],
  ["Daily cap (GiB/day)", ""],
  ["Viewer throughput ceiling (Mbit/s)", "0.5"],
])("rejects %s = %j before sending anything", async (label, value) => {
  render(<IPFSReferenceSettingsForm />);
  fireEvent.change(await screen.findByLabelText(label), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "Save verified playback settings" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/within the limits/);
  expect(api.updateInstanceSettings).not.toHaveBeenCalled();
});

it("shows the server's field error when it refuses a value", async () => {
  vi.mocked(api.updateInstanceSettings).mockRejectedValue(new ApiError({
    status: 422, code: "validation_error", message: "invalid",
    fields: [{ field: "ipfs_reference_daily_budget_bytes", message: "must be at least 1073741824" }],
  }));
  render(<IPFSReferenceSettingsForm />);
  fireEvent.change(await screen.findByLabelText("Daily cap (GiB/day)"), { target: { value: "2" } });
  fireEvent.click(screen.getByRole("button", { name: "Save verified playback settings" }));
  expect((await screen.findByRole("alert")).textContent).toContain("must be at least 1073741824");
});

it("says the server lacks the settings instead of rendering empty fields", async () => {
  vi.mocked(api.getInstanceSettings).mockResolvedValue({ settings: [row("instance_name", 0)] });
  render(<IPFSReferenceSettingsForm />);
  expect(await screen.findByText(/This server does not offer verified IPFS playback settings/)).toBeTruthy();
  expect(screen.queryByLabelText("Hold-back (days)")).toBeNull();
});

it("offers a retry when the settings cannot be loaded", async () => {
  vi.mocked(api.getInstanceSettings).mockRejectedValueOnce(new Error("boom"));
  render(<IPFSReferenceSettingsForm />);
  fireEvent.click(await screen.findByRole("button", { name: /Retry|Try again/ }));
  expect(await screen.findByLabelText("Hold-back (days)")).toBeTruthy();
});

it("displays what the server stored, not what was typed", async () => {
  // The server normalises 1.5 GiB to 3 GiB: the form must show the answer.
  vi.mocked(api.updateInstanceSettings).mockResolvedValue(doc({ ipfs_reference_daily_budget_bytes: 3 * 1024 ** 3 }));
  render(<IPFSReferenceSettingsForm />);
  fireEvent.change(await screen.findByLabelText("Daily cap (GiB/day)"), { target: { value: "1.5" } });
  save();
  await waitFor(() => expect((screen.getByLabelText("Daily cap (GiB/day)") as HTMLInputElement).value).toBe("3"));
});

it("never re-sends a stored value whose GiB display is rounded", async () => {
  vi.mocked(api.getInstanceSettings).mockResolvedValue(doc({ ipfs_reference_daily_budget_bytes: 1_500_000_000 }));
  render(<IPFSReferenceSettingsForm />);
  fireEvent.change(await screen.findByLabelText("Hold-back (days)"), { target: { value: "3" } });
  save();
  await waitFor(() => expect(api.updateInstanceSettings).toHaveBeenCalled());
  expect(vi.mocked(api.updateInstanceSettings).mock.calls[0][0]).toEqual({ ipfs_reference_holdback_days: 3 });
});

it.each([[false], [undefined]])("says the server feature is off when reference_enrolment is %s", async (on) => {
  vi.mocked(api.getInstance).mockResolvedValue(instance(on));
  render(<IPFSReferenceSettingsForm />);
  expect((await screen.findByText(/Verified IPFS playback is off on this server\./)).textContent).toMatch(/IPFS_VERIFIED_PLAYBACK; it cannot be switched on here\. These values are stored and apply when it is turned on\./);
});

it("says the server feature is on", async () => {
  render(<IPFSReferenceSettingsForm />);
  expect(await screen.findByText("Verified IPFS playback is enabled on this server.")).toBeTruthy();
});

it("re-reads the stored values after a save whose outcome is unknown", async () => {
  vi.mocked(api.updateInstanceSettings).mockRejectedValue(new ApiError({ status: 504, code: "timeout", message: "timeout" }));
  render(<IPFSReferenceSettingsForm />);
  fireEvent.change(await screen.findByLabelText("Hold-back (days)"), { target: { value: "30" } });
  save();
  expect((await screen.findByRole("alert")).textContent).toBe("Some values may have been saved; showing what is stored.");
  await waitFor(() => expect((screen.getByLabelText("Hold-back (days)") as HTMLInputElement).value).toBe("7"));
  expect(api.getInstanceSettings).toHaveBeenCalledTimes(2);
});

it("says there is nothing to save, and clears a notice once the admin edits again", async () => {
  render(<IPFSReferenceSettingsForm />);
  await screen.findByLabelText("Hold-back (days)");
  save();
  expect(api.updateInstanceSettings).not.toHaveBeenCalled();
  expect(screen.getByRole("status").textContent).toBe("Nothing to save.");
  fireEvent.change(screen.getByLabelText("Hold-back (days)"), { target: { value: "8" } });
  expect(screen.getByRole("status").textContent).toBe("");
});

it("shows each default in the hint and ties the checkbox to its hint", async () => {
  render(<IPFSReferenceSettingsForm />);
  expect((await screen.findByText(/Default: 25\./)).textContent).toMatch(/Viewer playback through this site is not counted/);
  const box = screen.getByRole("checkbox", { name: /Make verified IPFS the default/ });
  const hint = document.getElementById(box.getAttribute("aria-describedby") ?? "");
  expect(hint?.textContent).toMatch(/Default: off\./);
});

it("says it could not check the server feature when the instance read fails", async () => {
  vi.mocked(api.getInstance).mockRejectedValue(new Error("boom"));
  render(<IPFSReferenceSettingsForm />);
  expect(await screen.findByText("Could not check whether verified IPFS playback is on.")).toBeTruthy();
});

it("refreshes the cached instance features and tells the page after a save", async () => {
  vi.mocked(refreshInstanceFeatures).mockClear();
  const onSaved = vi.fn();
  render(<IPFSReferenceSettingsForm onSaved={onSaved} />);
  fireEvent.click(await screen.findByRole("checkbox", { name: /Make verified IPFS the default/ }));
  save();
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  expect(refreshInstanceFeatures).toHaveBeenCalledTimes(1);
});

it.each([
  ["a timeout", new ApiError({ status: 504, code: "timeout", message: "timeout" })],
  ["a server error", new ApiError({ status: 500, code: "internal", message: "boom" })],
  ["a network failure", new TypeError("Failed to fetch")],
])("after %s, still refreshes the cached features and tells the page, since a write may have landed", async (_name, failure) => {
  vi.mocked(refreshInstanceFeatures).mockClear();
  vi.mocked(api.updateInstanceSettings).mockRejectedValue(failure);
  const onSaved = vi.fn();
  render(<IPFSReferenceSettingsForm onSaved={onSaved} />);
  fireEvent.change(await screen.findByLabelText("Hold-back (days)"), { target: { value: "30" } });
  save();
  expect((await screen.findByRole("alert")).textContent).toBe("Some values may have been saved; showing what is stored.");
  expect(onSaved).toHaveBeenCalledTimes(1);
  expect(refreshInstanceFeatures).toHaveBeenCalledTimes(1);
});

it("does not tell the page about a save the server refused outright", async () => {
  vi.mocked(refreshInstanceFeatures).mockClear();
  vi.mocked(api.updateInstanceSettings).mockRejectedValue(new ApiError({ status: 422, code: "validation", message: "bad" }));
  const onSaved = vi.fn();
  render(<IPFSReferenceSettingsForm onSaved={onSaved} />);
  fireEvent.change(await screen.findByLabelText("Hold-back (days)"), { target: { value: "30" } });
  save();
  await screen.findByRole("alert");
  expect(onSaved).not.toHaveBeenCalled();
  expect(refreshInstanceFeatures).not.toHaveBeenCalled();
});

it("clears the uncertain-save warning on the next edit", async () => {
  vi.mocked(api.updateInstanceSettings).mockRejectedValue(new ApiError({ status: 504, code: "timeout", message: "timeout" }));
  render(<IPFSReferenceSettingsForm />);
  fireEvent.change(await screen.findByLabelText("Hold-back (days)"), { target: { value: "30" } });
  save();
  await screen.findByRole("alert");
  await waitFor(() => expect((screen.getByLabelText("Hold-back (days)") as HTMLInputElement).value).toBe("7"));
  fireEvent.change(screen.getByLabelText("Hold-back (days)"), { target: { value: "9" } });
  expect(screen.queryByRole("alert")).toBeNull();
});

it("keeps the status live region rendered while it is empty", async () => {
  render(<IPFSReferenceSettingsForm />);
  await screen.findByLabelText("Hold-back (days)");
  const region = screen.getByRole("status");
  expect(region.textContent).toBe("");
  expect(region.className).not.toMatch(/(^|\s)(hidden|empty:hidden)(\s|$)/);
});
