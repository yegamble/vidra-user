// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConversationView } from "./ConversationView";
import { ApiError, api, type ConversationSummary } from "@/lib/api";
import { onConversationChanged } from "@/lib/messaging/thread-events";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/components/auth/AuthProvider", () => ({ useSession: () => ({ status: "authed", user: { id: "me" } }) }));
vi.mock("@/components/messaging/Composer", () => ({ Composer: () => null }));
vi.mock("@/components/ReportButton", () => ({ ReportButton: () => <span>report</span> }));
vi.mock("@/components/SignInGate", () => ({ SignInGate: () => null }));
vi.mock("@/lib/api", async original => ({
  ...await original<typeof import("@/lib/api")>(),
  api: {
    getConversationMessages: vi.fn(), getConversation: vi.fn(), markConversationRead: vi.fn(async () => undefined),
    removeConversationMember: vi.fn(async () => undefined), muteConversation: vi.fn(async () => undefined),
  },
}));
const getMessages = vi.mocked(api.getConversationMessages);
const member = (id: string, name: string) => ({ user_id: id, username: id, display_name: name, has_avatar: false });
const group = (id: string, over: Partial<ConversationSummary> = {}): ConversationSummary => ({
  id, kind: "group", encrypted: false, muted: false, owner_id: "ana",
  members: [member("ana", "Ana"), member("me", "Me"), member("ben", "Ben")],
  other_user_id: "ana", other_username: "ana", other_display_name: "Ana",
  last_message_body: "", updated_at: "t", last_message_at: "t", unread_count: 0, ...over,
});
const message = (id: string, sender: string, second: number) => ({
  id, conversation_id: "g", sender_id: sender, sender_username: sender, sender_display_name: sender.toUpperCase(),
  body: `from ${sender}`, created_at: new Date(Date.UTC(2026, 8, 5, 0, 0, second)).toISOString(),
});
const page = { limit: 100, offset: 0, messages: [message("m3", "me", 3), message("m2", "ben", 2), message("m1", "ana", 1)] };
const changes = vi.fn();
let off = () => {};

beforeEach(() => {
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  off = onConversationChanged(changes);
});
afterEach(() => { off(); cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

async function open(id: string, over: Partial<ConversationSummary> = {}) {
  vi.mocked(api.getConversation).mockResolvedValue(group(id, over));
  render(<ConversationView conversationId={id} />);
  await screen.findByText("3 members");
}

it("heads a group thread with the group, not with one of its members, and names each sender", async () => {
  getMessages.mockResolvedValue(page);
  await open("g-1");
  expect(screen.getByRole("heading", { name: "Ana, Ben" })).toBeTruthy();
  expect(screen.queryByText("@ana")).toBeNull();
  expect(screen.getByRole("log", { name: "Conversation with Ana, Ben" })).toBeTruthy();
  expect(screen.getAllByTestId("run-sender").map(label => label.textContent)).toEqual(["ANA", "BEN"]);
});

// A group has no single reader, so the server sends no watermark; even one
// that did arrive must not put "Seen" under a message several people may not have read.
it("never shows Seen in a group", async () => {
  getMessages.mockResolvedValue({ ...page, peer_last_read_message_id: "m3" });
  await open("g-2");
  expect(screen.getByText("from me")).toBeTruthy();
  expect(screen.queryByText("Seen")).toBeNull();
});

it("opens the group's info from the header, and leaving it drops the inbox row and returns to the inbox", async () => {
  getMessages.mockResolvedValue(page);
  await open("g-3", { title: "Launch crew" });
  fireEvent.click(screen.getByRole("button", { name: "Group info" }));
  expect(screen.getByRole("dialog", { name: "Group info" })).toBeTruthy();
  fireEvent.click(screen.getByRole("switch", { name: "Mute notifications" }));
  await waitFor(() => expect(changes).toHaveBeenCalledWith("g-3", expect.objectContaining({ muted: true })));
  fireEvent.click(screen.getByRole("button", { name: "Leave group" }));
  fireEvent.click(screen.getByRole("button", { name: "Leave group" }));
  await waitFor(() => expect(push).toHaveBeenCalledWith("/messages"));
  expect(changes).toHaveBeenLastCalledWith("g-3", null);
  expect(screen.queryByRole("dialog")).toBeNull();
});

// Removed by the owner while the thread is open: every route now answers 404.
// That is not a lost connection, and retrying it forever would say it is.
it("says the conversation is gone, and drops its inbox row, when a poll finds the reader is no longer in it", async () => {
  getMessages.mockResolvedValueOnce(page)
    .mockRejectedValue(new ApiError({ status: 404, code: "not_found", message: "not found" }));
  await open("g-4");
  await act(async () => { fireEvent.focus(window); });
  expect(await screen.findByText("Conversation not found")).toBeTruthy();
  expect(screen.queryByText(/Connection lost/)).toBeNull();
  expect(changes).toHaveBeenLastCalledWith("g-4", null);
});
