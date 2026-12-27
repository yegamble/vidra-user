// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EncryptedThreadView } from "./EncryptedThreadView";
import type { EncryptedMessage } from "@/lib/api";
import type { OwnMessageRecord } from "@/lib/e2ee/engine";
import { recoveryAvailable } from "@/lib/e2ee/recovery";
import { api, userAvatarUrl } from "@/lib/api";
import { notifyHistoryImported } from "@/lib/e2ee/history-events";
import { __resetEncryptedDraftsForTest } from "@/lib/e2ee/drafts";
import { absoluteTime, separatorLabel } from "@/lib/messaging/time";

// The list endpoint returns every envelope addressed to ANY of the caller's
// devices (see vidra-core ListE2EEMessagesForRecipient), so a two-device account
// receives its own peers' fan-out twice: once for this device and once for the
// other one. Only the crypto is faked here; the component's own filtering,
// ordering and placeholder logic is real.
const MINE = "device-this";
const OTHER = "device-mine-other";

const decryptable = new Map<string, string>();
const engine = {
  encryptMessage: vi.fn(),
  currentDevice: vi.fn(async () => ({
    device_id: MINE,
    device_name: "this browser",
    fingerprint: "fp",
    registeredAt: "2026-09-01T12:00:00Z",
  })),
  replenishOneTimeKeys: vi.fn(async () => undefined),
  historyBefore: vi.fn(async (): Promise<string | null> => null),
  transferredMessages: vi.fn(async (): Promise<(OwnMessageRecord & { mine: boolean })[]> => []),
  ownMessages: vi.fn(async (): Promise<OwnMessageRecord[]> => []),
  decryptEnvelope: vi.fn(async (env: EncryptedMessage) => {
    const text = decryptable.get(env.id);
    if (text === undefined) throw new Error("no session for this envelope");
    return text;
  }),
  ensureDevice: vi.fn(async () => ({
    device_id: MINE,
    device_name: "this browser",
    fingerprint: "fp",
  })),
};

vi.mock("@/lib/e2ee/recovery", () => ({ recoveryAvailable: vi.fn(async () => false) }));
vi.mock("@/lib/e2ee/engine", () => ({ getEngine: async () => engine }));
vi.mock("@/lib/e2ee/prepare", () => ({ prepareDevice: async () => engine.currentDevice() }));

// jsdom has no layout, so the thread's scroll anchoring has nothing to call.
Element.prototype.scrollIntoView = () => {};
beforeEach(() => vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} })));

function envelope(over: Partial<EncryptedMessage> & { id: string }): EncryptedMessage {
  return {
    conversation_id: "conversation",
    sender_user_id: "peer",
    sender_device_id: "peer-device",
    recipient_device_id: MINE,
    message_type: 1,
    ciphertext: "opaque",
    created_at: "2026-09-06T12:00:00.000Z",
    ...over,
  } as EncryptedMessage;
}

