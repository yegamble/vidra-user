// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ lookupAppeal: vi.fn(), appealWithToken: vi.fn() }));
vi.mock("@/lib/api", async (original) => ({ ...(await original<object>()), authApi: mocks }));

import { AppealForm } from "@/components/auth/AppealForm";
import { ApiError } from "@/lib/api";

const AT = "2026-12-01T00:00:00Z";
const ban = {
  id: "s1", kind: "ban", reason: "spam", hide_content: false, in_force: true,
  ends_at: null, created_at: AT, lifted_at: null, acknowledged_at: null, appeal: null,
};
const appeal = { id: "a1", message: "not me", status: "open", reply: "", created_at: AT, decided_at: null };

beforeEach(() => {
  mocks.lookupAppeal.mockReset().mockResolvedValue(ban);
  mocks.appealWithToken.mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);

it("sends the appeal with the token and shows it waiting", async () => {
  render(<AppealForm token="tok" />);
  fireEvent.click(await screen.findByRole("button", { name: "Appeal" }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: " not me " } });
  mocks.lookupAppeal.mockResolvedValue({ ...ban, appeal });
  fireEvent.click(screen.getByRole("button", { name: "Send appeal" }));
  expect(await screen.findByText("Waiting for an answer")).toBeTruthy();
  expect(mocks.appealWithToken).toHaveBeenCalledWith("tok", "not me");
  expect(mocks.lookupAppeal.mock.calls[0][0]).toBe("tok");
});

it("shows the answer and the way back in once it is accepted", async () => {
  mocks.lookupAppeal.mockResolvedValue({ ...ban, in_force: false, lifted_at: AT, appeal: { ...appeal, status: "accepted", reply: "sorry" } });
  render(<AppealForm token="tok" />);
  expect(await screen.findByText("sorry")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Sign in" }).getAttribute("href")).toBe("/login");
  expect(screen.queryByRole("button", { name: "Appeal" })).toBeNull();
});

async function write(text: string) {
  fireEvent.click(await screen.findByRole("button", { name: "Appeal" }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Send appeal" }));
}

it("says it was sent, and does not offer it again, when the refresh fails", async () => {
  render(<AppealForm token="tok" />);
  await screen.findByRole("button", { name: "Appeal" });
  mocks.lookupAppeal.mockRejectedValue(new ApiError({ status: 429, code: "rate_limited", message: "x" }));
  await write("not me");
  const sent = await screen.findByText("Your appeal was sent.");
  await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
  expect(sent.className).not.toContain("sr-only");
  expect(screen.queryByRole("button", { name: "Appeal" })).toBeNull();
});

it("keeps the text when the link runs out while writing", async () => {
  mocks.appealWithToken.mockRejectedValue(new ApiError({ status: 400, code: "bad_request", message: "raw" }));
  render(<AppealForm token="tok" />);
  await write("a long story");
  expect((await screen.findByRole("alert")).textContent).toMatch(/Copy your text/);
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("a long story");
  expect(screen.getByRole("link", { name: "Sign in" })).toBeTruthy();
});

it("does not promise an answer that already came", async () => {
  mocks.lookupAppeal.mockResolvedValue({ ...ban, appeal: { ...appeal, status: "declined", reply: "it stands" } });
  render(<AppealForm token="tok" />);
  expect(await screen.findByText("it stands")).toBeTruthy();
  expect(screen.queryByText(/to see the answer here/)).toBeNull();
});

it("tells a bad link from a failed load", async () => {
  mocks.lookupAppeal.mockRejectedValue(new ApiError({ status: 400, code: "bad_request", message: "x" }));
  render(<AppealForm token="old" />);
  expect((await screen.findByRole("alert")).textContent).toMatch(/invalid or has expired/);
  cleanup();
  mocks.lookupAppeal.mockRejectedValueOnce(new ApiError({ status: 500, code: "internal", message: "x" })).mockResolvedValue(ban);
  render(<AppealForm token="tok" />);
  fireEvent.click(await screen.findByRole("button", { name: /retry|try again/i }));
  expect(await screen.findByRole("heading", { name: "Ban" })).toBeTruthy();
});

it("asks for nothing without a token", () => {
  render(<AppealForm token="" />);
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(mocks.lookupAppeal).not.toHaveBeenCalled();
});
