// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ listAppeals: vi.fn(), decideAppeal: vi.fn() }));

vi.mock("next/navigation", async () => (await import("@/lib/test-navigation")).navigationMock);
vi.mock("@/components/RoleGate", () => ({ RoleGate: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock("@/lib/api", () => ({
  api: mocks,
  ApiError: class ApiError extends Error {
    status: number;
    constructor({ status, message }: { status: number; message: string }) {
      super(message);
      this.status = status;
    }
  },
  errorMessage: (_e: unknown, fallback: string) => fallback,
}));

import { AppealsQueueView } from "@/components/AppealsQueueView";
import { ApiError } from "@/lib/api";
import { navigation } from "@/lib/test-navigation";

const AT = "2026-12-01T00:00:00Z";
const row = {
  id: "a1", message: "it was on topic", status: "open", reply: "", created_at: AT, decided_at: null, decided_by: null,
  user_id: "u1", username: "uma", display_name: "Uma", kind: "ban", reason: "spam", ends_at: null,
  sanctioned_at: AT, sanctioned_by: "mo",
};

beforeEach(() => {
  navigation.reset("/moderation/appeals");
  mocks.listAppeals.mockReset().mockResolvedValue({ appeals: [row], total: 1, limit: 20, offset: 0 });
  mocks.decideAppeal.mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);

describe("AppealsQueueView", () => {
  it("accepts with a reply, says so, and reloads what is left", async () => {
    render(<AppealsQueueView />);
    // The name must carry what accepting does, not only whose appeal it is.
    const accept = await screen.findByRole("button", { name: /^Accept and unban: uma, Ban/ });
    fireEvent.change(screen.getByLabelText("Reply (optional)"), { target: { value: " fair point " } });
    mocks.listAppeals.mockResolvedValue({ appeals: [], total: 0, limit: 20, offset: 0 });
    fireEvent.click(accept);
    const outcome = await screen.findByText("Accepted the appeal from uma.");
    expect(document.activeElement).toBe(outcome);
    expect(mocks.decideAppeal).toHaveBeenCalledWith("a1", { decision: "accept", reply: "fair point" });
    expect(await screen.findByText("No appeals waiting")).toBeTruthy();
  });

  it("clears an appeal someone else already answered", async () => {
    mocks.decideAppeal.mockRejectedValue(new ApiError({ status: 409, code: "conflict", message: "settled" }));
    render(<AppealsQueueView />);
    const decline = await screen.findByRole("button", { name: /^Decline: uma/ });
    mocks.listAppeals.mockResolvedValue({ appeals: [], total: 0, limit: 20, offset: 0 });
    fireEvent.click(decline);
    expect(await screen.findByText(/already answered/)).toBeTruthy();
    expect(await screen.findByText("No appeals waiting")).toBeTruthy();
  });

  it("leaves the appeal open when the decision fails", async () => {
    mocks.decideAppeal.mockRejectedValue(new Error("offline"));
    render(<AppealsQueueView />);
    fireEvent.click(await screen.findByRole("button", { name: /^Decline: uma/ }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/could not save/i);
    expect(mocks.decideAppeal).toHaveBeenCalledWith("a1", { decision: "decline" });
    expect(screen.getByRole("button", { name: /^Accept and unban: uma/ })).toBeTruthy();
  });

  it("keeps a reply being written for another appeal", async () => {
    const other = { ...row, id: "a2", username: "vic" };
    mocks.listAppeals.mockResolvedValue({ appeals: [row, other], total: 2, limit: 20, offset: 0 });
    render(<AppealsQueueView />);
    const boxes = await screen.findAllByLabelText("Reply (optional)");
    fireEvent.change(boxes[1], { target: { value: "half written" } });
    mocks.listAppeals.mockResolvedValue({ appeals: [other], total: 1, limit: 20, offset: 0 });
    fireEvent.click(screen.getByRole("button", { name: /^Decline: uma/ }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Decline: uma/ })).toBeNull());
    expect(((await screen.findByLabelText("Reply (optional)")) as HTMLTextAreaElement).value).toBe("half written");
  });

  it("goes back a page after answering the last appeal on it", async () => {
    navigation.reset("/moderation/appeals?offset=20");
    mocks.listAppeals.mockResolvedValue({ appeals: [row], total: 21, limit: 20, offset: 20 });
    render(<AppealsQueueView />);
    const decline = await screen.findByRole("button", { name: /^Decline: uma/ });
    mocks.listAppeals.mockImplementation((q: { offset?: number }) =>
      Promise.resolve({ appeals: q.offset ? [] : [row], total: 20, limit: 20, offset: q.offset ?? 0 }),
    );
    fireEvent.click(decline);
    await waitFor(() => expect(mocks.listAppeals.mock.lastCall?.[0].offset).toBeLessThan(20));
    expect(await screen.findByText("it was on topic")).toBeTruthy();
  });

  it("asks for what is waiting first, and for everything on request", async () => {
    render(<AppealsQueueView />);
    await screen.findByText("it was on topic");
    expect(mocks.listAppeals.mock.calls[0][0].status).toBe("waiting");
    fireEvent.click(screen.getByText("All"));
    await waitFor(() => expect(mocks.listAppeals.mock.lastCall?.[0].status).toBe("all"));
  });
});
