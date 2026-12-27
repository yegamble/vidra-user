// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api";
import { MessageBubble } from "./MessageBubble";

const mine = {
  message: {
    id: "m1", conversation_id: "c1", sender_id: "me", body: "sent to the wrong person",
    created_at: "2026-09-06T11:00:00Z", deleted: false,
  },
  seen: false,
};
const onDeleted = vi.fn();

function show() {
  render(<MessageBubble rm={mine as never} mine onDeleted={onDeleted} onRetry={() => {}} onDiscard={() => {}} />);
}

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

// Deleting removes the message for everyone in the chat and cannot be undone, and the
// control sits a few pixels from the bubble on a touch screen.
describe("deleting a message", () => {
  it("asks first, and deletes nothing when cancelled", async () => {
    const del = vi.spyOn(api, "deleteMessage").mockResolvedValue(undefined as never);
    show();
    fireEvent.click(screen.getByRole("button", { name: "Delete this message" }));
    const dialog = within(screen.getByRole("dialog", { name: "Delete this message?" }));
    // A chat can hold more than two people, so the warning names everyone in it.
    expect(dialog.getByText(/for everyone in this chat/)).toBeTruthy();
    expect(dialog.queryByText(/both of you/)).toBeNull();
    expect(del).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(del).not.toHaveBeenCalled();
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it("deletes once confirmed", async () => {
    const del = vi.spyOn(api, "deleteMessage").mockResolvedValue(undefined as never);
    show();
    fireEvent.click(screen.getByRole("button", { name: "Delete this message" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith("m1"));
    expect(del).toHaveBeenCalledExactlyOnceWith("m1");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says so when the delete fails, and lets the person retry", async () => {
    vi.spyOn(api, "deleteMessage").mockRejectedValueOnce(new Error("offline"));
    show();
    fireEvent.click(screen.getByRole("button", { name: "Delete this message" }));
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.click(dialog.getByRole("button", { name: "Delete" }));
    expect((await dialog.findByRole("alert")).textContent).toMatch(/not deleted/i);
    expect(onDeleted).not.toHaveBeenCalled();
    expect(dialog.getByRole("button", { name: "Delete" })).toHaveProperty("disabled", false);
  });
});
