// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  investigateAccount: vi.fn(),
  reviewAccountLink: vi.fn(),
  clearAccountLinkReview: vi.fn(),
  listAccountSanctions: vi.fn(),
}));

vi.mock("next/navigation", async () => (await import("@/lib/test-navigation")).navigationMock);
vi.mock("@/components/RoleGate", () => ({ RoleGate: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock("@/components/auth/AuthProvider", () => ({ useSession: () => ({ user: { username: "mo", role: "moderator" } }) }));
vi.mock("@/lib/api", () => ({ api: mocks, errorMessage: (_e: unknown, fallback: string) => fallback }));

import { AccountInvestigation } from "@/components/admin/AccountInvestigation";

const AT = "2026-12-01T00:00:00Z";
const account = (over: object = {}) => ({
  id: "u1", username: "uma", display_name: "", role: "user", is_owner: false, is_active: true,
  created_at: AT, banned_at: null, suspended_until: null, ...over,
});
const evidence = (over: object = {}) => ({ kind: "device", shared_count: 1, account_count: 2, last_seen_at: AT, other_last_seen_at: AT, ...over });
const banned = {
  account: account({ id: "u2", username: "vic", is_active: false, banned_at: AT }),
  strength: "strong",
  evidence: [evidence(), evidence({ kind: "network", shared_count: 3, account_count: 9 })],
  review: null,
};
const answer = (over: object = {}) => ({
  account: account(), devices: [{ label: "Chrome on macOS", first_seen_at: AT, last_seen_at: AT }],
  recorded_count: 5, too_common_count: 0, linked: [banned], linked_total: 1, includes_staff: true, ...over,
});

beforeEach(() => {
  mocks.investigateAccount.mockReset().mockResolvedValue(answer());
  mocks.reviewAccountLink.mockReset().mockResolvedValue(undefined);
  mocks.clearAccountLinkReview.mockReset().mockResolvedValue(undefined);
  mocks.listAccountSanctions.mockReset().mockResolvedValue({ sanctions: [] });
});
afterEach(cleanup);

describe("AccountInvestigation", () => {
  it("shows who is linked, how strongly and why", async () => {
    render(<AccountInvestigation userId="u1" />);
    const link = await screen.findByRole("link", { name: "@vic" });
    expect(link.getAttribute("href")).toBe("/moderation/investigate/u2");
    const row = within(link.closest("article")!);
    row.getByText("Strong match");
    row.getByText("Banned");
    row.getByText("Same device");
    row.getByText(/used only by these two accounts/);
    row.getByText("3 wider networks in common");
    row.getByText(/used by 9 accounts/);
    screen.getByText("Chrome on macOS");
    expect(screen.queryByText(/only shown to administrators/)).toBeNull();
  });

  it("records a decision and withdraws it, without another audited lookup", async () => {
    render(<AccountInvestigation userId="u1" />);
    const same = await screen.findByRole("button", { name: "Same person: vic" });
    fireEvent.click(same);
    await screen.findByText(/Marked as the same person by mo/);
    expect(mocks.reviewAccountLink).toHaveBeenCalledWith("u1", "u2", "confirmed");
    expect(same.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Not the same person: vic" }));
    await screen.findByText(/Marked as different people by mo/);

    fireEvent.click(screen.getByRole("button", { name: "Not the same person: vic" }));
    await waitFor(() => expect(screen.queryByText(/Marked as/)).toBeNull());
    expect(mocks.clearAccountLinkReview).toHaveBeenCalledWith("u1", "u2");
    expect(mocks.investigateAccount).toHaveBeenCalledTimes(1);
  });

  it("says so when a decision was not saved", async () => {
    mocks.reviewAccountLink.mockRejectedValue(new Error("x"));
    render(<AccountInvestigation userId="u1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Same person: vic" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Could not save the decision.");
    expect(screen.queryByText(/Marked as/)).toBeNull();
  });

  it("tells no match apart from nothing to compare", async () => {
    mocks.investigateAccount.mockResolvedValue(answer({ linked: [], linked_total: 0 }));
    render(<AccountInvestigation userId="u1" />);
    await screen.findByText(/That does not rule one out/);
    cleanup();
    mocks.investigateAccount.mockResolvedValue(answer({ linked: [], linked_total: 0, recorded_count: 0 }));
    render(<AccountInvestigation userId="u1" />);
    await screen.findByText(/nothing to compare/);
  });

  it("admits what was left out", async () => {
    mocks.investigateAccount.mockResolvedValue(answer({ linked_total: 140, too_common_count: 2, includes_staff: false }));
    render(<AccountInvestigation userId="u1" />);
    await screen.findByText("Showing the first 1 of 140.");
    screen.getByText(/2 devices or connections were left out/);
    screen.getByText(/only shown to administrators/);
  });

  it("keeps a decision whose evidence has expired", async () => {
    const review = { verdict: "confirmed", decided_by: null, decided_at: AT };
    mocks.investigateAccount.mockResolvedValue(answer({ linked: [{ ...banned, strength: null, evidence: [], review }] }));
    render(<AccountInvestigation userId="u1" />);
    await screen.findByText(/no longer have anything recorded in common/);
    screen.getByText(/same person by former staff member/);
  });
});
