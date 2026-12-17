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
    id: "c", other_user_id: "peer", encrypted: true, created_at: "t", updated_at: "t",
  });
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

it("sends once from the dialog and shows the first message even in an already open thread", async () => {
  stashEncryptedDraft("c", "first message");
  const dialog = await compose();
  fireEvent.click(dialog.getByRole("button", { name: "Send encrypted" }));
  await waitFor(() => expect(push).toHaveBeenCalledWith("/messages/c?to=peer"));
  expect(api.startConversation).toHaveBeenCalledWith({ recipientUsername: "bob", encrypted: true });
  expect(engine.encryptMessage).toHaveBeenCalledWith("peer", "me", "first message");
  expect(api.sendEncryptedMessage).toHaveBeenCalledExactlyOnceWith("c", { sender_device_id: "here", envelopes });
  expect(api.sendMessage).not.toHaveBeenCalled();
  expect(engine.recordOwnMessage).toHaveBeenCalledWith(expect.objectContaining({ text: "first message" }));
  expect(await screen.findByText("first message")).toBeTruthy();
  expect(readEncryptedDraft("c")).toBeUndefined();
});

it("keeps Continue draft-only and updates a mounted composer", async () => {
  const dialog = await compose();
  fireEvent.click(dialog.getByRole("button", { name: /Continue/ }));
  await waitFor(() => expect(screen.getByLabelText("Write an encrypted message")).toHaveProperty("value", "first message"));
  expect(api.sendEncryptedMessage).not.toHaveBeenCalled();
  expect(api.sendMessage).not.toHaveBeenCalled();
});

it("respects a matching timed draft when sending directly from the dialog", async () => {
  stashEncryptedDraft("c", "first message", "1h");
  const dialog = await compose();
  fireEvent.click(dialog.getByRole("button", { name: "Send encrypted" }));
  await waitFor(() => expect(push).toHaveBeenCalled());
  expect(api.sendEncryptedMessage).toHaveBeenCalledWith("c", expect.objectContaining({ expires_in_seconds: 3600 }));
  expect(readEncryptedDraft("c")).toBeUndefined();
});

it("keeps the text for retry when the recipient is unready", async () => {
  engine.encryptMessage.mockRejectedValueOnce(Object.assign(new Error(), { name: "PeerNotReadyError" }));
  const dialog = await compose();
  fireEvent.click(dialog.getByRole("button", { name: "Send encrypted" }));
  expect(await dialog.findByText(/Waiting for the other person.*Continue/)).toBeTruthy();
  expect(dialog.getByLabelText("Message")).toHaveProperty("value", "first message");
  expect(push).not.toHaveBeenCalled();
  expect(api.sendMessage).not.toHaveBeenCalled();
  expect(api.sendEncryptedMessage).not.toHaveBeenCalled();
});

it("explains why Continue cannot replace another draft", async () => {
  stashEncryptedDraft("c", "earlier draft");
  const dialog = await compose();
  fireEvent.click(dialog.getByRole("button", { name: /Continue/ }));
  expect(await dialog.findByText(/already has a draft/i)).toBeTruthy();
  expect(readEncryptedDraft("c")).toBe("earlier draft");
});
