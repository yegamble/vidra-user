// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { createBackup, recoveryAvailable, restoreBackup } from "@/lib/e2ee/recovery";
import { HistoryRecovery } from "./HistoryRecovery";

vi.mock("@/lib/e2ee/recovery", () => ({
  recoveryAvailable: vi.fn(), createBackup: vi.fn(), restoreBackup: vi.fn(),
}));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

const passcode = "  five maple leaves ";
const enter = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });

it("remembers Not now only for this account's setup invitation and still offers recovery", async () => {
  vi.mocked(recoveryAvailable).mockResolvedValue(false);
  const prompt = render(<HistoryRecovery offerFor="a" />);
  fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
  expect(screen.queryByRole("button", { name: "Create a passcode" })).toBeNull();
  prompt.unmount();
  await act(async () => { render(<HistoryRecovery offerFor="a" />); });
  expect(screen.queryByRole("button", { name: "Create a passcode" })).toBeNull();
  render(<HistoryRecovery offerFor="b" />);
  expect(await screen.findByRole("button", { name: "Create a passcode" })).toBeTruthy();
  vi.mocked(recoveryAvailable).mockResolvedValue(true);
  render(<HistoryRecovery inline />);
  expect(await screen.findByRole("button", { name: "Restore messages" })).toBeTruthy();
  expect(createBackup).not.toHaveBeenCalled();
});

it("creates a backup without leaving the thread and retires the invitation", async () => {
  vi.mocked(recoveryAvailable).mockResolvedValue(false);
  vi.mocked(createBackup).mockResolvedValue(1);
  render(<HistoryRecovery offerFor="new" />);
  fireEvent.click(await screen.findByRole("button", { name: "Create a passcode" }));
  enter(screen.getByLabelText("Messaging passcode"), passcode);
  enter(screen.getByLabelText("Confirm messaging passcode"), passcode);
  fireEvent.click(screen.getByRole("button", { name: "Create encrypted backup" }));
  expect(await screen.findByText(/Backup created\./)).toBeTruthy();
  expect(createBackup).toHaveBeenCalledWith(passcode, expect.any(AbortSignal));
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("button", { name: "Create a passcode" })).toBeNull();
});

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

// Below desktop width the invitation used to be two unexplained buttons,
// "Create a passcode" and "Not now": its one sentence of explanation was
// visually hidden under 1024px.
it("explains the backup invitation at every width", async () => {
  vi.mocked(recoveryAvailable).mockResolvedValue(false);
  render(<HistoryRecovery offerFor="phone" />);
  await screen.findByRole("button", { name: "Create a passcode" });
  const why = screen.getByText("Keep your secure messages when you switch devices.");
  expect(why.className).not.toMatch(/sr-only/);
});
