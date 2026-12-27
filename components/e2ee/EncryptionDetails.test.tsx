// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EncryptionDetails } from "./EncryptionDetails";
import { DevicesView } from "./DevicesView";
import DevicesPage from "@/app/settings/devices/page";
import { api } from "@/lib/api";
import { deviceNumber } from "@/lib/e2ee/device-number";
import { en } from "@/lib/i18n/en";
import { fr } from "@/lib/i18n/fr";

const engine = {
  localFingerprint: vi.fn(async () => ({ device_id: "d1", device_name: "this browser", identity_key: "ik-me", fingerprint: "AAAABBBBCCCCDDDD" })),
  peerFingerprints: vi.fn(async () => [
    { device_id: "d2", identity_key: "ik-ana-1", fingerprint: "EEEEFFFFGGGGHHHH" },
    { device_id: "d3", identity_key: "ik-ana-2", fingerprint: "IIIIJJJJKKKKLLLL" },
  ]),
};
vi.mock("@/lib/e2ee/engine", () => ({ getEngine: async () => engine }));
vi.mock("@/components/auth/AuthProvider", () => ({ useSession: () => ({ status: "authed", user: { id: "me" } }) }));
vi.mock("./HistoryRecovery", () => ({ HistoryRecovery: () => null }));
vi.mock("./HistoryTransfer", () => ({ HistoryTransfer: () => null }));
vi.mock("@/lib/api", async original => ({
  ...await original<typeof import("@/lib/api")>(),
  api: { listMyE2EEDevices: vi.fn(async () => ({ devices: [{ id: "d9", device_name: "Old laptop", identity_key: "ik", signing_key: "AAAABBBBCCCCDDDD", created_at: "2026-09-01T00:00:00Z", last_seen_at: "2026-09-02T00:00:00Z" }] })) },
}));
void api;
afterEach(() => { cleanup(); vi.clearAllMocks(); });

// What the product may say about encryption is bounded by what the code does.
// These phrases promised more: the server chooses which app and which device
// list each person gets, so it is trusted for both.
const OVERCLAIMS = [/only you\b/i, /no one is intercepting/i, /personne n.intercepte/i, /seuls? (vous|toi)\b/i];

