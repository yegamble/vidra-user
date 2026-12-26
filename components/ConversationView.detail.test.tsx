// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConversationView } from "./ConversationView";
import { ApiError, api, type ConversationSummary } from "@/lib/api";

const session = vi.hoisted(() => ({ status: "authed", user: { id: "me" } }));
vi.mock("@/components/auth/AuthProvider", () => ({ useSession: () => session }));
vi.mock("@/components/e2ee/EncryptedThreadView", () => ({
  EncryptedThreadView: ({ recipientId }: { recipientId?: string }) => <p>recipient:{recipientId ?? "none"}</p>,
}));
vi.mock("@/components/messaging/Composer", () => ({ Composer: () => null }));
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
  id, updated_at: "2026-09-05T00:00:00Z", encrypted: true, other_user_id: "ana-id", other_username: "ana",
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
