// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ list: vi.fn(), read: vi.fn(), available: true, status: "authed" }));
vi.mock("@/components/auth/AuthProvider", () => ({ useSession: () => ({ status: mocks.status, user: { id: "me" } }) }));
vi.mock("@/lib/messaging/availability", () => ({ useMessagingAvailable: () => mocks.available }));
vi.mock("@/components/SignInGate", () => ({ SignInGate: ({ title }: { title: string }) => <p>{title}</p> }));
vi.mock("next/navigation", () => ({ usePathname: () => "/messages/moderators" }));
vi.mock("./ConversationRail", () => ({ ConversationRail: () => <div data-testid="rail" /> }));
vi.mock("@/lib/api", () => ({ api: { listMyStaffMessages: mocks.list, readMyStaffMessages: mocks.read } }));

import { MessagingShell } from "./MessagingShell";
import { StaffThread } from "./StaffThread";
import { notifyConversationRevisited, STAFF_THREAD } from "@/lib/messaging/thread-events";

const older = { id: "m1", body: "Please add\nsources", sent_at: "2026-12-29T10:00:00Z", read_at: "2026-12-29T11:00:00Z" };
const newer = { id: "m2", body: "Thank you", sent_at: "2026-12-30T10:00:00Z", read_at: null };

beforeEach(() => {
  mocks.available = true;
  mocks.status = "authed";
  mocks.list.mockReset().mockResolvedValue({ messages: [newer, older] });
  mocks.read.mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);

it("shows the messages oldest first and marks the newest one shown as read, once", async () => {
  mocks.read.mockImplementation(async () => {
    mocks.list.mockResolvedValue({ messages: [{ ...newer, read_at: "2026-12-30T11:00:00Z" }, older] });
  });
  render(<StaffThread />);
  await screen.findByText("Thank you");
  expect(screen.getAllByRole("listitem").map((li) => li.querySelector("p")?.textContent)).toEqual([older.body, newer.body]);
  await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(2));
  expect(mocks.read.mock.calls).toEqual([["m2"]]);
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.getByText(/can’t reply/)).toBeTruthy();
});

it("offers a retry when loading fails", async () => {
  mocks.list.mockRejectedValueOnce(new Error("offline"));
  render(<StaffThread />);
  fireEvent.click(await screen.findByRole("button", { name: /retry|try again/i }));
  expect(await screen.findByText("Thank you")).toBeTruthy();
});

it("asks a signed-out visitor to sign in, and fetches nothing", () => {
  mocks.status = "anon";
  render(<StaffThread />);
  expect(screen.getByText("Sign in to see your messages")).toBeTruthy();
  expect(mocks.list).not.toHaveBeenCalled();
});

it("stays readable when the operator turned direct messages off", async () => {
  mocks.available = false;
  render(<MessagingShell><StaffThread /></MessagingShell>);
  expect(await screen.findByText("Thank you")).toBeTruthy();
  expect(screen.queryByTestId("rail")).toBeNull();
  // There is no inbox to go back to.
  expect(screen.queryByRole("link", { name: "Back to messages" })).toBeNull();
});

it("fetches when its notification is followed while open, and retries a mark that failed", async () => {
  mocks.read.mockRejectedValueOnce(new Error("offline"));
  render(<StaffThread />);
  await screen.findByText("Thank you");
  const latest = { id: "m3", body: "One more thing", sent_at: "2026-12-30T12:00:00Z", read_at: null };
  await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(1));
  mocks.list.mockResolvedValueOnce({ messages: [{ ...newer }, older] }).mockResolvedValue({ messages: [{ ...latest, read_at: latest.sent_at }, newer, older] });
  act(() => notifyConversationRevisited(STAFF_THREAD));
  await waitFor(() => expect(mocks.read.mock.calls).toEqual([["m2"], ["m2"]]));
  expect(await screen.findByText("One more thing")).toBeTruthy();
});
