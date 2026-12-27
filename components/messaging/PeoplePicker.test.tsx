// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { api } from "@/lib/api";
import type { Person } from "@/lib/messaging/people";
import { PeoplePicker } from "./PeoplePicker";

const account = (id: string, name: string, has_avatar = false) => ({ id, username: id, display_name: name, bio: "", has_avatar });
const found = (...accounts: ReturnType<typeof account>[]) =>
  vi.spyOn(api, "searchAccounts").mockResolvedValue({ query: "a", accounts, limit: 5, offset: 0, total: accounts.length });
const onAdd = vi.fn();

function Harness({ people = [], exclude }: { people?: Person[]; exclude?: string[] }) {
  const [text, setText] = useState("");
  return <PeoplePicker label="Username" text={text} onText={setText} people={people} onAdd={onAdd} onRemove={vi.fn()} exclude={exclude} />;
}
const type = (value: string) => fireEvent.change(screen.getByLabelText("Username"), { target: { value } });

beforeEach(() => { found(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks(); });

it("suggests matching accounts as the name is typed and adds the one chosen, with its id", async () => {
  found(account("ana-id", "Ana"), account("anders-id", ""));
  render(<Harness />);
  type("an");
  fireEvent.click(await screen.findByRole("button", { name: "Ana @ana-id" }));
  expect(api.searchAccounts).toHaveBeenCalledWith("an", { limit: 5 }, expect.anything());
  expect(onAdd).toHaveBeenCalledExactlyOnceWith({ id: "ana-id", username: "ana-id", name: "Ana", hasAvatar: false });
  // Chosen: the field is ready for the next person.
  expect(screen.getByLabelText("Username")).toHaveProperty("value", "");
  expect(screen.queryByRole("list", { name: "Matching people" })).toBeNull();
});

// Search lists only public profiles, so an exact username has to stay usable.
it("adds a typed username that search does not know, from the Add button or a comma", () => {
  render(<Harness />);
  expect(screen.queryByRole("button", { name: "Add" })).toBeNull();
  type(" @Cy ");
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  expect(onAdd).toHaveBeenLastCalledWith({ username: "Cy" });
  type("dee");
  fireEvent.keyDown(screen.getByLabelText("Username"), { key: "," });
  expect(onAdd).toHaveBeenLastCalledWith({ username: "dee" });
});

it("does not suggest the reader, someone already chosen, or anyone while search is failing", async () => {
  found(account("me", "Me"), account("ana-id", "Ana"), account("ben-id", "Ben"));
  const view = render(<Harness people={[{ id: "ana-id", username: "ana", name: "Ana" }]} exclude={["me"]} />);
  type("e");
  type("en");
  expect(await screen.findByRole("button", { name: "Ben @ben-id" })).toBeTruthy();
  expect(screen.getAllByRole("button", { name: /@/ })).toHaveLength(1);
  // The chosen person is a removable chip.
  expect(screen.getByRole("button", { name: "Remove Ana" })).toBeTruthy();
  view.unmount();
  vi.mocked(api.searchAccounts).mockRejectedValue(new Error("offline"));
  render(<Harness />);
  type("be");
  await waitFor(() => expect(api.searchAccounts).toHaveBeenLastCalledWith("be", { limit: 5 }, expect.anything()));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: "Add" })).toBeTruthy();
});
