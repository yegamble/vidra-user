// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ create: vi.fn(), lift: vi.fn(), list: vi.fn() }));
vi.mock("@/lib/api", () => ({
  api: {
    createAccountSanction: mocks.create,
    liftAccountSuspension: mocks.lift,
    listAccountSanctions: mocks.list,
  },
  errorMessage: (_e: unknown, fallback: string) => fallback,
}));

import type { AdminUser } from "@/lib/api";
import { accountStatus, EnforcementActions, EnforcementHistory } from "./AccountEnforcement";

const user = (over: Partial<AdminUser> = {}) =>
  ({ id: "u1", username: "uma", role: "user", is_active: true, deleted_at: null, banned_at: null, suspended_until: null, ...over }) as AdminUser;
const LATER = "2099-01-01T00:00:00Z";

function actions(over: Partial<AdminUser> = {}, props: { viewerIsAdmin?: boolean; allowed?: boolean } = {}) {
  const onUpdated = vi.fn();
  const onReactivate = vi.fn();
  render(
    <EnforcementActions user={user(over)} allowed viewerIsAdmin saving={false} onReactivate={onReactivate} onUpdated={onUpdated} {...props} />,
  );
  return { onUpdated, onReactivate };
}
const names = () => screen.queryAllByRole("button").map((b) => b.textContent);

