// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { setE2EEUser } from "@/lib/e2ee/session";
import { readEncryptedDraft, stashEncryptedDraft } from "@/lib/e2ee/drafts";
import { EncryptedThreadView } from "./e2ee/EncryptedThreadView";
import { NewMessageButton } from "./NewMessageButton";

const push = vi.fn();
const device = { device_id: "here", device_name: "browser", fingerprint: "fp" };
const envelopes = [{ recipient_device_id: "there", message_type: 0, ciphertext: "opaque" }];
const engine = {
  encryptMessage: vi.fn(), recordOwnMessage: vi.fn(async () => {}), ownMessages: async () => [],
};
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/lib/e2ee/availability", () => ({ useE2EEAvailable: () => true }));
vi.mock("@/lib/e2ee/engine", () => ({ getEngine: async () => engine }));
vi.mock("@/lib/e2ee/prepare", () => ({ prepareDevice: async () => device }));
vi.mock("@/components/ui/Toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

beforeEach(() => {
  setE2EEUser("me");
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  engine.encryptMessage.mockResolvedValue({ sender_device_id: "here", envelopes, skipped: [] });
  vi.spyOn(api, "startConversation").mockResolvedValue({
    id: "c", kind: "direct", other_user_id: "peer", encrypted: true, created_at: "t", updated_at: "t",
  });
  vi.spyOn(api, "searchAccounts").mockResolvedValue({ query: "", accounts: [], limit: 5, offset: 0, total: 0 });
  vi.spyOn(api, "messageRecovery").mockResolvedValue({ public_key: "" });
  vi.spyOn(api, "sendMessage");
  vi.spyOn(api, "sendEncryptedMessage").mockResolvedValue({
    conversation_id: "c", envelope_count: 1, created_at: new Date().toISOString(),
  });
});
afterEach(() => {
  cleanup();
  setE2EEUser(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

async function compose() {
  render(<><NewMessageButton /><EncryptedThreadView conversationId="c" recipientId="peer" myUserId="me" envelopes={[]} /></>);
  await screen.findByLabelText("Write an encrypted message");
  fireEvent.click(screen.getByRole("button", { name: "New message" }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("Username"), { target: { value: "bob" } });
  fireEvent.change(dialog.getByLabelText("Message"), { target: { value: "first message" } });
  fireEvent.click(dialog.getByLabelText("End-to-end encrypted"));
  return dialog;
}

it("has one Send button for an encrypted message, and no separate Continue step", async () => {
  const dialog = await compose();
  expect(dialog.getByRole("button", { name: "Send" })).toBeTruthy();
  expect(dialog.queryByRole("button", { name: /Continue/ })).toBeNull();
  expect(dialog.queryByRole("button", { name: "Send encrypted" })).toBeNull();
  expect(dialog.queryByText(/Continue/)).toBeNull();
});

it("sends once from the dialog and shows the first message even in an already open thread", async () => {
  stashEncryptedDraft("c", "first message");
  const dialog = await compose();
  fireEvent.click(dialog.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(push).toHaveBeenCalledWith("/messages/c?to=peer"));
  expect(api.startConversation).toHaveBeenCalledWith({ recipientUsername: "bob", encrypted: true });
  expect(engine.encryptMessage).toHaveBeenCalledWith("peer", "me", "first message");
  expect(api.sendEncryptedMessage).toHaveBeenCalledExactlyOnceWith("c", { sender_device_id: "here", envelopes });
  expect(api.sendMessage).not.toHaveBeenCalled();
  expect(engine.recordOwnMessage).toHaveBeenCalledWith(expect.objectContaining({ text: "first message" }));
  expect(await screen.findByText("first message")).toBeTruthy();
  expect(readEncryptedDraft("c")).toBeUndefined();
});

it("respects a matching timed draft when sending directly from the dialog", async () => {
  stashEncryptedDraft("c", "first message", "1h");
  const dialog = await compose();
  fireEvent.click(dialog.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(push).toHaveBeenCalled());
  expect(api.sendEncryptedMessage).toHaveBeenCalledWith("c", expect.objectContaining({ expires_in_seconds: 3600 }));
  expect(readEncryptedDraft("c")).toBeUndefined();
});

// The step that Continue existed for: a timer on the very first message.
it("applies a disappearing timer chosen in the dialog", async () => {
  const dialog = await compose();
  fireEvent.change(dialog.getByLabelText("Disappearing messages"), { target: { value: "1d" } });
  fireEvent.click(dialog.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(push).toHaveBeenCalled());
  expect(api.sendEncryptedMessage).toHaveBeenCalledWith("c", expect.objectContaining({ expires_in_seconds: 86400 }));
});

it("keeps a message the recipient cannot receive yet as a draft in its thread, and says why", async () => {
  engine.encryptMessage.mockRejectedValueOnce(Object.assign(new Error(), { name: "PeerNotReadyError" }));
  const dialog = await compose();
  fireEvent.change(dialog.getByLabelText("Disappearing messages"), { target: { value: "1h" } });
  fireEvent.click(dialog.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(push).toHaveBeenCalledWith("/messages/c?to=peer"));
  expect(screen.queryByRole("dialog")).toBeNull();
  const composer = screen.getByLabelText("Write an encrypted message");
  expect(composer).toHaveProperty("value", "first message");
  expect(screen.getByLabelText("Disappearing messages timer")).toHaveProperty("value", "1h");
  expect(screen.getByText(/Waiting for the other person/)).toBeTruthy();
  // The reason stays with the draft while it is edited.
  fireEvent.change(composer, { target: { value: "first message, edited" } });
  expect(screen.getByText(/Waiting for the other person/)).toBeTruthy();
  expect(api.sendMessage).not.toHaveBeenCalled();
  expect(api.sendEncryptedMessage).not.toHaveBeenCalled();
});

it("does not overwrite a different draft already waiting in that thread", async () => {
  stashEncryptedDraft("c", "earlier draft");
  engine.encryptMessage.mockRejectedValueOnce(Object.assign(new Error(), { name: "PeerNotReadyError" }));
  const dialog = await compose();
  fireEvent.click(dialog.getByRole("button", { name: "Send" }));
  expect(await dialog.findByText(/already holds a different draft/i)).toBeTruthy();
  expect(dialog.getByLabelText("Message")).toHaveProperty("value", "first message");
  expect(readEncryptedDraft("c")).toBe("earlier draft");
  expect(push).not.toHaveBeenCalled();
});

it("keeps the text in the dialog when the send fails for any other reason", async () => {
  engine.encryptMessage.mockRejectedValueOnce(new Error("network down"));
  const dialog = await compose();
  fireEvent.click(dialog.getByRole("button", { name: "Send" }));
  expect(await dialog.findByText(/network down|Could not send/)).toBeTruthy();
  expect(dialog.getByLabelText("Message")).toHaveProperty("value", "first message");
  expect(readEncryptedDraft("c")).toBeUndefined();
  expect(push).not.toHaveBeenCalled();
});
