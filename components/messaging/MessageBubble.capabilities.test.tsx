// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/ReportButton", () => ({ ReportButton: () => <button type="button">Report</button> }));

import { absoluteTime } from "@/lib/messaging/time";
import { ENCRYPTED_CAPABILITIES, MessageBubble } from "./MessageBubble";

const AT = "2026-09-06T11:00:00Z";
const file = { id: "a1", kind: "pdf", content_type: "application/pdf", filename: "plan.pdf", size_bytes: 10 };
const rm = (sender: string, seen = false) => ({
  message: { id: "m-" + sender, sender_id: sender, sender_display_name: "Ana", body: "see the plan", created_at: AT, attachments: [file] },
  position: "single",
  seen,
});

function show(mine: boolean, extra: Partial<Parameters<typeof MessageBubble>[0]> = {}) {
  return render(
    <MessageBubble rm={rm(mine ? "me" : "ana", mine) as never} mine={mine}
      onDeleted={() => {}} onRetry={() => {}} onDiscard={() => {}} {...extra} />,
  );
}

afterEach(cleanup);

// One bubble serves both thread kinds. What a thread lets a reader do with a
// message is a flag on the bubble, never a second copy of it.
describe("MessageBubble capabilities", () => {
  it("offers everything by default, as the standard thread always has", () => {
    show(true);
    expect(screen.getByRole("button", { name: "Delete this message" })).toBeTruthy();
    expect(screen.getByText("Seen")).toBeTruthy();
    expect(screen.getByText("plan.pdf")).toBeTruthy();
    cleanup();
    show(false);
    expect(screen.getByRole("button", { name: "Report" })).toBeTruthy();
  });

  it("offers no Delete, Report, attachment or Seen receipt when a thread turns them off", () => {
    show(true, { capabilities: ENCRYPTED_CAPABILITIES });
    expect(screen.getByText("see the plan")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Delete this message" })).toBeNull();
    expect(screen.queryByText("Seen")).toBeNull();
    expect(screen.queryByText("plan.pdf")).toBeNull();
    cleanup();
    show(false, { capabilities: ENCRYPTED_CAPABILITIES });
    expect(screen.queryByRole("button", { name: "Report" })).toBeNull();
    expect(screen.queryByText("plan.pdf")).toBeNull();
  });

  it("turns each one off by itself", () => {
    show(true, { capabilities: { delete: true, report: true, attachments: true, seen: false } });
    expect(screen.getByRole("button", { name: "Delete this message" })).toBeTruthy();
    expect(screen.getByText("plan.pdf")).toBeTruthy();
    expect(screen.queryByText("Seen")).toBeNull();
  });

  it("reads as the sender it is given, then the time, then the text and the thread's own note", () => {
    const { container } = show(true, { capabilities: ENCRYPTED_CAPABILITIES, senderName: "Vous", meta: "3h ago · disappears" });
    expect(container.textContent).toBe(`Vous, ${absoluteTime(AT)}: see the plan3h ago · disappears`);
    // The note sits inside the bubble, at full contrast on the accent fill.
    const note = screen.getByText("3h ago · disappears");
    expect(note.parentElement).toBe(screen.getByText("see the plan").parentElement);
    expect(note.className).toContain("text-accent-fg");
    expect(note.className).not.toMatch(/text-accent-fg\/\d/);
  });
});
