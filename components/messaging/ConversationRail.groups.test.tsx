// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/messages", useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/components/auth/AuthProvider", () => ({ useSession: () => ({ status: "authed", user: { id: "me" } }) }));
vi.mock("@/lib/messaging/availability", () => ({ useMessagingAvailable: () => true }));
vi.mock("@/lib/e2ee/availability", () => ({ useE2EEAvailable: () => false }));
vi.mock("@/components/ui/Toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/lib/api", () => ({
  api: { listMyStaffMessages: vi.fn().mockResolvedValue({ messages: [] }), getConversations: vi.fn() },
  userAvatarUrl: (id: string) => `/avatar/${id}`,
  ApiError: class extends Error {},
  errorMessage: (_error: unknown, fallback: string) => fallback,
}));

import { api } from "@/lib/api";
import type { ConversationSummary } from "@/lib/api";
import { notifyConversationChanged, notifyConversationRead } from "@/lib/messaging/thread-events";
import { ConversationRail } from "./ConversationRail";

const member = (id: string, name: string, has_avatar = true) => ({ user_id: id, username: id, display_name: name, has_avatar });
const group = (over: Partial<ConversationSummary> = {}): ConversationSummary => ({
  id: "g1", kind: "group", encrypted: false, muted: false, owner_id: "me",
  members: [member("me", "Me"), member("ana", "Ana"), member("ben", "Ben", false)],
  other_user_id: "ana", other_username: "ana", other_display_name: "Ana",
  last_message_body: "See you at six", unread_count: 2,
  updated_at: "2026-10-19T10:00:00Z", last_message_at: "2026-10-19T10:00:00Z", ...over,
});
const inbox = (...conversations: ConversationSummary[]) =>
  vi.mocked(api.getConversations).mockResolvedValue({ conversations, limit: 20, offset: 0, total: conversations.length });
const rows = () => screen.getAllByRole("link").filter(link => link.getAttribute("href")?.startsWith("/messages/"));

beforeEach(() => { vi.mocked(api.getConversations).mockReset(); });
afterEach(cleanup);

// Without include_groups the server leaves groups out, so a group chat someone
// was added to would never appear in their inbox at all.
it("asks the inbox for groups on every load and every further page", async () => {
  inbox(group());
  render(<ConversationRail titleAsH1 />);
  await screen.findByText("See you at six");
  expect(api.getConversations).toHaveBeenCalledWith({ limit: 20, offset: 0, includeGroups: true }, expect.anything());
  fireEvent.focus(window);
  expect(api.getConversations).toHaveBeenLastCalledWith({ limit: 20, offset: 0, includeGroups: true });
});

it("shows a titled group as one row with its title, preview, unread count and both faces", async () => {
  inbox(group({ title: "Launch crew" }));
  const { container } = render(<ConversationRail titleAsH1 />);
  expect(await screen.findByText("Launch crew")).toBeTruthy();
  expect(rows()).toHaveLength(1);
  expect(rows()[0].getAttribute("href")).toBe("/messages/g1?unread=2");
  expect(screen.getByText("See you at six")).toBeTruthy();
  expect(screen.getByLabelText("2 unread messages")).toBeTruthy();
  // Ana has a picture; Ben has none, so his initial stands in without a request.
  expect([...container.querySelectorAll("li img")].map(img => img.getAttribute("src"))).toEqual(["/avatar/ana"]);
  expect(screen.getByText("B")).toBeTruthy();
  expect(screen.queryByLabelText("Muted")).toBeNull();
});

it("names an untitled group after the other members and finds it by any of them", async () => {
  inbox(group(), group({ id: "g2", title: "Book club", members: [member("me", "Me"), member("cy", "Cy"), member("dee", "Dee")] }));
  render(<ConversationRail titleAsH1 />);
  expect(await screen.findByText("Ana, Ben")).toBeTruthy();
  fireEvent.change(screen.getByRole("searchbox", { name: "Search conversations" }), { target: { value: "dee" } });
  expect(rows().map(row => row.getAttribute("href"))).toEqual(["/messages/g2?unread=2"]);
});

it("marks a group the reader has muted", async () => {
  inbox(group({ muted: true }));
  render(<ConversationRail titleAsH1 />);
  expect(await screen.findByLabelText("Muted")).toBeTruthy();
});

it("shows a neutral group mark, not a stranger's face, when everyone else has left", async () => {
  inbox(group({ members: [member("me", "Me")], other_user_id: "00000000-0000-0000-0000-000000000000" }));
  const { container } = render(<ConversationRail titleAsH1 />);
  expect(await screen.findByText("Just you")).toBeTruthy();
  expect(container.querySelector("li img")).toBeNull();
  expect(container.querySelector("li svg")).toBeTruthy();
});

// The rail keeps every row it has loaded, so a group the reader just left, or
// muted from its thread, would stay as it was until the page was reloaded.
it("drops a row the reader is no longer in, and redraws one that changed, when the thread says so", async () => {
  inbox(group({ title: "Launch crew" }), group({ id: "g2", title: "Book club" }));
  render(<ConversationRail titleAsH1 />);
  await screen.findByText("Launch crew");
  act(() => notifyConversationChanged("g2", group({ id: "g2", title: "Book club", muted: true })));
  expect(screen.getByLabelText("Muted")).toBeTruthy();
  // The server no longer lists the group either, and counts one conversation fewer.
  inbox(group({ id: "g2", title: "Book club", muted: true }));
  await act(async () => notifyConversationChanged("g1", null));
  expect(screen.queryByText("Launch crew")).toBeNull();
  expect(rows()).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Load more conversations" })).toBeNull();
});

// A thread that has just been read (which a new chat's thread is, as soon as
// it opens) changes the list: a first message makes a row, a read clears a
// badge. The list used to learn of neither until its next half-minute tick.
it("reloads when a thread reports that it was read, without a request per signal", async () => {
  inbox(group());
  render(<ConversationRail titleAsH1 />);
  await screen.findByText("See you at six");
  expect(api.getConversations).toHaveBeenCalledTimes(1);

  let land = () => {};
  vi.mocked(api.getConversations).mockImplementation(() => new Promise((resolve) => {
    land = () => resolve({ conversations: [group({ unread_count: 0 })], limit: 20, offset: 0, total: 1 });
  }));
  // Five signals while one request is out: that request, then exactly one more.
  act(() => { for (let i = 0; i < 5; i++) notifyConversationRead(); });
  expect(api.getConversations).toHaveBeenCalledTimes(2);
  await act(async () => { land(); });
  expect(api.getConversations).toHaveBeenCalledTimes(3);
  await act(async () => { land(); });
  expect(api.getConversations).toHaveBeenCalledTimes(3);
  expect(screen.queryByLabelText("2 unread messages")).toBeNull();
});