beforeEach(() => {
  mocks.create.mockResolvedValue(undefined);
  mocks.lift.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("EnforcementActions", () => {
  it.each([
    ["active", {}, ["Warn", "Suspend", "Ban"]],
    ["suspended", { suspended_until: LATER }, ["Warn", "Change suspension", "End suspension", "Ban"]],
    ["suspended", { suspended_until: LATER, is_active: false }, ["Warn", "Change suspension", "End suspension", "Ban"]],
    ["banned", { is_active: false, banned_at: LATER }, ["Unban"]],
    ["deactivated", { is_active: false }, ["Ban", "Reactivate"]],
  ] as const)("offers only what fits a %s account", (status, over, expected) => {
    actions(over);
    expect(accountStatus(user(over))).toBe(status);
    expect(names()).toEqual([...expected]);
  });

  it("gives a moderator no way to reopen an account its owner closed", () => {
    actions({ is_active: false }, { viewerIsAdmin: false });
    expect(names()).toEqual([]);
  });

  it("asks for an administrator to be demoted first", () => {
    actions({ role: "admin" });
    expect((screen.getByRole("button", { name: "Ban uma" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/change this administrator's role/i)).toBeTruthy();
  });

  it("suspends for a preset length and leaves content up by default", async () => {
    const { onUpdated } = actions();
    fireEvent.click(screen.getByRole("button", { name: "Suspend uma" }));
    const dialog = within(screen.getByRole("dialog"));
    const submit = dialog.getByRole("button", { name: "Suspend uma" }) as HTMLButtonElement;
    fireEvent.change(dialog.getByLabelText("Reason"), { target: { value: "   " } });
    expect(submit.disabled).toBe(true);
    fireEvent.change(dialog.getByLabelText("Reason"), { target: { value: " cool off " } });
    fireEvent.change(dialog.getByLabelText("Length"), { target: { value: String(7 * 86400) } });
    fireEvent.click(submit);
    await waitFor(() =>
      expect(mocks.create).toHaveBeenCalledWith("u1", {
        kind: "suspension",
        reason: "cool off",
        duration_seconds: 604800,
        hide_content: false,
      }),
    );
    expect(onUpdated.mock.calls[0][0]).toMatchObject({ is_active: true, suspended_until: expect.any(String) });
  });

  it("keeps hidden content hidden when a suspension is changed", async () => {
    actions({ suspended_until: LATER, is_active: false });
    fireEvent.click(screen.getByRole("button", { name: "Change suspension uma" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText(/currently suspended until/i)).toBeTruthy();
    fireEvent.change(dialog.getByLabelText("Reason"), { target: { value: "longer" } });
    fireEvent.click(dialog.getByRole("button", { name: "Change suspension" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith("u1", expect.objectContaining({ hide_content: true })));
  });

  it("checks a custom length and can hide content", async () => {
    actions();
    fireEvent.click(screen.getByRole("button", { name: "Suspend uma" }));
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.change(dialog.getByLabelText("Reason"), { target: { value: "x" } });
    fireEvent.change(dialog.getByLabelText("Length"), { target: { value: "custom" } });
    const submit = dialog.getByRole("button", { name: "Suspend uma" }) as HTMLButtonElement;
    for (const bad of ["0", "366", "1.5", ""]) {
      fireEvent.change(dialog.getByLabelText("Number of days"), { target: { value: bad } });
      expect(submit.disabled).toBe(true);
    }
    fireEvent.change(dialog.getByLabelText("Number of days"), { target: { value: "2" } });
    fireEvent.click(dialog.getByRole("checkbox"));
    fireEvent.click(submit);
    await waitFor(() =>
      expect(mocks.create).toHaveBeenCalledWith("u1", expect.objectContaining({ duration_seconds: 172800, hide_content: true })),
    );
  });

  it("keeps the dialog and its text when the request fails", async () => {
    mocks.create.mockRejectedValue(new Error("no"));
    const { onUpdated } = actions();
    fireEvent.click(screen.getByRole("button", { name: "Ban uma" }));
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.change(dialog.getByLabelText("Reason"), { target: { value: "spam" } });
    fireEvent.click(dialog.getByRole("button", { name: "Ban uma" }));
    expect(await dialog.findByRole("alert")).toBeTruthy();
    expect((dialog.getByLabelText("Reason") as HTMLTextAreaElement).value).toBe("spam");
    expect(onUpdated).not.toHaveBeenCalled();
  });

  it("ends a suspension", async () => {
    const { onUpdated } = actions({ suspended_until: LATER, is_active: false });
    fireEvent.click(screen.getByRole("button", { name: "End suspension uma" }));
    await waitFor(() => expect(onUpdated).toHaveBeenCalledWith(expect.objectContaining({ is_active: true, suspended_until: null })));
  });
});

describe("EnforcementHistory", () => {
  it("keeps the list when a note fails to save, and retries a failed load", async () => {
    mocks.list.mockRejectedValueOnce(new Error("no")).mockResolvedValue({ sanctions: [] });
    mocks.create.mockRejectedValue(new Error("no"));
    render(<EnforcementHistory user={user()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/no warnings, suspensions/i)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Add a staff note"), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Save note" }));
    expect(await screen.findByText(/could not/i)).toBeTruthy();
    expect(screen.getByText(/no warnings, suspensions/i)).toBeTruthy();
  });

  it("sends a note only when asked to, and tells sent notes from private ones", async () => {
    const note = { kind: "note", reason: "", hide_content: false, ends_at: null, created_at: LATER, created_by: "mo", lifted_at: null, lifted_by: null, acknowledged_at: null, appeal: null };
    mocks.list.mockResolvedValue({ sanctions: [{ ...note, id: "n1", internal_note: "please add sources", sent_at: LATER }, { ...note, id: "n2", internal_note: "watch this one", sent_at: null }] });
    render(<EnforcementHistory user={user()} />);
    expect((await screen.findByText(/please add sources/)).textContent).toContain("Sent to the user:");
    expect(screen.getByText(/watch this one/).textContent).toContain("Staff only:");
    // Sending is a choice made per note, and says so before it happens.
    const send = await screen.findByRole("checkbox", { name: /Also send it to/ });
    fireEvent.click(send);
    expect(screen.getByText(/Your name is not shown/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Add a staff note"), { target: { value: "hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Save and send" }));
    await waitFor(() => expect(mocks.create).toHaveBeenLastCalledWith("u1", { kind: "note", internal_note: "hello", send_to_user: true }));
    await waitFor(() => expect((send as HTMLInputElement).checked).toBe(false));
  });

  it("shows entries, marks staff-only text, and adds a note", async () => {
    const entry = { id: "s1", kind: "suspension", reason: "cool off", internal_note: "third time", hide_content: true, ends_at: LATER, created_at: LATER, created_by: "mo", lifted_at: null, lifted_by: null, acknowledged_at: LATER, appeal: { id: "a1", message: "it was a joke", status: "declined", reply: "it stands", created_at: LATER, decided_at: LATER, decided_by: "ada" } };
    mocks.list.mockResolvedValueOnce({ sanctions: [entry] }).mockResolvedValue({ sanctions: [] });
    render(<EnforcementHistory user={user()} />);
    expect(await screen.findByText("cool off")).toBeTruthy();
    expect(screen.getByText(/third time/).textContent).toContain("Staff only:");
    expect(screen.getByText("it was a joke")).toBeTruthy();
    expect(screen.getByText(/^Read by the user/)).toBeTruthy();
    expect(screen.getByText(/it stands/).textContent).toContain("Answered by ada.");
    fireEvent.change(screen.getByLabelText("Add a staff note"), { target: { value: " watch " } });
    fireEvent.click(screen.getByRole("button", { name: "Save note" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith("u1", { kind: "note", internal_note: "watch" }));
    await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(2));
  });
});
