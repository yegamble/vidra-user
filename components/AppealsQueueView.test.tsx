// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ listAppeals: vi.fn(), decideAppeal: vi.fn() }));

vi.mock("next/navigation", async () => (await import("@/lib/test-navigation")).navigationMock);
vi.mock("@/components/RoleGate", () => ({ RoleGate: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock("@/lib/api", () => ({ api: mocks, errorMessage: (_e: unknown, fallback: string) => fallback }));

import { AppealsQueueView } from "@/components/AppealsQueueView";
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
  it("accepts with a reply and keeps the row with its outcome", async () => {
    render(<AppealsQueueView />);
    const accept = await screen.findByRole("button", { name: "Accept the appeal from uma" });
    expect(accept.textContent).toBe("Accept and unban");
    fireEvent.change(screen.getByLabelText("Reply (optional)"), { target: { value: " fair point " } });
    fireEvent.click(accept);
    expect(await screen.findByText("Accepted")).toBeTruthy();
    expect(mocks.decideAppeal).toHaveBeenCalledWith("a1", { decision: "accept", reply: "fair point" });
    expect(screen.queryByRole("button", { name: /appeal from uma/ })).toBeNull();
  });

  it("leaves the appeal open when the decision fails", async () => {
    mocks.decideAppeal.mockRejectedValue(new Error("409"));
    render(<AppealsQueueView />);
    fireEvent.click(await screen.findByRole("button", { name: "Decline the appeal from uma" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/could not save/i);
    expect(mocks.decideAppeal).toHaveBeenCalledWith("a1", { decision: "decline" });
    expect(screen.getByRole("button", { name: "Accept the appeal from uma" })).toBeTruthy();
  });

  it("asks for what is waiting first, and for everything on request", async () => {
    render(<AppealsQueueView />);
    await screen.findByText("it was on topic");
    expect(mocks.listAppeals.mock.calls[0][0].status).toBe("waiting");
    fireEvent.click(screen.getByText("All"));
    await waitFor(() => expect(mocks.listAppeals.mock.lastCall?.[0].status).toBe("all"));
  });
});