afterEach(() => {
  cleanup();
  decryptable.clear();
  vi.clearAllMocks();
  engine.encryptMessage.mockReset();
  engine.transferredMessages.mockReset();
  vi.restoreAllMocks();
  __resetEncryptedDraftsForTest();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const view = (envelopes: EncryptedMessage[]) =>
  render(
    <EncryptedThreadView
      conversationId="conversation"
      envelopes={envelopes}
      recipientId="peer"
      myUserId="me"
    />,
  );

describe("EncryptedThreadView envelope addressing", () => {
  it("offers passcode creation in a new secure thread without taking over the draft", async () => {
    await act(async () => { view([]); });
    const draft = screen.getByLabelText("Write an encrypted message");
    fireEvent.change(draft, { target: { value: "first draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Create a passcode" }));
    expect(screen.getByLabelText("Confirm messaging passcode")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.getByLabelText("Write an encrypted message")).toBe(draft);
    expect(draft).toHaveProperty("value", "first draft");
    expect(engine.encryptMessage).not.toHaveBeenCalled();
  });

  it("offers setup for the first readable incoming message and skips existing backups", async () => {
    decryptable.set("inbound", "hello");
    const rows = [envelope({ id: "inbound" })];
    const first = view(rows);
    expect(await screen.findByRole("button", { name: "Create a passcode" })).toBeTruthy();
    expect(screen.getByText("hello")).toBeTruthy();
    first.unmount();
    vi.mocked(recoveryAvailable).mockResolvedValueOnce(true);
    await act(async () => { view(rows); });
    expect(screen.queryByRole("button", { name: "Create a passcode" })).toBeNull();
    expect(screen.queryByLabelText("Messaging passcode")).toBeNull();
  });

  it("offers one passcode prompt for inaccessible history, leaving the composer available", async () => {
    vi.mocked(recoveryAvailable).mockResolvedValueOnce(true);
    view([envelope({ id: "old", recipient_device_id: OTHER, created_at: "2026-08-01T00:00:00Z" }), envelope({ id: "broken" })]);
    expect(await screen.findByLabelText("Messaging passcode")).toBeTruthy();
    expect(screen.getByLabelText("Write an encrypted message")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Transfer message history" })).toBeTruthy();
  });

  it("replaces unreadable native rows in place and never duplicates readable ones", async () => {
    const rows = [envelope({ id: "older" }), envelope({ id: "current" })];
    decryptable.set("current", "live message");
    const viewResult = view(rows);
    await screen.findByText(/can’t be decrypted on this device/);
    engine.transferredMessages.mockResolvedValueOnce(rows.map(row => ({
      id: row.id, conversationId: "conversation", created_at: row.created_at,
      text: row.id === "older" ? "restored" : "duplicate", mine: false,
    })));
    act(() => notifyHistoryImported("me"));
    expect(await screen.findByText("restored")).toBeTruthy();
    expect(screen.getByText("live message")).toBeTruthy();
    expect(screen.queryByText("duplicate")).toBeNull();
    expect(screen.queryByText(/can’t be decrypted on this device/)).toBeNull();
    expect(viewResult.container.querySelector("details")).toBeNull();
  });

  it("refreshes an open thread after a local import without waiting for new envelopes", async () => {
    view([envelope({ id: "old", recipient_device_id: OTHER })]);
    await screen.findByRole("link", { name: "Transfer message history" });
    const before = engine.transferredMessages.mock.calls.length;
    act(() => notifyHistoryImported("other-account"));
    expect(engine.transferredMessages).toHaveBeenCalledTimes(before);
    engine.transferredMessages.mockResolvedValueOnce([
      { id: "old", conversationId: "conversation", mine: false, text: "synced", created_at: "2026-08-01T00:00:00Z" },
    ]);
    act(() => notifyHistoryImported("me"));
    expect(await screen.findByText("synced")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Transfer message history" })).toBeNull();
  });

  it("removes the sync prompt for fan-out inside the imported time window only", async () => {
    const when = "2026-08-01T00:00:00Z";
    const row = { id: "id1", conversationId: "conversation", mine: false, text: "restored", created_at: when };
    const sibling = envelope({ id: "id2", recipient_device_id: OTHER, created_at: when });
    engine.transferredMessages.mockResolvedValueOnce([row]);
    engine.historyBefore.mockResolvedValueOnce("2026-07-01T00:00:00Z");
    const current = view([sibling]);
    expect(await screen.findByText("restored")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Transfer message history" })).toBeNull();
    current.unmount();
    engine.transferredMessages.mockResolvedValueOnce([row]);
    engine.historyBefore.mockResolvedValueOnce("2026-07-01T00:00:00Z");
    view([sibling, envelope({ id: "before", recipient_device_id: OTHER, created_at: "2026-05-01T00:00:00Z" })]);
    expect(await screen.findByRole("link", { name: "Transfer message history" })).toBeTruthy();
  });

  it("shows transferred incoming and outgoing history without the missing history prompt", async () => {
    const row = { id: "old", conversationId: "conversation", mine: false, text: "first", created_at: "2026-08-01T00:00:00Z" };
    engine.transferredMessages.mockResolvedValueOnce([
      { ...row, id: "reply", created_at: "2026-08-02T00:00:00Z", mine: true, text: "second" }, row,
    ]);
    view([envelope({ id: row.id, recipient_device_id: OTHER, created_at: row.created_at })]);
    expect((await screen.findByText("first")).compareDocumentPosition(screen.getByText("second"))).toBe(4);
    expect(screen.getAllByText(/Transferred ·/)).toHaveLength(2);
    expect(screen.queryByText(/Earlier messages were encrypted for another device/i)).toBeNull();
    expect(engine.decryptEnvelope).not.toHaveBeenCalled();
  });

  it("keeps possible fan-out duplicates outside the live timeline but available to read", async () => {
    engine.transferredMessages.mockResolvedValueOnce([
      { id: "elsewhere", conversationId: "conversation", mine: false, text: "copy", created_at: "2026-09-06T12:00:00Z" },
    ]);
    decryptable.set("here", "native");
    view([envelope({ id: "here" })]);
    expect(await screen.findByText("native")).toBeTruthy();
    expect(screen.getByText("copy").closest("details")?.open).toBe(false);
    expect(screen.getByText("native").closest("details")).toBeNull();
  });

  it("preserves the inbox on a transfer store error", async () => {
    engine.transferredMessages.mockRejectedValueOnce(new Error("database unavailable"));
    decryptable.set("here", "available");
    view([envelope({ id: "here" })]);
    expect(await screen.findByText("available")).toBeTruthy();
  });

  it.each([true, false])("keeps the newest row in view after a banner loads only when following the thread (pinned=%s)", async (pinned) => {
    let resize = () => {};
    const observe = vi.fn();
    const disconnect = vi.fn();
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { resize = callback; }
      observe = observe;
      disconnect = disconnect;
    });
    const { container, unmount } = view([envelope({ id: "earlier", recipient_device_id: OTHER })]);
    const pane = container.querySelector<HTMLElement>(".overflow-y-auto")!;
    // jsdom has no Tailwind stylesheet or layout. Model a shrinking scrollport.
    pane.style.overflowY = "auto";
    await screen.findByText(/Earlier messages were encrypted for another device/i);
    await waitFor(() => expect(observe).toHaveBeenCalledWith(pane));
    let height = 500;
    let top = pinned ? 300 : 50;
    Object.defineProperties(pane, {
      scrollHeight: { value: 800 },
      clientHeight: { get: () => height },
      scrollTop: { get: () => top, set: value => { top = Math.min(value, 800 - height); } },
    });
    fireEvent.scroll(pane);
    height = 240;
    act(() => resize());
    expect(pane.scrollTop).toBe(pinned ? 560 : 50);
    unmount();
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it("hides an expired encrypted message without waiting for another inbox poll", async () => {
    vi.useFakeTimers();
    decryptable.set("expires", "disappearing text");
    await act(async () => { view([envelope({ id: "expires", expires_at: new Date(Date.now() + 1000).toISOString() })]); });
    expect(screen.getByText("disappearing text")).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
    expect(screen.queryByText("disappearing text")).toBeNull();
  });
  it("supports Enter to send while preserving Shift+Enter and IME composition", async () => {
    engine.encryptMessage.mockRejectedValueOnce(new Error("offline"));
    await act(async () => { view([]); });
    const input = await screen.findByLabelText("Write an encrypted message");
    fireEvent.change(input, { target: { value: "keyboard message" } });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(engine.encryptMessage).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(engine.encryptMessage).toHaveBeenCalledWith("peer", "me", "keyboard message"));
  });
  it("retains an unfinished secure draft when returning to the conversation", async () => {
    const first = view([]);
    fireEvent.change(await screen.findByLabelText("Write an encrypted message"), { target: { value: "unfinished private message" } });
    first.unmount();
    view([]);
    expect(await screen.findByLabelText("Write an encrypted message")).toHaveProperty("value", "unfinished private message");
  });

  it("keeps a draft and explains recipient readiness without posting a message", async () => {
    const error = new Error("not ready"); error.name = "PeerNotReadyError";
    engine.encryptMessage.mockRejectedValueOnce(error);
    const send = vi.spyOn(api, "sendEncryptedMessage");
    view([]);
    fireEvent.change(await screen.findByLabelText("Write an encrypted message"), { target: { value: "keep me" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Waiting for the other person to sign in and prepare secure messaging. Your draft is saved here; try sending again when they are ready.");
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Write an encrypted message")).toHaveProperty("value", "keep me");
  });
  it("renders one bubble per message, not one per device the message was fanned out to", async () => {
    decryptable.set("to-me", "hello from the peer");
    // Newest first, as the API returns them: the same message addressed to this
    // device and to the caller's other device.
    view([
      envelope({ id: "to-my-other-device", recipient_device_id: OTHER }),
      envelope({ id: "to-me" }),
    ]);
    expect(await screen.findByText("hello from the peer")).toBeTruthy();
    expect(screen.queryByText(/can’t be decrypted on this device/)).toBeNull();
    expect(screen.queryByText(/Earlier messages were encrypted for another device/i)).toBeNull();
  });

  it("still flags an envelope addressed to THIS device that will not decrypt", async () => {
    view([envelope({ id: "to-me-broken" })]);
    expect(await screen.findByText(/can’t be decrypted on this device/)).toBeTruthy();
  });

  it("explains a first message delivered only to older devices once, without trying their copies", async () => {
    view([
      envelope({ id: "old-1", recipient_device_id: OTHER, message_type: 0 }),
      envelope({ id: "old-2", recipient_device_id: "tablet", message_type: 0 }),
    ]);
    expect((await screen.findByRole("link", { name: "Transfer message history" })).getAttribute("href")).toBe("/settings/devices");
    expect(screen.getByText(/sync automatically when/i)).toBeTruthy();
    expect(await screen.findByText(/Settings.*Devices.*browser that can read/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Create a passcode" })).toBeNull();
    expect(screen.queryByLabelText("Messaging passcode")).toBeNull();
    expect(screen.queryByText(/No messages yet/)).toBeNull();
    expect(screen.queryByText(/can’t be decrypted on this device/)).toBeNull();
    expect(engine.decryptEnvelope).not.toHaveBeenCalled();
  });

  it("keeps the earlier history notice alongside the first readable message", async () => {
    decryptable.set("here", "first on this browser");
    view([
      envelope({ id: "here", message_type: 0 }),
      envelope({ id: "there", recipient_device_id: OTHER, created_at: "2026-08-01T12:00:00Z" }),
    ]);
    expect(await screen.findByText("first on this browser")).toBeTruthy();
    expect(screen.getByText(/Earlier messages were encrypted for another device/i)).toBeTruthy();
  });

  it("drops the history notice when the last inaccessible message expires", async () => {
    vi.useFakeTimers();
    await act(async () => {
      view([envelope({ id: "old", recipient_device_id: OTHER, expires_at: new Date(Date.now() + 1000).toISOString() })]);
    });
    expect(screen.getByText(/Earlier messages were encrypted for another device/i)).toBeTruthy();
    expect(recoveryAvailable).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
    expect(screen.queryByText(/Earlier messages were encrypted for another device/i)).toBeNull();
    expect(screen.getByText(/No messages yet/)).toBeTruthy();
  });

  it("does not let an older empty read overwrite a first incoming message from a poll", async () => {
    const stale = Promise.withResolvers<never[]>();
    engine.ownMessages.mockReturnValueOnce(stale.promise);
    const { rerender } = view([]);
    await waitFor(() => expect(engine.ownMessages).toHaveBeenCalledTimes(1));
    decryptable.set("first", "just arrived");
    rerender(<EncryptedThreadView conversationId="conversation" recipientId="peer" myUserId="me"
      envelopes={[envelope({ id: "first", message_type: 0 })]} />);
    expect(await screen.findByText("just arrived")).toBeTruthy();
    await act(async () => { stale.resolve([]); });
    expect(screen.getByText("just arrived")).toBeTruthy();
  });

  it("shows the first incoming message even when the local sent history fails to load", async () => {
    engine.ownMessages.mockRejectedValueOnce(new Error("storage unavailable"));
    decryptable.set("first", "hello");
    view([envelope({ id: "first", message_type: 0 })]);
    expect(await screen.findByText("hello")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toMatch(/sent messages/i);
    expect(screen.queryByText(/No messages yet/)).toBeNull();
  });

  it("keeps an already visible send when a poll brings the first reply but the outbox fails", async () => {
    engine.ownMessages.mockResolvedValueOnce([{
      id: "mine", conversationId: "conversation", text: "first send", created_at: "2026-09-06T11:00:00Z",
    }]);
    const { rerender } = view([]);
    await screen.findByText("first send");
    engine.ownMessages.mockRejectedValueOnce(new Error("storage unavailable"));
    decryptable.set("reply", "first reply");
    rerender(<EncryptedThreadView conversationId="conversation" recipientId="peer" myUserId="me"
      envelopes={[envelope({ id: "reply", message_type: 0 })]} />);
    expect(await screen.findByText("first reply")).toBeTruthy();
    expect(screen.getByText("first send")).toBeTruthy();
  });
});

// A sighted reader tells who said what from which side a bubble sits on, and
// sees new ones arrive. Neither is available to a screen reader unless the
// markup says so: the list is a labelled log, and each bubble names its sender.
describe("EncryptedThreadView for assistive technology", () => {
  it("is a labelled log whose bubbles name their sender", async () => {
    engine.ownMessages.mockResolvedValueOnce([{
      id: "mine", conversationId: "conversation", text: "on my way", created_at: "2026-09-06T11:00:00Z",
    }]);
    decryptable.set("reply", "see you soon");
    render(<EncryptedThreadView conversationId="conversation" recipientId="peer" myUserId="me" peerName="Ana"
      envelopes={[envelope({ id: "reply" })]} />);
    await screen.findByText("see you soon");
    const log = screen.getByRole("log", { name: "Encrypted conversation with Ana" });
    // "{sender}, {time}: {text}", the same reading as a standard thread's bubble.
    const said = [...log.querySelectorAll("li")].map((li) => li.textContent ?? "");
    expect(said.some((text) => text.startsWith(`You, ${absoluteTime("2026-09-06T11:00:00Z")}: on my way`))).toBe(true);
    expect(said.some((text) => text.startsWith(`Ana, ${absoluteTime("2026-09-06T12:00:00.000Z")}: see you soon`))).toBe(true);
  });

  // Nothing here can be deleted for both people, reported or attached to: the
  // shared bubble's actions are switched off for an encrypted thread.
  it("offers no Delete, Report, Seen receipt or attachment control", async () => {
    engine.ownMessages.mockResolvedValueOnce([{
      id: "mine", conversationId: "conversation", text: "on my way", created_at: "2026-09-06T11:00:00Z",
    }]);
    decryptable.set("reply", "see you soon");
    view([envelope({ id: "reply" })]);
    await screen.findByText("see you soon");
    expect(screen.getByText("on my way")).toBeTruthy();
    for (const name of [/delete/i, /report/i, /attach/i]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
      expect(screen.queryByRole("link", { name })).toBeNull();
    }
    expect(screen.queryByText("Seen")).toBeNull();
  });

  it("falls back to a generic sender when the other person's name is not known yet", async () => {
    decryptable.set("reply", "hello");
    view([envelope({ id: "reply" })]);
    await screen.findByText("hello");
    const log = screen.getByRole("log", { name: "Encrypted conversation" });
    // A time label opens the list; the message is the one item after it.
    const items = within(log).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[1].textContent).toBe(
      `Other person, ${absoluteTime("2026-09-06T12:00:00.000Z")}: hello` + items[1].querySelector("p + span")?.textContent,
    );
  });

  it("keeps the time under a sent message at full contrast", async () => {
    engine.ownMessages.mockResolvedValueOnce([{
      id: "mine", conversationId: "conversation", text: "on my way", created_at: "2026-09-06T11:00:00Z",
    }]);
    view([]);
    const bubble = (await screen.findByText("on my way")).parentElement!;
    const meta = bubble.querySelector("span:last-child")!;
    // text-accent-fg/70 on the accent fill measures 3.6:1 (light) and 3.3:1
    // (dark); the full token is 5.7:1 and 5.1:1.
    expect(meta.className).toContain("text-accent-fg");
    expect(meta.className).not.toMatch(/text-accent-fg\/\d/);
  });
});

// The standard thread's layout, from the same grouping: runs of consecutive
// messages from one side, a time label where the day changes or an hour
// passes, and one avatar per incoming run.
describe("EncryptedThreadView laid out like a standard thread", () => {
  const at = (time: string) => `2026-09-06T${time}.000Z`;
  const row = (text: string) => screen.getByText(text).closest("li")!;

  it("groups messages into runs under time labels, each message still its own list item", async () => {
    engine.ownMessages.mockResolvedValueOnce([{
      id: "mine", conversationId: "conversation", text: "on my way", created_at: at("12:02:00"),
    }]);
    for (const [id, text] of [["a", "one"], ["b", "two"], ["c", "much later"]]) decryptable.set(id, text);
    // Newest first, as the API returns them.
    view([
      envelope({ id: "c", created_at: at("14:00:00") }),
      envelope({ id: "b", created_at: at("12:01:00") }),
      envelope({ id: "a", created_at: at("12:00:00") }),
    ]);
    await screen.findByText("much later");
    const items = within(screen.getByRole("log")).getAllByRole("listitem");
    // A label opens the thread and another marks the gap of more than an hour.
    expect(items.map((li) => li.querySelector("p")?.textContent ?? li.textContent)).toEqual([
      separatorLabel(at("12:00:00")), "one", "two", "on my way", separatorLabel(at("14:00:00")), "much later",
    ]);
    // A run's messages sit close together; a new run stands off from the last.
    expect(row("one").className).toContain("mt-3");
    expect(row("two").className).toContain("mt-0.5");
    expect(row("on my way").className).toContain("mt-3");
    // One avatar per incoming run, beside its last message, and none for the reader.
    const avatars = screen.getAllByTestId("run-avatar");
    expect(avatars.map((avatar) => avatar.closest("li")?.querySelector("p")?.textContent)).toEqual(["two", "much later"]);
    // The peer's own picture: their id is the one the thread already sends to.
    expect(avatars[0].querySelector("img")?.getAttribute("src")).toBe(userAvatarUrl("peer"));
  });

  it("shows the name's initial, and asks for no picture, when the peer's id is not known", async () => {
    engine.transferredMessages.mockResolvedValueOnce([
      { id: "old", conversationId: "conversation", mine: false, text: "from before", created_at: "2026-08-01T00:00:00Z" },
    ]);
    render(<EncryptedThreadView conversationId="conversation" envelopes={[]} myUserId="me" peerName="Ana" />);
    await screen.findByText("from before");
    const avatar = screen.getByTestId("run-avatar");
    expect(avatar.querySelector("img")).toBeNull();
    expect(avatar.textContent).toBe("A");
  });

  // The list is a live region: an item that is replaced is announced again.
  it("keeps a message's list item when the head of its run disappears", async () => {
    // Midday, so the two messages cannot straddle a day and split into two runs.
    vi.useFakeTimers({ now: new Date(2026, 8, 6, 12) });
    decryptable.set("first", "going soon");
    decryptable.set("second", "staying");
    const now = Date.now();
    await act(async () => {
      view([
        envelope({ id: "second", created_at: new Date(now - 1000).toISOString() }),
        envelope({ id: "first", created_at: new Date(now - 2000).toISOString(), expires_at: new Date(now + 1000).toISOString() }),
      ]);
    });
    const kept = row("staying");
    expect(row("going soon").className).toContain("mt-3");
    expect(kept.className).toContain("mt-0.5");
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
    expect(screen.queryByText("going soon")).toBeNull();
    expect(row("staying")).toBe(kept);
    expect(kept.className).toContain("mt-3");
    expect(within(kept).getByTestId("run-avatar")).toBeTruthy();
  });

  it("keeps the other-devices notice and an unreadable message as items of the same list", async () => {
    view([envelope({ id: "broken" }), envelope({ id: "old", recipient_device_id: OTHER, created_at: "2026-08-01T00:00:00Z" })]);
    const placeholder = (await screen.findByText(/can’t be decrypted on this device/)).closest("li")!;
    const notice = screen.getByRole("link", { name: "Transfer message history" }).closest("li")!;
    const items = within(screen.getByRole("log")).getAllByRole("listitem");
    expect(items.indexOf(notice)).toBeGreaterThanOrEqual(0);
    expect(items.indexOf(placeholder)).toBeGreaterThan(items.indexOf(notice));
    // The notice is nobody's message; the unreadable one is the peer's, so it sits in their run.
    expect(within(notice).queryByTestId("run-avatar")).toBeNull();
    expect(within(placeholder).getByTestId("run-avatar")).toBeTruthy();
  });
});
