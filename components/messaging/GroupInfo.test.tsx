// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ApiError, api } from "@/lib/api";
import type { ConversationSummary } from "@/lib/api";
import { GroupInfo } from "./GroupInfo";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const member = (id: string, name: string) => ({ user_id: id, username: id, display_name: name, has_avatar: false });
const group = (over: Partial<ConversationSummary> = {}): ConversationSummary => ({
  id: "g1", kind: "group", title: "Launch crew", encrypted: false, muted: false, owner_id: "ana",
  members: [member("ana", "Ana"), member("me", "Me"), member("ben", "Ben")],
  other_user_id: "ana", other_username: "ana", other_display_name: "Ana",
  last_message_body: "", updated_at: "t", last_message_at: "t", ...over,
});
const onChange = vi.fn();
const fail = (status: number) => new ApiError({ status, code: "x", message: "raw server text" });
const show = (conversation = group()) =>
  render(<GroupInfo conversation={conversation} meId="me" onChange={onChange} onClose={vi.fn()} />);
const row = (name: string) => within(screen.getByText(name).closest("li") as HTMLElement);

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.spyOn(api, "getConversation").mockImplementation(async () => group());
  vi.spyOn(api, "removeConversationMember").mockResolvedValue(undefined);
  vi.spyOn(api, "muteConversation").mockResolvedValue(undefined);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks(); });

it("lists every member, marking the owner and the reader", () => {
  show();
  expect(screen.getByRole("dialog", { name: "Group info" })).toBeTruthy();
  expect(screen.getAllByRole("listitem")).toHaveLength(3);
  expect(row("Ana").getByText("Owner")).toBeTruthy();
  expect(row("Me").getByText("You")).toBeTruthy();
  expect(row("Ben").queryByText(/Owner|You/)).toBeNull();
});

// Only the owner may remove someone; anyone else's attempt is a 403.
it("offers Remove to the owner only, and never on the owner's own row", async () => {
  show();
  expect(screen.queryByRole("button", { name: /^Remove/ })).toBeNull();
  cleanup();
  show(group({ owner_id: "me" }));
  expect(row("Me").queryByRole("button", { name: /^Remove/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Remove Ben from the group" }));
  await waitFor(() => expect(onChange).toHaveBeenCalled());
  expect(api.removeConversationMember).toHaveBeenCalledExactlyOnceWith("g1", "ben");
  expect(onChange.mock.lastCall?.[0].members.map((m: { user_id: string }) => m.user_id)).toEqual(["ana", "me"]);
});

it("shows the members the server has now, not only the ones the inbox row was loaded with", async () => {
  vi.mocked(api.getConversation).mockResolvedValue(group({ members: [...group().members!, member("cy", "Cy")] }));
  show();
  await waitFor(() => expect(onChange).toHaveBeenCalled());
  expect(onChange.mock.lastCall?.[0].members).toHaveLength(4);
});

it("mutes and unmutes the group for the reader", async () => {
  const view = show();
  const toggle = screen.getByRole("switch", { name: "Mute notifications" });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(toggle);
  await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ muted: true })));
  expect(api.muteConversation).toHaveBeenCalledExactlyOnceWith("g1", true);
  view.rerender(<GroupInfo conversation={group({ muted: true })} meId="me" onChange={onChange} onClose={vi.fn()} />);
  expect(screen.getByRole("switch", { name: "Mute notifications" }).getAttribute("aria-checked")).toBe("true");
});

it("asks before leaving, then leaves with the reader's own id and returns to the inbox", async () => {
  show();
  fireEvent.click(screen.getByRole("button", { name: "Leave group" }));
  expect(api.removeConversationMember).not.toHaveBeenCalled();
  expect(screen.getByRole("dialog", { name: "Leave this group?" })).toBeTruthy();
  expect(screen.getByText(/won't be able to add you back/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.getByRole("dialog", { name: "Group info" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Leave group" }));
  fireEvent.click(screen.getByRole("button", { name: "Leave group" }));
  await waitFor(() => expect(push).toHaveBeenCalledWith("/messages"));
  expect(api.removeConversationMember).toHaveBeenCalledExactlyOnceWith("g1", "me");
  expect(onChange).toHaveBeenLastCalledWith(null);
});

it("says in plain words why an action failed, and stays in the group", async () => {
  vi.mocked(api.muteConversation).mockRejectedValueOnce(fail(429));
  show(group({ owner_id: "me" }));
  fireEvent.click(screen.getByRole("switch", { name: "Mute notifications" }));
  expect((await screen.findByRole("alert")).textContent).toBe("You're doing that too often. Try again later.");
  vi.mocked(api.removeConversationMember).mockRejectedValueOnce(fail(403));
  fireEvent.click(screen.getByRole("button", { name: "Remove Ben from the group" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Only the group's owner can remove people."));
  expect(screen.queryByText("raw server text")).toBeNull();
  expect(push).not.toHaveBeenCalled();
});

// The members are re-read when the panel opens. An answer that left before a
// change was made must not undo it on screen.
it("does not let the opening re-read overwrite a change made while it was in flight", async () => {
  let answer!: (value: ConversationSummary) => void;
  vi.mocked(api.getConversation).mockImplementation(() => new Promise(resolve => { answer = resolve; }));
  show();
  fireEvent.click(screen.getByRole("switch", { name: "Mute notifications" }));
  await waitFor(() => expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ muted: true })));
  answer(group({ muted: false }));
  await Promise.resolve();
  expect(onChange).toHaveBeenCalledOnce();
});
