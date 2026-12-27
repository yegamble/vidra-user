// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError, api } from "@/lib/api";
import type { Conversation } from "@/lib/api";
import { NewMessageButton } from "./NewMessageButton";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/components/auth/AuthProvider", () => ({ useSession: () => ({ status: "authed", user: { id: "me" } }) }));
vi.mock("@/lib/e2ee/availability", () => ({ useE2EEAvailable: () => true }));
vi.mock("@/components/ui/Toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

const conversation = (over: Partial<Conversation>): Conversation =>
  ({ id: "c", kind: "direct", other_user_id: "bob-id", encrypted: false, created_at: "t", updated_at: "t", ...over });
const fail = (status: number) => new ApiError({ status, code: "x", message: "raw server text" });
let groups = 0;

beforeEach(() => {
  groups = 0;
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.spyOn(api, "searchAccounts").mockResolvedValue({
    query: "an", limit: 5, offset: 0, total: 1, accounts: [{ id: "ana-id", username: "ana", display_name: "Ana", bio: "" }],
  });
  // A username names one person (the pair); a list of people makes a new group every time.
  vi.spyOn(api, "startConversation").mockImplementation(async (target) =>
    typeof target === "object" && (target.recipientIds || target.recipientUsernames)
      ? conversation({ id: `g${++groups}`, kind: "group" })
      : conversation({ id: "c", other_user_id: `${(target as { recipientUsername: string }).recipientUsername}-id` }));
  vi.spyOn(api, "sendMessage").mockResolvedValue({} as never);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks(); });

function compose() {
  render(<NewMessageButton />);
  fireEvent.click(screen.getByRole("button", { name: "New message" }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("Message"), { target: { value: "hello" } });
  return dialog;
}
const typeName = (dialog: ReturnType<typeof compose>, value: string) =>
  fireEvent.change(dialog.getByLabelText("Username"), { target: { value } });
/** Ana from the suggestions (id known), then bob typed and left in the field. */
async function anaAndBob(dialog: ReturnType<typeof compose>) {
  typeName(dialog, "an");
  fireEvent.click(await dialog.findByRole("button", { name: "Ana @ana" }));
  typeName(dialog, "bob");
}
const send = (dialog: ReturnType<typeof compose>) => fireEvent.click(dialog.getByRole("button", { name: "Send" }));

it("still messages one person exactly as before: by username, with the encrypted option, and no group fields", async () => {
  const dialog = compose();
  typeName(dialog, "bob");
  expect(dialog.queryByLabelText("Group name (optional)")).toBeNull();
  expect(dialog.getByLabelText("End-to-end encrypted")).toHaveProperty("disabled", false);
  send(dialog);
  await waitFor(() => expect(push).toHaveBeenCalledWith("/messages/c"));
  expect(api.startConversation).toHaveBeenCalledExactlyOnceWith({ recipientUsername: "bob" });
  expect(api.sendMessage).toHaveBeenCalledExactlyOnceWith("c", "hello");
});

it("makes a group once a second person is named: a name field, no encryption, and the new thread opens", async () => {
  const dialog = compose();
  await anaAndBob(dialog);
  const name = dialog.getByLabelText("Group name (optional)");
  expect(name).toHaveProperty("maxLength", 80);
  fireEvent.change(name, { target: { value: " Launch crew " } });
  expect(dialog.getByLabelText("End-to-end encrypted")).toHaveProperty("disabled", true);
  expect(dialog.getByText("Group chats aren't end-to-end encrypted yet.")).toBeTruthy();
  send(dialog);
  await waitFor(() => expect(push).toHaveBeenCalledWith("/messages/g1"));
  // One request: Ana by the id her suggestion carried, bob by the username typed.
  // Nothing is opened with bob alone to learn who he is.
  expect(api.startConversation).toHaveBeenCalledExactlyOnceWith({
    recipientIds: ["ana-id"], recipientUsernames: ["bob"], title: "Launch crew",
  });
  expect(api.sendMessage).toHaveBeenCalledExactlyOnceWith("g1", "hello");
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("never sends a group as encrypted, even when the box was ticked while it was still one person", async () => {
  const dialog = compose();
  typeName(dialog, "an");
  fireEvent.click(dialog.getByLabelText("End-to-end encrypted"));
  fireEvent.click(await dialog.findByRole("button", { name: "Ana @ana" }));
  typeName(dialog, "bob");
  expect(dialog.queryByLabelText("Disappearing messages")).toBeNull();
  send(dialog);
  await waitFor(() => expect(push).toHaveBeenCalledWith("/messages/g1"));
  expect(api.startConversation).toHaveBeenCalledExactlyOnceWith({ recipientIds: ["ana-id"], recipientUsernames: ["bob"] });
});

// The server makes a new group every time; the same people may want two.
it("lets the same people make another, separate group", async () => {
  for (const id of ["g1", "g2"]) {
    const dialog = compose();
    await anaAndBob(dialog);
    send(dialog);
    await waitFor(() => expect(push).toHaveBeenLastCalledWith(`/messages/${id}`));
    cleanup();
  }
});

it("does not make a second group when only the first message failed: it sends again to the one it made", async () => {
  vi.mocked(api.sendMessage).mockRejectedValueOnce(fail(500));
  const dialog = compose();
  await anaAndBob(dialog);
  send(dialog);
  expect(await dialog.findByText("The group was created, but your message wasn't sent. Try again.")).toBeTruthy();
  expect(dialog.getByLabelText("Username")).toHaveProperty("disabled", true);
  send(dialog);
  await waitFor(() => expect(push).toHaveBeenCalledWith("/messages/g1"));
  expect(groups).toBe(1);
  expect(api.sendMessage).toHaveBeenCalledTimes(2);
});

it.each([
  [422, "A group can have up to 20 people, and its name up to 80 characters."],
  [403, "You can't message one of these people."],
  [429, "You're doing that too often. Try again later."],
])("explains a refused group (%i) in a sentence and keeps what was typed", async (status, sentence) => {
  const dialog = compose();
  await anaAndBob(dialog);
  vi.mocked(api.startConversation).mockRejectedValue(fail(status));
  send(dialog);
  expect(await dialog.findByText(sentence)).toBeTruthy();
  expect(dialog.queryByText("raw server text")).toBeNull();
  expect(dialog.getByLabelText("Message")).toHaveProperty("value", "hello");
  expect(push).not.toHaveBeenCalled();
});

it("says so when someone named is not an account", async () => {
  const dialog = compose();
  await anaAndBob(dialog);
  vi.mocked(api.startConversation).mockRejectedValue(fail(404));
  send(dialog);
  expect(await dialog.findByText("One of these people couldn't be found.")).toBeTruthy();
  expect(api.sendMessage).not.toHaveBeenCalled();
});

it("names two typed people by username alone", async () => {
  const dialog = compose();
  typeName(dialog, "cyd");
  fireEvent.click(dialog.getByRole("button", { name: "Add" }));
  typeName(dialog, "bob");
  send(dialog);
  await waitFor(() => expect(push).toHaveBeenCalledWith("/messages/g1"));
  expect(api.startConversation).toHaveBeenCalledExactlyOnceWith({ recipientUsernames: ["cyd", "bob"] });
});
