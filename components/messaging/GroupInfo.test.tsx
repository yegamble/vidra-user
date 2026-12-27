// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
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
// The panel shows the group it is given; this holds it as the thread does, so
// a change the panel reports is what it shows next.
function Live({ start }: { start: ConversationSummary }) {
  const [conversation, setConversation] = useState(start);
  return (
    <GroupInfo
      conversation={conversation}
      meId="me"
      onChange={(next) => { onChange(next); if (next) setConversation(next); }}
      onClose={vi.fn()}
    />
  );
}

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

// Someone who has already left is still listed until the panel is told. Core
// answers the owner's Remove with a 404 whose code is the same whether that
// person is not in the group or the group is gone for the reader, so the panel
// asks for the group as it now is: if it answers, its members are the truth
// and there is nothing to report.
it("drops the row of someone who had already left, and does not call that a failure", async () => {
  const stale = group({ owner_id: "me" });
  const now = group({ owner_id: "me", members: [member("ana", "Ana"), member("me", "Me"), member("cy", "Cy")] });
  vi.mocked(api.getConversation).mockResolvedValueOnce(stale).mockResolvedValue(now);
  vi.mocked(api.removeConversationMember)
    .mockRejectedValueOnce(new ApiError({ status: 404, code: "not_found", message: "member not found" }));
  render(<Live start={stale} />);
  await waitFor(() => expect(onChange).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole("button", { name: "Remove Ben from the group" }));
  await waitFor(() => expect(screen.queryByText("Ben")).toBeNull());
  expect(screen.queryByRole("alert")).toBeNull();
  // The list is the server's, not the old one minus a row.
  expect(screen.getByText("Cy")).toBeTruthy();
  expect(api.removeConversationMember).toHaveBeenCalledExactlyOnceWith("g1", "ben");
  expect(api.getConversation).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("button", { name: "Remove Cy from the group" }).hasAttribute("disabled")).toBe(false);
});

it("still says the group is gone when it is the group, not the person, that was not found", async () => {
  const stale = group({ owner_id: "me" });
  vi.mocked(api.getConversation).mockResolvedValueOnce(stale).mockRejectedValue(fail(404));
  vi.mocked(api.removeConversationMember)
    .mockRejectedValueOnce(new ApiError({ status: 404, code: "not_found", message: "conversation not found" }));
  render(<Live start={stale} />);
  await waitFor(() => expect(onChange).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole("button", { name: "Remove Ben from the group" }));
  expect((await screen.findByRole("alert")).textContent).toBe("This group is no longer available to you.");
  expect(api.getConversation).toHaveBeenCalledTimes(2);
  expect(screen.getByText("Ben")).toBeTruthy();
  expect(onChange).toHaveBeenCalledOnce();
});

// Only a 404 is ambiguous. Any other refusal is said as before, and the group
// is not asked for again.
it("does not re-read the group when a removal fails for another reason", async () => {
  const stale = group({ owner_id: "me" });
  vi.mocked(api.getConversation).mockResolvedValue(stale);
  vi.mocked(api.removeConversationMember).mockRejectedValueOnce(fail(403));
  render(<Live start={stale} />);
  await waitFor(() => expect(onChange).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole("button", { name: "Remove Ben from the group" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Only the group's owner can remove people.");
  expect(api.getConversation).toHaveBeenCalledOnce();
  expect(screen.getByText("Ben")).toBeTruthy();
});
