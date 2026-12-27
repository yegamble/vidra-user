// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@/components/ReportButton", () => ({ ReportButton: () => null }));

import { buildTimeline } from "@/lib/messaging/grouping";
import { MessageGroup, MessageRow } from "./MessageGroup";

const message = (id: string, sender: string, name: string, second: number) => ({
  id, sender_id: sender, sender_display_name: name, sender_username: sender, body: `from ${sender} ${id}`,
  created_at: new Date(Date.UTC(2026, 8, 6, 11, 0, second)).toISOString(),
});
const runs = () => buildTimeline(
  [message("m1", "ana", "Ana", 1), message("m2", "ana", "Ana", 2), message("m3", "ben", "", 3), message("m4", "me", "Me", 4)],
  { meId: "me" },
).filter(item => item.kind === "run");
// Every picture fails to load, so each avatar falls back to its name's initial.
function show(showSender: boolean) {
  const { container } = render(
    <>{runs().map(run => (
      <MessageGroup key={run.id} run={run} otherName="Launch crew" showSender={showSender} onDeleted={vi.fn()} onRetry={vi.fn()} onDiscard={vi.fn()} />
    ))}</>,
  );
  container.querySelectorAll("img").forEach(img => fireEvent.error(img));
}
afterEach(cleanup);

// With several people writing, a bubble with no name cannot be attributed.
it("names the sender once above each incoming run in a group, and never above the reader's own", () => {
  show(true);
  expect(screen.getAllByTestId("run-sender").map(label => label.textContent)).toEqual(["Ana", "ben"]);
  // The fallback avatar is the sender's initial, not the group's.
  expect(screen.getAllByTestId("run-avatar").map(avatar => avatar.textContent)).toEqual(["A", "B"]);
});

it("leaves a direct conversation as it was: no name labels", () => {
  show(false);
  expect(screen.queryByTestId("run-sender")).toBeNull();
  expect(screen.getAllByTestId("run-avatar").map(avatar => avatar.textContent)).toEqual(["L", "L"]);
});

// A list that is one item per message (the encrypted thread's) lays a run out
// row by row, around its own bubbles.
it("lays a run out flat, each message a list item of the caller's list", () => {
  const [incoming, , own] = runs();
  render(
    <ul>{[incoming, own].flatMap(run => run.messages.map((rm, index) => (
      <MessageRow key={rm.message.id} run={run} index={index} name="Ana" flat><b>{rm.message.id}</b></MessageRow>
    )))}</ul>,
  );
  const items = screen.getAllByRole("listitem");
  expect(items.map(item => item.textContent)).toEqual(["m1", "m2", "m4"]);
  expect(items.every(item => item.parentElement?.tagName === "UL")).toBe(true);
  // Still one avatar per incoming run, beside its last message.
  expect(items.map(item => within(item).queryByTestId("run-avatar") !== null)).toEqual([false, true, false]);
  // The run's spacing moves onto its rows.
  expect(items.map(item => /\bmt-3\b/.test(item.className))).toEqual([true, false, true]);
});

it("shows the initial without requesting a picture for a sender with no id", () => {
  const [run] = buildTimeline([message("m1", "", "", 1)], { meId: "me" }).filter(item => item.kind === "run");
  render(<MessageGroup run={run} otherName="Ana" onDeleted={vi.fn()} onRetry={vi.fn()} onDiscard={vi.fn()} />);
  const avatar = screen.getByTestId("run-avatar");
  expect(avatar.querySelector("img")).toBeNull();
  expect(avatar.textContent).toBe("A");
});
