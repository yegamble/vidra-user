// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listMySanctions: vi.fn(),
  acknowledgeMyWarning: vi.fn(),
  appealMySanction: vi.fn(),
}));

vi.mock("@/lib/use-settled-session", () => ({
  useSettledSession: () => ({ settled: true, authed: true, viewerId: "u1", viewerKey: "authed:u1" }),
}));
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

import { AccountStandingView } from "@/components/settings/AccountStandingView";
import { ApiError } from "@/lib/api";

const AT = "2026-12-01T00:00:00Z";
const warning = {
  id: "s1", kind: "warning", reason: "off topic", hide_content: false, in_force: true,
  ends_at: null, created_at: AT, lifted_at: null, acknowledged_at: null, appeal: null,
};
const appeal = { id: "a1", message: "it was on topic", status: "open", reply: "", created_at: AT, decided_at: null };

beforeEach(() => {
  mocks.listMySanctions.mockReset().mockResolvedValue({ sanctions: [warning] });
  mocks.acknowledgeMyWarning.mockReset().mockResolvedValue(undefined);
  mocks.appealMySanction.mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);

describe("AccountStandingView", () => {
  it("acknowledges a warning once", async () => {
    render(<AccountStandingView />);
    const button = await screen.findByRole("button", { name: "I have read this" });
    mocks.listMySanctions.mockResolvedValue({ sanctions: [{ ...warning, acknowledged_at: AT }] });
    fireEvent.click(button);
    await waitFor(() => expect(screen.queryByRole("button", { name: "I have read this" })).toBeNull());
    expect(mocks.acknowledgeMyWarning).toHaveBeenCalledWith("s1");
    // Reading a warning does not use up the appeal.
    expect(screen.getByRole("button", { name: "Appeal" })).toBeTruthy();
  });

  it("sends an appeal and then shows it instead of the button", async () => {
    render(<AccountStandingView />);
    fireEvent.click(await screen.findByRole("button", { name: "Appeal" }));
    const send = screen.getByRole("button", { name: "Send appeal" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "  it was on topic " } });
    mocks.listMySanctions.mockResolvedValue({ sanctions: [{ ...warning, appeal }] });
    fireEvent.click(send);
    expect(await screen.findByText("Waiting for an answer")).toBeTruthy();
    expect(mocks.appealMySanction).toHaveBeenCalledWith("s1", "it was on topic");
    expect(screen.queryByRole("button", { name: "Appeal" })).toBeNull();
  });

  it("keeps what was written when sending fails", async () => {
    mocks.appealMySanction.mockRejectedValue(new Error("offline"));
    render(<AccountStandingView />);
    fireEvent.click(await screen.findByRole("button", { name: "Appeal" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "please read" } });
    fireEvent.click(screen.getByRole("button", { name: "Send appeal" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/could not save/i);
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("please read");
  });

  it("shows the truth when it was already appealed elsewhere", async () => {
    mocks.appealMySanction.mockRejectedValue(new ApiError({ status: 409, code: "conflict", message: "settled" }));
    render(<AccountStandingView />);
    fireEvent.click(await screen.findByRole("button", { name: "Appeal" }));
    expect(document.activeElement).toBe(screen.getByRole("textbox"));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "again" } });
    mocks.listMySanctions.mockResolvedValue({ sanctions: [{ ...warning, appeal }] });
    fireEvent.click(screen.getByRole("button", { name: "Send appeal" }));
    expect(await screen.findByText("Waiting for an answer")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Warning" }));
  });

  it("offers nothing to appeal once the action is over, and shows the answer", async () => {
    const answered = { ...appeal, status: "accepted", reply: "fair point", decided_at: AT };
    mocks.listMySanctions.mockResolvedValue({ sanctions: [{ ...warning, in_force: false, lifted_at: AT, appeal: answered }] });
    render(<AccountStandingView />);
    expect(await screen.findByText("fair point")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
