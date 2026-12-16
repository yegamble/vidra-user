// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { createBackup, recoveryAvailable, restoreBackup } from "@/lib/e2ee/recovery";
import { HistoryRecovery } from "./HistoryRecovery";

vi.mock("@/lib/e2ee/recovery", () => ({
  recoveryAvailable: vi.fn(), createBackup: vi.fn(), restoreBackup: vi.fn(),
}));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

const passcode = "  five maple leaves ";
const enter = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });

it("confirms a valid passcode before setup and allows an empty initial backup", async () => {
  vi.mocked(recoveryAvailable).mockResolvedValue(false);
  vi.mocked(createBackup).mockResolvedValue(0);
  render(<HistoryRecovery />);
  const field = await screen.findByLabelText("Messaging passcode");
  const confirm = screen.getByLabelText("Confirm messaging passcode");
  const submit = screen.getByRole("button", { name: "Create encrypted backup" });
  for (const value of ["too short", " ".repeat(12), "x".repeat(129)]) {
    enter(field, value);
    enter(confirm, value);
    expect(submit).toHaveProperty("disabled", true);
  }
  enter(field, passcode);
  expect(submit).toHaveProperty("disabled", true);
  enter(confirm, passcode);
  fireEvent.click(submit);
  expect(await screen.findByText(/Backup created\./)).toBeTruthy();
  expect(createBackup).toHaveBeenCalledWith(passcode, expect.any(AbortSignal));
  expect(restoreBackup).not.toHaveBeenCalled();
});

it("never offers to overwrite a backup after a failed check or a wrong passcode", async () => {
  vi.mocked(recoveryAvailable).mockRejectedValueOnce(new Error("offline")).mockResolvedValue(true);
  vi.mocked(restoreBackup).mockRejectedValueOnce(new Error("private"))
    .mockRejectedValueOnce(new Error("Partial history")).mockResolvedValue(3);
  render(<HistoryRecovery />);
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  const field = await screen.findByLabelText("Messaging passcode");
  expect(field).toHaveProperty("type", "password");
  const submit = screen.getByRole("button", { name: "Restore messages" });
  enter(field, passcode);
  fireEvent.click(submit);
  expect((await screen.findByRole("alert")).textContent).not.toContain("private");
  expect(field).toHaveProperty("value", "");
  expect(screen.queryByLabelText("Confirm messaging passcode")).toBeNull();
  enter(field, passcode);
  fireEvent.click(submit);
  expect(await screen.findByText(/Some saved messages could not be opened/)).toBeTruthy();
  enter(field, passcode);
  fireEvent.click(submit);
  expect(await screen.findByText(/Messages restored\./)).toBeTruthy();
  expect(restoreBackup).toHaveBeenCalledWith(passcode, expect.any(AbortSignal));
  expect(createBackup).not.toHaveBeenCalled();
});

it("aborts restoration on unmount and ignores repeated clicks", async () => {
  vi.mocked(recoveryAvailable).mockResolvedValue(true);
  vi.mocked(restoreBackup).mockReturnValue(new Promise(() => {}));
  const view = render(<HistoryRecovery inline />);
  enter(await screen.findByLabelText("Messaging passcode"), passcode);
  const submit = screen.getByRole("button", { name: "Restore messages" });
  fireEvent.click(submit);
  fireEvent.click(submit);
  expect(restoreBackup).toHaveBeenCalledTimes(1);
  view.unmount();
  expect(vi.mocked(restoreBackup).mock.calls[0][1].aborted).toBe(true);
});