describe("encryption details", () => {
  it("is one quiet row until asked for", () => {
    render(<EncryptionDetails recipientId="ana" />);
    const toggle = screen.getByRole("button", { name: "Encryption" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText(/can't read/)).toBeNull();
    expect(engine.peerFingerprints).not.toHaveBeenCalled();
  });

  it("says what the server can and cannot do, and keeps device numbers under Advanced", async () => {
    render(<EncryptionDetails recipientId="ana" />);
    fireEvent.click(screen.getByRole("button", { name: "Encryption" }));
    expect(screen.getByText(/stores them in a form it can't read/)).toBeTruthy();
    expect(screen.getByText(/It can see who you message and when/)).toBeTruthy();
    expect(screen.getByText(/trusting whoever runs it not to tamper with either/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Manage message backup" })).toBeTruthy();
    // Device numbers are for people who go looking; nothing is fetched before then.
    expect(engine.peerFingerprints).not.toHaveBeenCalled();
    const advanced = screen.getByRole("button", { name: "Advanced" });
    expect(advanced.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(advanced);
    // The other person's devices are numbered: what they are called is theirs to see.
    expect(await screen.findByText("Their device 1")).toBeTruthy();
    expect(screen.getByText("Their device 2")).toBeTruthy();
    expect(screen.getByText(/not, on its own, proof that a conversation is private/)).toBeTruthy();
    expect(engine.peerFingerprints).toHaveBeenCalledWith("ana");
  });

  // The number two people compare covers both of a device's keys: the one
  // sessions are made with and the one it signs with. Shown from the signing
  // key alone, it would still match after the other had been swapped.
  it("shows each device's number from both of its keys, the same on both sides", async () => {
    render(<EncryptionDetails recipientId="ana" />);
    fireEvent.click(screen.getByRole("button", { name: "Encryption" }));
    fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
    expect(await screen.findByText(await deviceNumber("ik-me", "AAAABBBBCCCCDDDD"))).toBeTruthy();
    expect(await screen.findByText(await deviceNumber("ik-ana-1", "EEEEFFFFGGGGHHHH"))).toBeTruthy();
    expect(await screen.findByText(await deviceNumber("ik-ana-2", "IIIIJJJJKKKKLLLL"))).toBeTruthy();
    // The owner's device list shows the very number the other person sees for that device.
    cleanup();
    render(<DevicesView />);
    expect(await screen.findByText(await deviceNumber("ik", "AAAABBBBCCCCDDDD"))).toBeTruthy();
    expect(screen.queryByText("AAAA BBBB CCCC DDDD")).toBeNull();
  });

  // The row for the browser in use is shown from the keys the browser holds,
  // as the thread panel already does, so the two places give one number for
  // it. Every other row is shown from the keys the device list gives.
  it("shows this browser's own row from the keys the browser holds", async () => {
    vi.mocked(api.listMyE2EEDevices).mockResolvedValueOnce({ devices: [
      { id: "d1", user_id: "me", device_name: "This browser", identity_key: "ik-listed", signing_key: "MMMMNNNNOOOOPPPP", created_at: "2026-09-03T00:00:00Z", last_seen_at: "2026-09-04T00:00:00Z" },
      { id: "d9", user_id: "me", device_name: "Old laptop", identity_key: "ik-old", signing_key: "QQQQRRRRSSSSTTTT", created_at: "2026-09-01T00:00:00Z", last_seen_at: "2026-09-02T00:00:00Z" },
    ] });
    render(<DevicesView />);
    await screen.findByText("This device");
    const row = (name: string) => within(screen.getByText(name).closest("li")!);
    const own = row("This browser");
    expect(await own.findByText(await deviceNumber("ik-me", "AAAABBBBCCCCDDDD"))).toBeTruthy();
    expect(own.queryByText(await deviceNumber("ik-listed", "MMMMNNNNOOOOPPPP"))).toBeNull();
    expect(await row("Old laptop").findByText(await deviceNumber("ik-old", "QQQQRRRRSSSSTTTT"))).toBeTruthy();
    // One name for the number, here and in the thread panel.
    expect(own.getByText("Device number")).toBeTruthy();
    expect(screen.queryByText("Safety number")).toBeNull();
  });

  it("keeps the listed keys when this browser has no device of its own", async () => {
    engine.localFingerprint.mockResolvedValueOnce(null as never);
    render(<DevicesView />);
    expect(await screen.findByText(await deviceNumber("ik", "AAAABBBBCCCCDDDD"))).toBeTruthy();
    expect(screen.queryByText("This device")).toBeNull();
  });

  it("describes the number by one name on the devices page and in the settings index", () => {
    const { container } = render(<DevicesPage />);
    expect(container.textContent).toMatch(/compare a device.s number/);
    expect(container.textContent).not.toMatch(/safety number/i);
    expect(en["settings.nav.devices.desc"]).not.toMatch(/safety number/i);
    expect(en["settings.devices.number"]).toBe("Device number");
    expect(fr["settings.devices.number"]).toBeTruthy();
  });

  it("never renders an overclaim, at any depth", async () => {
    const { container } = render(<EncryptionDetails recipientId="ana" />);
    fireEvent.click(screen.getByRole("button", { name: "Encryption" }));
    fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
    await screen.findByText("Their device 1");
    for (const claim of OVERCLAIMS) expect(container.textContent).not.toMatch(claim);
  });

  it("warns that removing a device also takes its sent messages from the other person", async () => {
    render(<DevicesView />);
    fireEvent.click(await screen.findByRole("button", { name: "Remove device Old laptop" }));
    expect(screen.getByText(/messages it sent also disappear from the other person.s conversation/)).toBeTruthy();
  });

  it("describes the devices page without promising that a match rules out interception", () => {
    const { container } = render(<DevicesPage />);
    expect(container.textContent).toMatch(/shown the same devices/);
    for (const claim of OVERCLAIMS) expect(container.textContent).not.toMatch(claim);
  });

  it.each([["en", en], ["fr", fr]] as const)("the %s catalogue makes no overclaim about secure messaging", (_, catalog) => {
    const secure = Object.entries(catalog).filter(([key]) => key.startsWith("settings.secure.") || key.startsWith("settings.nav.devices."));
    expect(secure.length).toBeGreaterThan(10);
    for (const [key, text] of secure) for (const claim of OVERCLAIMS) expect(`${key}: ${JSON.stringify(text)}`).not.toMatch(claim);
  });
});
