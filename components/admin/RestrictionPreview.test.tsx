// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const previewRestrictions = vi.hoisted(() => vi.fn());
const gate = vi.hoisted(() => ({ minRole: "" }));

vi.mock("next/navigation", async () => (await import("@/lib/test-navigation")).navigationMock);
vi.mock("@/components/RoleGate", () => ({
  RoleGate: ({ children, minRole }: { children: ReactNode; minRole: string }) => {
    gate.minRole = minRole;
    return <>{children}</>;
  },
}));
vi.mock("@/lib/api", () => ({ api: { previewRestrictions }, ApiError: class extends Error {}, errorMessage: (_e: unknown, f: string) => f }));

import { RestrictionPreview, RestrictionPreviewHeader } from "@/components/admin/RestrictionPreview";

// Noon, so the day is the same in every time zone these run in. All different, so
// a date shown in the wrong place is noticed.
const day = (d: number) => `2026-12-${String(d).padStart(2, "0")}T12:00:00Z`;
const match = { id: "u2", username: "gone", penalty: "ban", since: day(3), first_penalised_at: day(3) };
const previewed = (over: object = {}) => ({
  id: "u1", username: "again", display_name: "", created_at: day(5), tier: "very_strong",
  match, match_count: 1, confirmed: false, opened_after: true,
  shared: ["device", "network"], reporter_count: 0, dislike_count: 0, warned_at: null, lapses_at: null, ...over,
});
const answer = (over: object = {}) => ({
  penalised_count: 4, comparable_count: 4, very_strong_count: 1, moderate_count: 0, weak_count: 0,
  lapsed_count: 0, waiting_count: 0, accounts: [previewed()], severe_spam_count: 0, severe_spam_accounts: [], ...over,
});
const row = async (name: string) => within((await screen.findByRole("link", { name })).closest("article")!);

beforeEach(() => {
  previewRestrictions.mockReset().mockResolvedValue(answer());
});
afterEach(cleanup);

describe("RestrictionPreview", () => {
  it("says that it restricts nobody, and is for staff", async () => {
    render(<><RestrictionPreviewHeader /><RestrictionPreview /></>);
    screen.getByText(/nobody on this page is restricted by it/);
    await row("@again");
    expect(gate.minRole).toBe("moderator");
  });

  it("shows who would be restricted, how and why", async () => {
    render(<RestrictionPreview />);
    const r = await row("@again");
    r.getByText("Would be limited");
    r.getByText(/^Looks like @gone, banned Dec 3, 2026/);
    r.getByText("Same device");
    r.getByText("Same wider network");
    r.getByText(/^Opened after that began, Dec 5, 2026/);
    r.getByText(/^Would hide their comments/);
    expect(r.queryByText(/Reported by|disliked|Last warning|stops counting|without a break|Also matches|marked them/)).toBeNull();
    expect(r.getByRole("link", { name: "Investigate: again" }).getAttribute("href")).toBe("/moderation/investigate/u1");
  });

  it("shows complaints, staff decisions and when a match is forgiven", async () => {
    previewRestrictions.mockResolvedValue(answer({
      accounts: [
        previewed({ tier: "moderate", match: { ...match, penalty: "suspension", first_penalised_at: day(1) }, match_count: 3, opened_after: false, lapses_at: day(28) }),
        previewed({ id: "u3", username: "loud", tier: "weak", shared: ["network"], reporter_count: 3, dislike_count: 1, warned_at: day(9) }),
        previewed({ id: "u4", username: "sure", shared: [], confirmed: true }),
      ],
    }));
    render(<RestrictionPreview />);
    const moderate = await row("@again");
    moderate.getByText(/@gone, suspended Dec 3, 2026.* Also matches 2 other penalised accounts\./);
    moderate.getByText(/^Already existed when that began, opened Dec 5, 2026/);
    moderate.getByText(/^@gone has been suspended or banned without a break since Dec 1, 2026/);
    moderate.getByText(/^Would send their uploads to staff for review\. The match alone stops counting on Dec 28, 2026/);
    const weak = await row("@loud");
    weak.getByText("Reported by 3 people in the last 90 days");
    weak.getByText("Videos disliked by 1 person in the last 90 days");
    weak.getByText(/^Last warning, or end of a suspension: Dec 9, 2026/);
    (await row("@sure")).getByText("Staff marked them as the same person");
  });

  it("shows who would be put up for suspension over spam, and on what grounds", async () => {
    const spammer = { id: "u9", username: "buy", display_name: "Buy Now", created_at: day(2), reporter_count: 3, report_count: 4, last_reported_at: day(20) };
    previewRestrictions.mockResolvedValue(answer({ very_strong_count: 0, accounts: [], severe_spam_count: 120, severe_spam_accounts: [spammer] }));
    render(<RestrictionPreview />);
    const r = await row("@buy");
    r.getByText("Severe spammer");
    r.getByText("3 different people reported them as “Spam or misleading”, and staff accepted those reports.");
    r.getByText(/^4 accepted reports in the last 30 days, the latest filed Dec 20, 2026/);
    r.getByText(/^Account opened Dec 2, 2026/);
    r.getByText("Would ask a moderator to confirm a suspension.");
    expect(r.getByRole("link", { name: "Investigate: buy" }).getAttribute("href")).toBe("/moderation/investigate/u9");
    screen.getByText("Showing the first 1 of 120 severe spammers.");
    expect(screen.queryByText("Nobody would be restricted")).toBeNull();
  });

  it("still works with a core that does not know about spam yet", async () => {
    previewRestrictions.mockResolvedValue(answer({ severe_spam_count: undefined, severe_spam_accounts: undefined }));
    render(<RestrictionPreview />);
    await row("@again");
  });

  it("says what was left out", async () => {
    previewRestrictions.mockResolvedValue(answer({ comparable_count: 1, moderate_count: 120, waiting_count: 7, lapsed_count: 1 }));
    render(<RestrictionPreview />);
    await screen.findByText("Compared with 1 banned or suspended account.");
    screen.getByText(/^3 more have nothing recorded/);
    screen.getByText(/^7 accounts with only a connection/);
    screen.getByText(/^1 account that shared a device is already forgiven/);
    screen.getByText("Showing the first 1 of 121.");
  });

  it("does not claim more than it knows when nobody matches", async () => {
    previewRestrictions.mockResolvedValue(answer({ very_strong_count: 0, accounts: [] }));
    render(<RestrictionPreview />);
    await screen.findByText("Nobody would be restricted");
    screen.getByText(/does not rule out someone coming back/);
    expect(screen.queryByText(/Showing the first|have nothing recorded/)).toBeNull();
  });

  it("asks again only when told to, since each time is recorded", async () => {
    previewRestrictions.mockRejectedValueOnce(new Error("x"));
    render(<RestrictionPreview />);
    await screen.findByText("Could not run the checks.");
    expect(previewRestrictions).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: /again|retry/i }));
    const again = await screen.findByRole("button", { name: "Check again" });
    again.focus();
    previewRestrictions.mockResolvedValue(answer({ accounts: [previewed({ username: "later" })] }));
    fireEvent.click(again);
    fireEvent.click(again); // already checking
    await row("@later");
    expect(previewRestrictions).toHaveBeenCalledTimes(3);
    // The button stays, with the focus, and what happened is said.
    expect(document.activeElement).toBe(again);
    await screen.findByText(/^Checked .*\d/);
    previewRestrictions.mockRejectedValueOnce(new Error("x"));
    fireEvent.click(again);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Could not run the checks."));
    screen.getByRole("link", { name: "@later" });
    expect(previewRestrictions).toHaveBeenCalledTimes(4);
  });
});
