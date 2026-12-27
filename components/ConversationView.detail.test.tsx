// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConversationView } from "./ConversationView";
import { ApiError, api, type ConversationSummary } from "@/lib/api";
import { notifyConversationRevisited, onConversationRead } from "@/lib/messaging/thread-events";

const session = vi.hoisted(() => ({ status: "authed", user: { id: "me" } }));
vi.mock("@/components/auth/AuthProvider", () => ({ useSession: () => session }));
vi.mock("@/components/e2ee/EncryptedThreadView", () => ({
  EncryptedThreadView: ({ recipientId }: { recipientId?: string }) => <p>recipient:{recipientId ?? "none"}</p>,
}));
vi.mock("@/components/messaging/Composer", () => ({ Composer: () => <p>standard composer</p> }));
vi.mock("@/components/messaging/ThreadHeader", () => ({
  ThreadHeader: ({ name }: { name: string }) => <h1>{name}</h1>,
}));
vi.mock("@/components/SignInGate", () => ({ SignInGate: () => null }));
vi.mock("@/lib/api", async original => ({
  ...await original<typeof import("@/lib/api")>(),
  api: { getConversationMessages: vi.fn(), getConversation: vi.fn(), markConversationRead: vi.fn(async () => undefined) },
}));
const getMessages = vi.mocked(api.getConversationMessages);
const getConversation = vi.mocked(api.getConversation);
const summary = (id: string, over: Partial<ConversationSummary> = {}): ConversationSummary => ({
  id, kind: "direct", updated_at: "2026-09-05T00:00:00Z", encrypted: true, other_user_id: "ana-id", other_username: "ana",
  other_display_name: "Ana", last_message_body: "", last_message_at: "2026-09-05T00:00:00Z", unread_count: 0, ...over,
});
const emptyEncrypted = { limit: 100, offset: 0, envelopes: [] };
afterEach(() => { cleanup(); vi.clearAllMocks(); });

// A thread reached by its id alone — a notification, a bookmark, a reload — has
// no inbox row in memory and, when encrypted, no readable message to infer the
// other person from. The server names them.
describe("opening a thread by id alone", () => {
  it("names the peer and gives the encrypted view a recipient with no cached inbox row, no ?to= and no envelopes", async () => {
    getMessages.mockResolvedValue(emptyEncrypted);
    getConversation.mockResolvedValue(summary("cold-1"));
    render(<ConversationView conversationId="cold-1" />);
    expect(await screen.findByText("recipient:ana-id")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Ana" })).toBeTruthy();
    expect(getConversation).toHaveBeenCalledWith("cold-1", expect.anything());
  });

  // The standard composer keeps what is typed as a readable draft in tab
  // storage (lib/messaging/drafts). An encrypted thread must never be given it.
  it("gives an encrypted thread its own composer, never the standard one", async () => {
    getMessages.mockResolvedValue(emptyEncrypted);
    getConversation.mockResolvedValue(summary("sealed-1"));
    const { unmount } = render(<ConversationView conversationId="sealed-1" />);
    await screen.findByText("recipient:ana-id");
    expect(screen.queryByText("standard composer")).toBeNull();
    unmount();
    getMessages.mockResolvedValue({ limit: 100, offset: 0, messages: [] });
    getConversation.mockResolvedValue(summary("plain-1", { encrypted: false }));
    render(<ConversationView conversationId="plain-1" />);
    expect(await screen.findByText("standard composer")).toBeTruthy();
  });

  it("lets the server's answer win over a ?to= hint, which anyone can put in a link", async () => {
    getMessages.mockResolvedValue(emptyEncrypted);
    getConversation.mockResolvedValue(summary("cold-2"));
    render(<ConversationView conversationId="cold-2" recipientHint="someone-else" />);
    expect(await screen.findByText("recipient:ana-id")).toBeTruthy();
  });

  it("still opens the thread when the lookup is unavailable, falling back to the hint", async () => {
    getMessages.mockResolvedValue(emptyEncrypted);
    getConversation.mockRejectedValue(new ApiError({ status: 404, code: "not_found", message: "not found" }));
    render(<ConversationView conversationId="cold-3" recipientHint="hinted" />);
    expect(await screen.findByText("recipient:hinted")).toBeTruthy();
  });
});

// The notification link for the thread already on screen does not change the
// route, so the thread has to be told; and the badge can only drop once the
// thread has actually been marked read.
describe("a thread that is already open", () => {
  it("fetches at once when its notification is followed, instead of waiting for the next poll", async () => {
    getMessages.mockResolvedValue(emptyEncrypted);
    getConversation.mockResolvedValue(summary("open-1"));
    render(<ConversationView conversationId="open-1" />);
    await screen.findByText("recipient:ana-id");
    const before = getMessages.mock.calls.length;
    act(() => notifyConversationRevisited("open-1"));
    await waitFor(() => expect(getMessages.mock.calls.length).toBe(before + 1));
    // Another thread's notification is not this thread's business.
    act(() => notifyConversationRevisited("someone-else"));
    expect(getMessages.mock.calls.length).toBe(before + 1);
  });

  it("announces that it was read once the server has recorded it", async () => {
    const read = vi.fn();
    const off = onConversationRead(read);
    getMessages.mockResolvedValue({ limit: 100, offset: 0, envelopes: [{ id: "e1", conversation_id: "open-2", sender_user_id: "ana-id", sender_device_id: "d", recipient_device_id: "mine", message_type: 1, ciphertext: "x", created_at: "2026-09-05T00:00:00Z" }] } as never);
    getConversation.mockResolvedValue(summary("open-2"));
    render(<ConversationView conversationId="open-2" />);
    await waitFor(() => expect(read).toHaveBeenCalledOnce());
    expect(vi.mocked(api.markConversationRead)).toHaveBeenCalledWith("open-2");
    off();
  });
});
