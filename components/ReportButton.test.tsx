// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ reportVideo: vi.fn(), reportComment: vi.fn(), reportMessage: vi.fn(), reportAccount: vi.fn() }));

vi.mock("@/lib/api", () => ({
  api: mocks,
  errorMessage: (_e: unknown, fallback: string) => fallback,
}));

import { ReportDialog } from "./ReportButton";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.reportVideo.mockResolvedValue(undefined);
  mocks.reportComment.mockResolvedValue(undefined);
  mocks.reportMessage.mockResolvedValue(undefined);
  mocks.reportAccount.mockResolvedValue(undefined);
});
afterEach(cleanup);

function fillReason() {
  fireEvent.change(screen.getByLabelText("Reason for report"), { target: { value: "bad" } });
}

describe("ReportDialog — categories and time range", () => {
  it("sends the old two-argument call when nothing structured is chosen", async () => {
    render(<ReportDialog kind="video" targetId="v-1" onClose={() => {}} />);
    fillReason();
    fireEvent.click(screen.getByRole("button", { name: "Submit report" }));
    await waitFor(() => expect(mocks.reportVideo).toHaveBeenCalledWith("v-1", "bad"));
  });

  it("sends chosen categories and a parsed range", async () => {
    render(<ReportDialog kind="video" targetId="v-1" onClose={() => {}} />);
    fireEvent.click(screen.getByLabelText("Captions"));
    fireEvent.click(screen.getByLabelText("Privacy"));
    fireEvent.change(screen.getByLabelText("From (m:ss)"), { target: { value: "1:15" } });
    fireEvent.change(screen.getByLabelText("To (m:ss, optional)"), { target: { value: "90" } });
    fillReason();
    fireEvent.click(screen.getByRole("button", { name: "Submit report" }));
    await waitFor(() =>
      expect(mocks.reportVideo).toHaveBeenCalledWith("v-1", "bad", {
        reasons: ["captions", "privacy"],
        start_seconds: 75,
        end_seconds: 90,
      }),
    );
  });

  it("blocks an end before the start without calling the API", async () => {
    render(<ReportDialog kind="video" targetId="v-1" onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText("From (m:ss)"), { target: { value: "2:00" } });
    fireEvent.change(screen.getByLabelText("To (m:ss, optional)"), { target: { value: "1:00" } });
    fillReason();
    fireEvent.click(screen.getByRole("button", { name: "Submit report" }));
    expect(await screen.findByText("The end must come after the start.")).toBeTruthy();
    expect(mocks.reportVideo).not.toHaveBeenCalled();
  });

  it("puts each range error on the field that is wrong", async () => {
    render(<ReportDialog kind="video" targetId="v-1" onClose={() => {}} />);
    fillReason();
    fireEvent.change(screen.getByLabelText("To (m:ss, optional)"), { target: { value: "30" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit report" }));
    expect(screen.getByLabelText("From (m:ss)").getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByLabelText("To (m:ss, optional)").getAttribute("aria-invalid")).not.toBe("true");

    fireEvent.change(screen.getByLabelText("From (m:ss)"), { target: { value: "abc" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit report" }));
    expect(screen.getByLabelText("From (m:ss)").getAttribute("aria-invalid")).toBe("true");
    expect(mocks.reportVideo).not.toHaveBeenCalled();
  });

  it.each([
    ["comment", mocks.reportComment],
    ["message", mocks.reportMessage],
    ["account", mocks.reportAccount],
  ] as const)("lets a %s be reported as spam, without what only a video has", async (kind, call) => {
    render(<ReportDialog kind={kind} targetId="c-1" onClose={() => {}} />);
    expect(screen.queryByLabelText("Captions")).toBeNull();
    expect(screen.queryByLabelText("Thumbnails")).toBeNull();
    expect(screen.queryByLabelText("From (m:ss)")).toBeNull();
    fireEvent.click(screen.getByLabelText("Spam or misleading"));
    fillReason();
    fireEvent.click(screen.getByRole("button", { name: "Submit report" }));
    await waitFor(() => expect(call).toHaveBeenCalledWith("c-1", "bad", ["spamOrMisleading"]));
  });

  it("sends no category for a comment when none is chosen", async () => {
    render(<ReportDialog kind="comment" targetId="c-1" onClose={() => {}} />);
    fillReason();
    fireEvent.click(screen.getByRole("button", { name: "Submit report" }));
    await waitFor(() => expect(mocks.reportComment).toHaveBeenCalledWith("c-1", "bad"));
  });

  it("offers no categories for a video on another server", () => {
    render(<ReportDialog kind="remote_video" targetId="r-1" onClose={() => {}} />);
    expect(screen.queryByRole("checkbox")).toBeNull();
  });
});
