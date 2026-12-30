// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/messages", useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/components/auth/AuthProvider", () => ({ useSession: () => ({ status: "authed", user: { id: "me" } }) }));
vi.mock("@/lib/messaging/availability", () => ({ useMessagingAvailable: () => true }));
vi.mock("@/lib/e2ee/availability", () => ({ useE2EEAvailable: () => false }));
vi.mock("@/components/ui/Toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/lib/api", () => ({
  api: { listMyStaffMessages: vi.fn().mockResolvedValue({ messages: [] }), getConversations: vi.fn(), getConversation: vi.fn() },
  userAvatarUrl: () => "/avatar.png",
  ApiError: class extends Error {},
  errorMessage: (_error: unknown, fallback: string) => fallback,
}));

import { api } from "@/lib/api";
import type { ConversationSummary } from "@/lib/api";
import { __resetEncryptedDraftsForTest, discardEncryptedDraft, stashEncryptedDraft } from "@/lib/e2ee/drafts";
import { setE2EEUser } from "@/lib/e2ee/session";
import { stashThreadDraft } from "@/lib/messaging/drafts";
import { ConversationRail } from "./ConversationRail";

const summary = (id: string, name: string, over: Partial<ConversationSummary> = {}): ConversationSummary => ({
  id, kind: "direct", other_user_id: `u-${id}`, other_username: name.toLowerCase(), other_display_name: name,
  encrypted: true, last_message_body: "", unread_count: 0,
  updated_at: "2026-10-19T10:00:00Z", last_message_at: "2026-10-19T10:00:00Z", ...over,
});
const inbox = (conversations: ConversationSummary[]) =>
  ({ conversations, limit: 20, offset: 0, total: conversations.length });
const rowFor = (id: string) =>
  screen.queryAllByRole("link").find(link => link.getAttribute("href")?.startsWith(`/messages/${id}`));

beforeEach(() => {
  setE2EEUser("me");
  vi.mocked(api.getConversations).mockReset().mockResolvedValue(inbox([]));
  vi.mocked(api.getConversation).mockReset().mockResolvedValue(summary("held", "Maya Chen"));
});
afterEach(() => {
  cleanup();
  setE2EEUser(null);
  __resetEncryptedDraftsForTest();
  sessionStorage.clear();
});

describe("unsent secure messages in the conversation list", () => {
  it("keeps a conversation that holds only an unsent message, labelled as a draft", async () => {
    stashEncryptedDraft("held", "See you at nine", "off", true);
    render(<ConversationRail titleAsH1 />);
    await waitFor(() => expect(rowFor("held")).toBeTruthy());
    expect(api.getConversation).toHaveBeenCalledWith("held");
    const row = rowFor("held")!;
    expect(row.textContent).toContain("Maya Chen");
    expect(row.textContent).toContain("Draft: See you at nine");
    expect(row.getAttribute("href")).toBe("/messages/held?to=u-held");
    expect(screen.queryByText("No messages yet")).toBeNull();
  });

  it("shows the draft in place of the preview of a conversation already listed", async () => {
    vi.mocked(api.getConversations).mockResolvedValue(inbox([summary("c1", "Sam Lee")]));
    stashEncryptedDraft("c1", "half a thought");
    render(<ConversationRail titleAsH1 />);
    await waitFor(() => expect(rowFor("c1")?.textContent).toContain("Draft: half a thought"));
    expect(rowFor("c1")!.textContent).not.toContain("Encrypted conversation");
    expect(api.getConversation).not.toHaveBeenCalled();
  });

  it("asks the server where the conversation belongs once the draft is gone", async () => {
    stashEncryptedDraft("held", "See you at nine", "off", true);
    render(<ConversationRail titleAsH1 />);
    await waitFor(() => expect(rowFor("held")).toBeTruthy());
    const calls = vi.mocked(api.getConversations).mock.calls.length;
    act(() => discardEncryptedDraft("held"));
    await waitFor(() => expect(rowFor("held")).toBeUndefined());
    expect(vi.mocked(api.getConversations).mock.calls.length).toBeGreaterThan(calls);
    expect(await screen.findByText("No messages yet")).toBeTruthy();
  });

  it("leaves a conversation that no longer exists out of the list", async () => {
    vi.mocked(api.getConversation).mockRejectedValue(new Error("not found"));
    stashEncryptedDraft("held", "See you at nine");
    render(<ConversationRail titleAsH1 />);
    expect(await screen.findByText("No messages yet")).toBeTruthy();
    await waitFor(() => expect(api.getConversation).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(/Draft:/)).toBeNull();
  });
});

describe("unsent text of standard threads in the conversation list", () => {
  const plain = (id: string, name: string, over: Partial<ConversationSummary> = {}) =>
    summary(id, name, { encrypted: false, last_message_body: "See you at six", ...over });

  it("shows a direct or group thread's draft in place of its preview, live, until it is cleared", async () => {
    const group = plain("g1", "Ana", { kind: "group", title: "Launch crew", members: [] });
    vi.mocked(api.getConversations).mockResolvedValue(inbox([plain("c1", "Sam Lee"), group]));
    stashThreadDraft("c1", "half a thought");
    render(<ConversationRail titleAsH1 />);
    await waitFor(() => expect(rowFor("c1")?.textContent).toContain("Draft: half a thought"));
    expect(rowFor("c1")!.getAttribute("href")).toBe("/messages/c1");
    expect(rowFor("g1")!.textContent).toContain("See you at six");
    act(() => stashThreadDraft("g1", "bring the charger"));
    expect(rowFor("g1")!.textContent).toContain("Draft: bring the charger");
    act(() => stashThreadDraft("c1", ""));
    expect(rowFor("c1")!.textContent).not.toContain("Draft:");
    expect(rowFor("c1")!.textContent).toContain("See you at six");
    expect(api.getConversation).not.toHaveBeenCalled();
  });

  it("keeps a standard thread that holds only a draft when a secure draft elsewhere is cleared", async () => {
    vi.mocked(api.getConversation).mockImplementation(async id =>
      id === "held" ? summary("held", "Maya Chen") : plain("new", "Sam Lee", { last_message_body: "" }));
    stashEncryptedDraft("held", "See you at nine");
    stashThreadDraft("new", "first words");
    render(<ConversationRail titleAsH1 />);
    await waitFor(() => expect(rowFor("held") && rowFor("new")).toBeTruthy());
    expect(rowFor("new")!.textContent).toContain("Draft: first words");
    const calls = vi.mocked(api.getConversations).mock.calls.length;
    act(() => discardEncryptedDraft("held"));
    await waitFor(() => expect(rowFor("held")).toBeUndefined());
    expect(vi.mocked(api.getConversations).mock.calls.length).toBeGreaterThan(calls);
    expect(rowFor("new")!.textContent).toContain("Draft: first words");
  });
});
