// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  investigateAccount: vi.fn(),
  reviewAccountLink: vi.fn(),
  clearAccountLinkReview: vi.fn(),
  deleteReport: vi.fn(),
  listAccountSanctions: vi.fn(),
  createAccountSanction: vi.fn(),
}));

const viewer = vi.hoisted(() => ({ username: "mo", role: "moderator" }));

vi.mock("next/navigation", async () => (await import("@/lib/test-navigation")).navigationMock);
vi.mock("@/components/RoleGate", () => ({ RoleGate: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock("@/components/auth/AuthProvider", () => ({ useSession: () => ({ user: viewer }) }));
vi.mock("@/lib/api", () => ({
  api: mocks,
  ApiError: class ApiError extends Error {
    status: number;
    constructor({ status }: { status: number }) {
      super("x");
      this.status = status;
    }
  },
  errorMessage: (_e: unknown, fallback: string) => fallback,
}));

import { AccountInvestigation } from "@/components/admin/AccountInvestigation";
import { ApiError } from "@/lib/api";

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
  recorded_count: 5, too_common_count: 0, linked: [banned], linked_total: 1, includes_staff: true,
  upheld_reports: [], upheld_report_total: 0, recent_reporter_count: 0, ...over,
});

beforeEach(() => {
  viewer.role = "moderator";
  mocks.deleteReport.mockReset();
  mocks.investigateAccount.mockReset().mockResolvedValue(answer());
  mocks.reviewAccountLink.mockReset().mockResolvedValue(undefined);
  mocks.clearAccountLinkReview.mockReset().mockResolvedValue(undefined);
  mocks.listAccountSanctions.mockReset().mockResolvedValue({ sanctions: [] });
});
afterEach(cleanup);

describe("AccountInvestigation", () => {
  it("lists upheld reports, also when what was reported is gone", async () => {
    const report = { target_type: "video", predefined_reasons: ["spamOrMisleading"], reported_at: AT, upheld_at: AT };
    mocks.investigateAccount.mockResolvedValue(
      answer({
        upheld_reports: [{ ...report, report_id: "r1", report_exists: true }, { ...report, target_type: "comment", predefined_reasons: [], report_id: "r2", report_exists: false }],
        upheld_report_total: 60,
        recent_reporter_count: 2,
      }),
    );
    render(<AccountInvestigation userId="u1" />);
    const box = within(await screen.findByRole("region", { name: "Upheld reports" }));
    box.getByText("Video · Spam or misleading");
    box.getByText("Comment");
    box.getByText("Reported by 2 people in the last 90 days, not counting rejected reports.");
    box.getByText("Showing the first 2 of 60.");
    expect(box.getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["/moderation/reports/r1"]);
    box.getByText("What was reported has since been deleted.");
    // Only an administrator can take one off the record.
    expect(box.queryByRole("button")).toBeNull();
  });

  it("lets an administrator take a mistake off the record, once confirmed", async () => {
    viewer.role = "admin";
    mocks.deleteReport.mockRejectedValueOnce(new Error("x")).mockResolvedValue(undefined);
    const report = { target_type: "video", predefined_reasons: [], reported_at: AT, upheld_at: AT };
    mocks.investigateAccount.mockResolvedValue(
      answer({
        upheld_reports: [{ ...report, report_id: "r1", report_exists: true }, { ...report, target_type: "comment", report_id: "r2", report_exists: false }],
        upheld_report_total: 2,
      }),
    );
    render(<AccountInvestigation userId="u1" />);
    const box = within(await screen.findByRole("region", { name: "Upheld reports" }));
    const press = (name: string | RegExp) => fireEvent.click(box.getByRole("button", { name }));
    const REMOVE = /^Remove from record: Comment/;
    press(REMOVE);
    // A held Enter lands on Cancel, and cancelling hands the focus back.
    expect(document.activeElement).toBe(box.getByRole("button", { name: "Cancel" }));
    press("Cancel");
    expect(document.activeElement).toBe(box.getByRole("button", { name: REMOVE }));
    press(REMOVE);
    expect(mocks.deleteReport).not.toHaveBeenCalled();
    press("Confirm");
    await box.findByText("Could not remove this from the record.");
    press(REMOVE);
    press("Confirm");
    await box.findByText("Removed from the record.");
    expect(mocks.deleteReport).toHaveBeenLastCalledWith("r2");
    expect(box.queryByText("Comment")).toBeNull();
    box.getByText("Video");
    expect(document.activeElement).toBe(box.getByRole("heading"));
  });

  it("says so when nothing was reported", async () => {
    render(<AccountInvestigation userId="u1" />);
    const box = within(await screen.findByRole("region", { name: "Upheld reports" }));
    box.getByText("Staff have not upheld any report about this account.");
    box.getByText("No reports from other people in the last 90 days, not counting rejected ones.");
  });

  it("shows who is linked, how strongly and why", async () => {
    render(<AccountInvestigation userId="u1" />);
    const link = await screen.findByRole("link", { name: "@vic" });
    // The name leads to the account; the audited lookup is a link that says so.
    expect(link.getAttribute("href")).toBe("/admin/users?q=vic");
    expect(screen.getByRole("link", { name: "Investigate: vic" }).getAttribute("href")).toBe("/moderation/investigate/u2");
    const row = within(link.closest("article")!);
    row.getByText("Strong match");
    row.getByText("Banned");
    row.getByText("Same device");
    row.getByText(/used only by these two accounts/);
    row.getByText("3 wider networks in common");
    row.getByText(/the least shared is used by 9 accounts/);
    screen.getByText("Chrome on macOS");
    expect(screen.queryByText(/Only administrators can see them/)).toBeNull();
  });

  it("does not claim every shared connection is private when only one is", async () => {
    const two = evidence({ kind: "address", shared_count: 2, account_count: 2 });
    mocks.investigateAccount.mockResolvedValue(answer({ linked: [{ ...banned, evidence: [two] }] }));
    render(<AccountInvestigation userId="u1" />);
    await screen.findByText(/the least shared is used only by these two accounts/);
  });

  it("does not state an exact number past where core stops counting", async () => {
    mocks.investigateAccount.mockResolvedValue(answer({ linked: [{ ...banned, evidence: [evidence({ account_count: 51 })] }] }));
    render(<AccountInvestigation userId="u1" />);
    await screen.findByText("used by more than 50 accounts", { exact: false });
    cleanup();
    mocks.investigateAccount.mockResolvedValue(answer({ linked: [{ ...banned, evidence: [evidence({ shared_count: 2, account_count: 51 })] }] }));
    render(<AccountInvestigation userId="u1" />);
    await screen.findByText(/each used by more than 50 accounts/);
  });

  it("marks staff and the owner", async () => {
    const boss = account({ id: "u3", username: "boss", role: "admin", is_owner: true });
    mocks.investigateAccount.mockResolvedValue(answer({ linked: [{ ...banned, account: boss }] }));
    render(<AccountInvestigation userId="u1" />);
    const row = within((await screen.findByRole("link", { name: "@boss" })).closest("article")!);
    row.getByText(/owner/i);
    row.getByText(/^admin$/i);
    cleanup();
    mocks.investigateAccount.mockResolvedValue(answer({ account: boss, linked: [] }));
    render(<AccountInvestigation userId="u3" />);
    await screen.findByText(/^owner$/i);
  });

  it.each([
    [403, /only investigate ordinary accounts/],
    [404, /does not exist any more/],
    [422, /does not exist any more/],
  ])("explains a %i without offering to ask again", async (status, text) => {
    mocks.investigateAccount.mockRejectedValue(new ApiError({ status, code: "x", message: "x" }));
    render(<AccountInvestigation userId="u1" />);
    await screen.findByText(text);
    expect(screen.queryByRole("button", { name: /try again|retry/i })).toBeNull();
    screen.getByRole("heading", { level: 1 });
    screen.getByRole("link", { name: "Users" });
  });

  it("offers another try after a failure", async () => {
    mocks.investigateAccount.mockRejectedValueOnce(new Error("network"));
    render(<AccountInvestigation userId="u1" />);
    const again = await screen.findByRole("button", { name: /try again|retry/i });
    screen.getByRole("heading", { level: 1 });
    fireEvent.click(again);
    await screen.findByRole("link", { name: "@vic" });
  });

  it("keeps a saved note from causing another audited lookup", async () => {
    mocks.createAccountSanction.mockResolvedValue(undefined);
    render(<AccountInvestigation userId="u1" />);
    fireEvent.change(await screen.findByLabelText("Add a staff note"), { target: { value: "watch" } });
    fireEvent.click(screen.getByRole("button", { name: "Save note" }));
    await waitFor(() => expect(mocks.listAccountSanctions).toHaveBeenCalledTimes(2));
    expect(mocks.investigateAccount).toHaveBeenCalledTimes(1);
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

  it("keeps focus on the pressed answer and saves once while busy", async () => {
    let finish = () => {};
    mocks.reviewAccountLink.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    render(<AccountInvestigation userId="u1" />);
    const same = (await screen.findByRole("button", { name: "Same person: vic" })) as HTMLButtonElement;
    fireEvent.click(same);
    await waitFor(() => expect(same.getAttribute("aria-disabled")).toBe("true"));
    expect(same.disabled).toBe(false);
    fireEvent.click(same);
    finish();
    const said = await screen.findByText(/Marked as the same person/);
    expect(said.getAttribute("role")).toBe("status");
    expect(mocks.reviewAccountLink).toHaveBeenCalledTimes(1);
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

  it.each([{ includes_staff: false }, { too_common_count: 1 }])("does not claim nobody was seen when something was withheld", async (over) => {
    mocks.investigateAccount.mockResolvedValue(answer({ linked: [], linked_total: 0, ...over }));
    render(<AccountInvestigation userId="u1" />);
    await screen.findByText(/No linked accounts to show/);
    expect(screen.queryByText(/No other account was seen/)).toBeNull();
  });

  it("admits what was left out", async () => {
    mocks.investigateAccount.mockResolvedValue(answer({ linked_total: 140, too_common_count: 2, includes_staff: false }));
    render(<AccountInvestigation userId="u1" />);
    await screen.findByText("Showing the first 1 of 140.");
    screen.getByText(/2 connections were left out/);
    screen.getByText(/Only administrators can see them/);
  });

  it("keeps a decision whose evidence has expired", async () => {
    const review = { verdict: "confirmed", decided_by: null, decided_at: AT };
    mocks.investigateAccount.mockResolvedValue(answer({ linked: [{ ...banned, strength: null, evidence: [], review }] }));
    render(<AccountInvestigation userId="u1" />);
    await screen.findByText(/no longer have anything recorded in common/);
    screen.getByText(/same person by former staff member/);
  });
});
