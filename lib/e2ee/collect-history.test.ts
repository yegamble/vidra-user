import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, type EncryptedMessage } from "@/lib/api";
import { ApiError } from "@/lib/api/client";
import { collectHistory } from "./collect-history";
import { setE2EEUser } from "./session";

vi.mock("@/lib/api", () => ({ api: { getConversations: vi.fn(), getConversationMessages: vi.fn() } }));
const sent = { id: "sent", conversationId: "dm", text: "reply", created_at: "2026-08-05T12:00:05Z" };
const engine = {
  transferredMessages: vi.fn(async () => [] as (typeof sent & { mine: boolean })[]),
  ownMessages: vi.fn(async () => [sent, { ...sent, id: "timer", expires_at: "2030-01-01T00:00:00Z" }]),
  decryptEnvelope: vi.fn(async ({ id }: EncryptedMessage) => {
    if (id === "broken") throw new Error("unreadable");
    return "hello";
  }),
};
const row = (id: string, recipient = "old") => ({
  id, conversation_id: "dm", recipient_device_id: recipient, sender_user_id: "peer",
  sender_device_id: "peer1", created_at: sent.created_at, ciphertext: "sealed", message_type: 0 as const,
});
beforeEach(() => {
  setE2EEUser("me");
  vi.mocked(api.getConversations).mockResolvedValue({
    limit: 100, offset: 0, conversations: [{ id: "plain", encrypted: false }, { id: "dm", encrypted: true }],
  } as Awaited<ReturnType<typeof api.getConversations>>);
});
afterEach(() => { setE2EEUser(null); vi.clearAllMocks(); });

it("collects earlier pages, skips timers and never opens another device's envelopes", async () => {
  const envelopes = Array.from({ length: 99 }, (_, i) => row(String(i), "third"));
  vi.mocked(api.getConversationMessages)
    .mockResolvedValueOnce({ envelopes: [row("newer"), ...envelopes], limit: 100, offset: 0 })
    .mockResolvedValueOnce({ envelopes: [row("broken"), { ...row("timer"), expires_at: "2030-01-01T00:00:00Z" }, row("first")], limit: 100, offset: 0 });
  const result = await collectHistory(engine, "old", new AbortController().signal);
  expect(api.getConversationMessages).toHaveBeenLastCalledWith("dm", { limit: 100, before_id: "98" }, expect.anything());
  expect(engine.decryptEnvelope.mock.calls.map(([env]) => env.id)).toEqual(["first", "broken", "newer"]);
  expect(result.rows).toContainEqual({ ...sent, mine: true });
  expect(result.rows.map(r => r.id).sort()).toEqual(["first", "newer", "sent"]);
  expect(result.skipped).toBe(1);
});

it("can move an older imported message onward without duplicating local fan-out", async () => {
  vi.mocked(api.getConversationMessages).mockResolvedValueOnce({ envelopes: [row("native")], limit: 100, offset: 0 });
  const first = { ...sent, id: "first", created_at: "2026-01-01T00:00:00Z", mine: false };
  engine.transferredMessages.mockResolvedValueOnce([first, { ...sent, id: "other-copy", mine: false }]);
  const result = await collectHistory(engine, "old", new AbortController().signal, "2026-08-01T00:00:00Z");
  expect(result.rows.map(r => r.id).sort()).toEqual(["first", "native", "sent"]);
});

it("recognizes an inaccessible earlier inbox without treating a normal sibling copy as a gap", async () => {
  const other = row("sibling", "third");
  vi.mocked(api.getConversationMessages)
    .mockResolvedValueOnce({ envelopes: [other], limit: 100, offset: 0 })
    .mockResolvedValueOnce({ envelopes: [other, row("native")], limit: 100, offset: 0 });
  const collect = () => collectHistory(engine, "old", new AbortController().signal, "2026-12-01T00:00:00Z");
  expect((await collect()).missing).toBe(true);
  expect((await collect()).missing).toBe(false);
});

it("only opens history strictly older than the requested checkpoint", async () => {
  const earlier = { ...row("old"), created_at: "2026-01-01T00:00:00Z" };
  vi.mocked(api.getConversationMessages).mockResolvedValueOnce({
    envelopes: [row("recent"), earlier], limit: 100, offset: 0,
  });
  engine.transferredMessages.mockResolvedValueOnce([{ ...sent, id: "imported", mine: true }]);
  const result = await collectHistory(engine, "old", new AbortController().signal, undefined, sent.created_at);
  expect(result.rows.map(r => r.id)).toEqual(["old"]);
  expect(engine.decryptEnvelope).toHaveBeenCalledExactlyOnceWith(earlier);
});

it("never checkpoints past a transient sender key lookup failure", async () => {
  vi.mocked(api.getConversationMessages).mockResolvedValueOnce({ envelopes: [row("old")], limit: 100, offset: 0 });
  engine.decryptEnvelope.mockRejectedValueOnce(new ApiError({ status: 0, code: "network_error", message: "offline" }));
  await expect(collectHistory(engine, "old", new AbortController().signal, undefined, "2026-08-06T00:00:00Z")).rejects.toThrow("offline");
});

it("stops before using a different account to read a conversation", async () => {
  const collecting = collectHistory(engine, "old", new AbortController().signal);
  setE2EEUser("somebody-else");
  await expect(collecting).rejects.toThrow(/account changed/);
  expect(api.getConversationMessages).not.toHaveBeenCalled();
});
