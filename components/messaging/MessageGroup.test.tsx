// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@/components/ReportButton", () => ({ ReportButton: () => null }));

import { buildTimeline } from "@/lib/messaging/grouping";
import { MessageGroup } from "./MessageGroup";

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
