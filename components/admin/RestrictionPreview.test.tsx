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

const AT = "2026-12-01T00:00:00Z";
const previewed = (over: object = {}) => ({
  id: "u1", username: "again", display_name: "", created_at: AT, tier: "very_strong",
  match: { id: "u2", username: "gone", penalty: "ban", since: AT }, match_count: 1, confirmed: false, opened_after: true,
  shared: ["device", "network"], reporter_count: 0, dislike_count: 0, warned_at: null, lapses_at: null, ...over,
});
const answer = (over: object = {}) => ({
  penalised_count: 4, comparable_count: 4, very_strong_count: 1, moderate_count: 0, weak_count: 0,
  lapsed_count: 0, waiting_count: 0, accounts: [previewed()], ...over,
});
const row = async (name: string) => within((await screen.findByRole("link", { name })).closest("article")!);

beforeEach(() => previewRestrictions.mockReset().mockResolvedValue(answer()));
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
    r.getByText("Very strong match");
    r.getByText(/^Looks like @gone, banned/);
    r.getByText("Same device");
    r.getByText("Same wider network");
    r.getByText(/^Opened after that/);
    r.getByText(/^Would hide their comments/);
    expect(r.queryByText(/Reported by|disliked|Last warning|Forgiven|Also matches|marked them/)).toBeNull();
    expect(r.getByRole("link", { name: "Investigate: again" }).getAttribute("href")).toBe("/moderation/investigate/u1");
  });

  it("shows complaints, staff decisions and when a match is forgiven", async () => {
    previewRestrictions.mockResolvedValue(answer({
      accounts: [
        previewed({ tier: "moderate", match: { id: "u2", username: "gone", penalty: "suspension", since: AT }, match_count: 3, opened_after: false, lapses_at: AT }),
        previewed({ id: "u3", username: "loud", tier: "weak", shared: ["network"], reporter_count: 3, dislike_count: 1, warned_at: AT }),
        previewed({ id: "u4", username: "sure", shared: [], confirmed: true }),
      ],
    }));
    render(<RestrictionPreview />);
    const moderate = await row("@again");
    moderate.getByText(/@gone, suspended .* Also matches 2 other penalised accounts\./);
    moderate.getByText(/^Already existed then/);
    moderate.getByText(/^Would send their uploads to staff for review\. Forgiven on/);
    const weak = await row("@loud");
    weak.getByText("Reported by 3 people in the last 90 days");
    weak.getByText("Videos disliked by 1 person in the last 90 days");
    weak.getByText(/^Last warning, or end of a suspension/);
    (await row("@sure")).getByText("Staff marked them as the same person");
  });

  it("says what was left out", async () => {
    previewRestrictions.mockResolvedValue(answer({ comparable_count: 1, moderate_count: 120, waiting_count: 7, lapsed_count: 1 }));
    render(<RestrictionPreview />);
    await screen.findByText("Compared with 1 banned or suspended account.");
    screen.getByText(/^3 more have nothing recorded/);
    screen.getByText(/^7 weak matches/);
    screen.getByText(/^1 moderate match is already forgiven/);
    screen.getByText("Showing the first 1 of 121.");
  });

  it("does not claim more than it knows when nobody matches", async () => {
    previewRestrictions.mockResolvedValue(answer({ very_strong_count: 0, accounts: [] }));
    render(<RestrictionPreview />);
    await screen.findByText("Nobody would be restricted");
    screen.getByText(/does not rule it out/);
    expect(screen.queryByText(/Showing the first|have nothing recorded/)).toBeNull();
  });

  it("asks again only when told to, since each time is recorded", async () => {
    previewRestrictions.mockRejectedValueOnce(new Error("x"));
    render(<RestrictionPreview />);
    await screen.findByText("Could not run the checks.");
    expect(previewRestrictions).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: /again|retry/i }));
    fireEvent.click(await screen.findByRole("button", { name: "Check again" }));
    await waitFor(() => expect(previewRestrictions).toHaveBeenCalledTimes(3));
  });
});
