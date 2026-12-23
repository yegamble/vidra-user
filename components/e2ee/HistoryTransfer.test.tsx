// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { HistoryTransfer } from "./HistoryTransfer";

const createTransfer = vi.fn();
const importTransfer = vi.fn();
const controls = <HistoryTransfer createTransfer={createTransfer} importTransfer={importTransfer} />;
afterEach(() => { cleanup(); vi.useRealTimers(); vi.resetAllMocks(); });

const create = () => screen.getByRole("button", { name: "Create transfer code" });
const submit = () => screen.getByRole("button", { name: "Import history" });

it("explains incomplete history and removes the transfer code after ten minutes", async () => {
  vi.useFakeTimers();
  createTransfer.mockResolvedValue({ code: "sample-code", count: 3, skipped: 1 });
  render(controls);
  await act(async () => { fireEvent.click(create()); });
  expect(screen.getByLabelText("Transfer code").textContent).toBe("sample-code");
  expect(screen.getByText(/could not be included/i)).toBeTruthy();
  await act(async () => { vi.advanceTimersByTime(600_000); });
  expect(screen.queryByText("sample-code")).toBeNull();
  expect(screen.getByText(/code has expired/i)).toBeTruthy();
});

it("masks the code, guards empty submissions and clears the field after import", async () => {
  importTransfer.mockResolvedValue(2);
  render(controls);
  const input = screen.getByLabelText("Code from your other device") as HTMLInputElement;
  expect(input.type).toBe("password");
  expect(input.autocomplete).toBe("off");
  expect(submit()).toHaveProperty("disabled", true);
  fireEvent.change(input, { target: { value: "  from-device  " } });
  fireEvent.click(submit());
  expect(await screen.findByText(/History imported/)).toBeTruthy();
  expect(importTransfer).toHaveBeenCalledWith("from-device", expect.any(AbortSignal));
  expect(screen.getByRole("link", { name: "Messages" }).getAttribute("href")).toBe("/messages");
  expect(input.value).toBe("");
});

it("explains a full device list when import cannot start", async () => {
  importTransfer.mockRejectedValue(new Error("device-limit"));
  render(controls);
  fireEvent.change(screen.getByLabelText("Code from your other device"), { target: { value: "code" } });
  fireEvent.click(submit());
  expect((await screen.findByRole("alert")).textContent).toMatch(/reached the device limit/);
});

it("blocks duplicate requests and aborts outstanding work when the account changes", () => {
  createTransfer.mockReturnValue(new Promise(() => {}));
  const view = render(controls);
  fireEvent.click(create());
  fireEvent.click(create());
  expect(createTransfer).toHaveBeenCalledTimes(1);
  view.unmount();
  expect(createTransfer.mock.calls[0][0].aborted).toBe(true);
});

it.each([new Error("empty"), new RangeError("oversize"), new Error("private failure")])(
  "offers a retry without displaying raw errors", async (error) => {
    createTransfer.mockRejectedValue(error);
    render(controls);
    fireEvent.click(create());
    expect((await screen.findByRole("alert")).textContent).not.toContain(error.message);
    expect(create()).toHaveProperty("disabled", false);
  },
);
