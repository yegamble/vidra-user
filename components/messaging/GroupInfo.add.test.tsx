// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ApiError, api } from "@/lib/api";
import type { ConversationSummary } from "@/lib/api";
import { GroupInfo } from "./GroupInfo";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const member = (id: string, name: string) => ({ user_id: id, username: id, display_name: name, has_avatar: false });
const group = (over: Partial<ConversationSummary> = {}): ConversationSummary => ({
  id: "g1", kind: "group", encrypted: false, muted: false, owner_id: "ben",
  members: [member("ben", "Ben"), member("me", "Me")],
  other_user_id: "ben", other_username: "ben", other_display_name: "Ben",
  last_message_body: "", updated_at: "t", last_message_at: "t", ...over,
});
const withAna = group({ members: [...group().members!, member("ana-id", "Ana")] });
const onChange = vi.fn();
const fail = (status: number) => new ApiError({ status, code: "x", message: "raw server text" });
const type = (value: string) => fireEvent.change(screen.getByLabelText("Username"), { target: { value } });

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.spyOn(api, "getConversation").mockImplementation(() => new Promise(() => {}));
  vi.spyOn(api, "addConversationMember").mockResolvedValue(withAna);
  vi.spyOn(api, "searchAccounts").mockResolvedValue({
    query: "an", limit: 5, offset: 0, total: 2,
    accounts: [{ id: "ana-id", username: "ana", display_name: "Ana", bio: "" }, { id: "ben", username: "ben", display_name: "Ben", bio: "" }],
  });
  render(<GroupInfo conversation={group()} meId="me" onChange={onChange} onClose={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Add people" }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks(); });

// Anyone added reads the whole history. The person adding has to be told
// before it happens, in exactly these words.
it("says the new person will see earlier messages before adding them, and adds only on confirmation", async () => {
  expect(screen.getByRole("dialog", { name: "Add people" })).toBeTruthy();
  type("an");
  fireEvent.click(await screen.findByRole("button", { name: "Ana @ana" }));
  // Ben is already in the group, so he is not offered.
  expect(screen.queryByRole("button", { name: "Ben @ben" })).toBeNull();
  expect(screen.getByText("Ana will be able to see all earlier messages in this chat.")).toBeTruthy();
  expect(api.addConversationMember).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(withAna));
  expect(api.addConversationMember).toHaveBeenCalledExactlyOnceWith("g1", { userId: "ana-id" });
  expect(screen.getByRole("dialog", { name: "Group info" })).toBeTruthy();
});

it("adds a typed username the search does not list, and can be cancelled before anything is sent", async () => {
  type("cy");
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  expect(screen.getByText("@cy will be able to see all earlier messages in this chat.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(api.addConversationMember).not.toHaveBeenCalled();
  type("cy");
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  await waitFor(() => expect(api.addConversationMember).toHaveBeenCalledExactlyOnceWith("g1", { username: "cy" }));
});

it.each([
  [409, "They left this group and can't be added back."],
  [422, "This group is full."],
  [403, "You can't add this person."],
  [404, "No user found with that username."],
  [429, "You're doing that too often. Try again later."],
])("explains a refused add (%i) in a sentence", async (status, sentence) => {
  vi.mocked(api.addConversationMember).mockRejectedValue(fail(status));
  type("cy");
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  expect((await screen.findByRole("alert")).textContent).toBe(sentence);
  expect(screen.queryByText("raw server text")).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
});
