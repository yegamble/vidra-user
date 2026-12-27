// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConversationView } from "./ConversationView";
import { api, type ConversationSummary } from "@/lib/api";
import { setE2EEUser } from "@/lib/e2ee/session";
import { readThreadDraft, stashThreadDraft } from "@/lib/messaging/drafts";

vi.mock("@/components/auth/AuthProvider", () => ({ useSession: () => ({ status: "authed", user: { id: "me" } }) }));
vi.mock("@/components/messaging/Composer", () => ({
  Composer: ({ onSend }: { onSend: (body: string, attachmentIds: string[]) => void }) => (
    <button type="button" onClick={() => onSend("hold this thought", [])}>send it</button>
  ),
}));
vi.mock("@/components/messaging/ThreadHeader", () => ({ ThreadHeader: () => null }));
vi.mock("@/components/SignInGate", () => ({ SignInGate: () => null }));
vi.mock("@/lib/api", async original => ({
  ...await original<typeof import("@/lib/api")>(),
  api: {
    getConversationMessages: vi.fn(async () => ({ limit: 100, offset: 0, messages: [] })),
    getConversation: vi.fn(),
    markConversationRead: vi.fn(async () => undefined),
    sendMessage: vi.fn(),
  },
}));
const plain: ConversationSummary = {
  id: "c1", kind: "direct", updated_at: "2026-09-05T00:00:00Z", encrypted: false, other_user_id: "ana-id", other_username: "ana",
  other_display_name: "Ana", last_message_body: "", last_message_at: "2026-09-05T00:00:00Z", unread_count: 0,
};
const send = vi.mocked(api.sendMessage);

beforeEach(() => {
  setE2EEUser("me");
  vi.mocked(api.getConversation).mockResolvedValue(plain);
});
afterEach(() => { cleanup(); vi.clearAllMocks(); setE2EEUser(null); sessionStorage.clear(); });

async function open() {
  const view = render(<ConversationView conversationId="c1" />);
  fireEvent.click(await screen.findByRole("button", { name: "send it" }));
  return view;
}

// A message that failed to send lives only in the open thread, as a bubble
// with Retry. Leaving the thread threw the text away. It is kept as that
// conversation's draft instead, where the composer and the inbox show it.
it("keeps the text of a message that failed to send as the draft when the thread is left", async () => {
  send.mockRejectedValue(new Error("offline"));
  const { unmount } = await open();
  expect(await screen.findByText(/Not sent/)).toBeTruthy();
  // While the thread is open the bubble and its Retry hold the text; no draft yet.
  expect(readThreadDraft("c1")).toBe("");
  unmount();
  expect(readThreadDraft("c1")).toBe("hold this thought");
});

it("keeps it when the failure arrives after the thread was left", async () => {
  let fail: (error: Error) => void = () => {};
  send.mockImplementation(() => new Promise((_, reject) => { fail = reject; }));
  const { unmount } = await open();
  unmount();
  expect(readThreadDraft("c1")).toBe("");
  await act(async () => { fail(new Error("offline")); });
  expect(readThreadDraft("c1")).toBe("hold this thought");
});

it("never replaces what has been typed since", async () => {
  send.mockRejectedValue(new Error("offline"));
  const { unmount } = await open();
  await screen.findByText(/Not sent/);
  stashThreadDraft("c1", "something newer");
  unmount();
  expect(readThreadDraft("c1")).toBe("something newer");
});

it("leaves no draft behind for a message that was sent", async () => {
  send.mockResolvedValue({ id: "m1", conversation_id: "c1", sender_id: "me", body: "hold this thought", created_at: "2026-09-05T00:00:01Z" } as never);
  const { unmount } = await open();
  expect(await screen.findByText("hold this thought")).toBeTruthy();
  unmount();
  expect(readThreadDraft("c1")).toBe("");
});
