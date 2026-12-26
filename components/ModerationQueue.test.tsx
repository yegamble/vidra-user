// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Report } from "@/lib/api";

const mocks = vi.hoisted(() => ({
  getReports: vi.fn(),
  getReport: vi.fn(),
  resolveReport: vi.fn(),
  blockVideo: vi.fn(),
  getReportMessages: vi.fn(),
  postReportMessage: vi.fn(),
  replace: vi.fn(),
  deleteReport: vi.fn(),
  user: null as { id: string; username: string; role: string } | null,
}));

vi.mock("@/lib/api", () => ({
  api: {
    getReports: mocks.getReports,
    getReport: mocks.getReport,
    resolveReport: mocks.resolveReport,
    deleteReport: mocks.deleteReport,
    blockVideo: mocks.blockVideo,
    getReportMessages: mocks.getReportMessages,
    postReportMessage: mocks.postReportMessage,
  },
  errorMessage: (_error: unknown, fallback: string) => fallback,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mocks.replace, push: () => {} }),
  usePathname: () => "/moderation",
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/components/auth/AuthProvider", () => ({
  useSession: () => ({ user: mocks.user }),
}));

const REPORT: Report = {
  id: "r-1",
  reason: "This is the REPORTER's own words about the person they reported",
  status: "open",
  target_type: "video",
  video_id: "v-1",
  video_title: "Control Clip",
  reporter: { username: "bob", display_name: "" },
  created_at: "2026-09-06T12:00:00Z",
  moderator_note: "",
  reasons: [],
} as Report;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.user = { id: "mod-1", username: "mod", role: "moderator" };
  mocks.getReports.mockResolvedValue({ reports: [REPORT], total: 1, limit: 20, offset: 0 });
  mocks.blockVideo.mockResolvedValue(undefined);
  mocks.getReportMessages.mockResolvedValue({ messages: [], can_reply: true, total: 0, limit: 100, offset: 0 });
  // The queue's two-pane layout auto-selects the first report only on a wide
  // viewport; jsdom has no matchMedia at all.
  window.matchMedia = ((query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
    onchange: null,
  })) as unknown as typeof window.matchMedia;
});

afterEach(cleanup);

// This is a leak the A16 ruling created and has to close in the same change.
// The block reason used to be the REPORT's reason — the reporter's free text —
// which was harmless while block reasons were staff-only. The ruling makes them
// creator-facing, so shipping it unchanged would deliver a reporter's prose
// about someone to that someone, on their own video and in their inbox.
describe("ModerationQueue — blocking a reported video", () => {
  it("never sends the reporter's words as the block reason", async () => {
    const { ModerationQueue } = await import("./ModerationQueue");
    render(<ModerationQueue />);
    await screen.findByRole("button", { name: /block video/i });

    fireEvent.click(screen.getByRole("button", { name: /block video/i }));
    fireEvent.click(await screen.findByRole("button", { name: /confirm block/i }));

    await waitFor(() => expect(mocks.blockVideo).toHaveBeenCalled());
    const [, body] = mocks.blockVideo.mock.calls[0];
    expect(body.reason).not.toContain("REPORTER");
    expect(body.reason).toBe("");
  });

  it("sends the moderator's own reason, and says the creator will read it", async () => {
    const { ModerationQueue } = await import("./ModerationQueue");
    render(<ModerationQueue />);
    fireEvent.click(await screen.findByRole("button", { name: /block video/i }));

    // The copy is the point: a moderator who does not know the creator reads
    // this writes it for the ledger, not for a person.
    expect(screen.getByText(/creator sees this/i)).toBeTruthy();

    fireEvent.change(screen.getByLabelText(/block reason/i), {
      target: { value: "Third-party music you do not hold the rights to" },
    });
    fireEvent.click(screen.getByRole("button", { name: /confirm block/i }));

    await waitFor(() =>
      expect(mocks.blockVideo).toHaveBeenCalledWith("v-1", {
        reason: "Third-party music you do not hold the rights to",
      }),
    );
  });

  it("cancels without blocking anything", async () => {
    const { ModerationQueue } = await import("./ModerationQueue");
    render(<ModerationQueue />);
    fireEvent.click(await screen.findByRole("button", { name: /block video/i }));
    fireEvent.click(screen.getByRole("button", { name: /cancel/i }));

    expect(screen.queryByLabelText(/block reason/i)).toBeNull();
    expect(mocks.blockVideo).not.toHaveBeenCalled();
  });
});

describe("ModerationQueue — the report's message thread", () => {
  it("shows staff the thread with who wrote each message, and lets them reply to the reporter", async () => {
    mocks.getReportMessages.mockResolvedValue({
      messages: [
        {
          id: "m-1",
          body: "It is a re-upload of my video",
          by_moderator: false,
          is_mine: false,
          author_username: "bob",
          created_at: "2026-10-01T12:00:00Z",
        },
      ],
      can_reply: true,
      total: 1,
      limit: 100,
      offset: 0,
    });
    mocks.postReportMessage.mockResolvedValue({
      id: "m-2",
      body: "Thanks, looking now",
      by_moderator: true,
      is_mine: true,
      author_username: "mod",
      created_at: "2026-10-01T12:05:00Z",
    });
    const { ModerationQueue } = await import("./ModerationQueue");
    render(<ModerationQueue />);

    const thread = await screen.findByRole("region", { name: "Messages about this report" });
    expect(thread.textContent).toContain("bob · Reporter");
    expect(thread.textContent).toContain("It is a re-upload of my video");
    expect(mocks.getReportMessages).toHaveBeenCalledWith("r-1", { limit: 100, offset: 0 }, expect.anything());

    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Thanks, looking now" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(mocks.postReportMessage).toHaveBeenCalledWith("r-1", "Thanks, looking now"));
    expect(await screen.findByText("Thanks, looking now")).toBeTruthy();
  });
});

describe("ModerationQueue — report categories and timestamp", () => {
  it("shows category chips and a ?t= link to the reported moment", async () => {
    mocks.getReports.mockResolvedValue({
      reports: [
        { ...REPORT, reasons: ["spamOrMisleading", "captions"], start_seconds: 75, end_seconds: 90 },
      ],
      total: 1,
      limit: 20,
      offset: 0,
    });
    const { ModerationQueue } = await import("./ModerationQueue");
    render(<ModerationQueue />);
    await screen.findByRole("region", { name: "Report detail" });

    expect(screen.getAllByText("Spam or misleading").length).toBeGreaterThan(0);
    const at = screen.getByRole("link", { name: "1:15–1:30" });
    expect(at.getAttribute("href")).toBe("/videos/v-1?t=75");
  });

  it("filters by category on the server", async () => {
    const { ModerationQueue } = await import("./ModerationQueue");
    render(<ModerationQueue />);
    await screen.findByRole("region", { name: "Report detail" });

    fireEvent.change(screen.getByLabelText("Filter reports by category"), { target: { value: "privacy" } });
    // The filter lives in the URL (usePagedList); the server does the narrowing.
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith(expect.stringContaining("reason=privacy"), expect.anything()));
  });
});

describe("ModerationQueue — row accessible name", () => {
  it("keeps the exact row button name, with or without categories", async () => {
    // A fixture from before core 0170 has no `reasons` at all: must not crash.
    const legacy = { ...REPORT } as Record<string, unknown>;
    delete legacy.reasons;
    mocks.getReports.mockResolvedValue({ reports: [legacy], total: 1, limit: 20, offset: 0 });
    const { ModerationQueue } = await import("./ModerationQueue");
    const { unmount } = render(<ModerationQueue />);
    expect(await screen.findByRole("button", { name: "Video report by bob, open" })).toBeTruthy();
    unmount();

    mocks.getReports.mockResolvedValue({
      reports: [{ ...REPORT, reasons: ["privacy"] }],
      total: 1,
      limit: 20,
      offset: 0,
    });
    render(<ModerationQueue />);
    expect(await screen.findByRole("button", { name: "Video report by bob, open" })).toBeTruthy();
  });
});

// Where a report notification lands: one report, by id, whatever its status and
// wherever it sits in the queue.
describe("ModerationReport", () => {
  it("opens the report it was asked for without listing the queue", async () => {
    mocks.getReport.mockResolvedValue(REPORT);
    const { ModerationReport } = await import("./ModerationQueue");
    render(<ModerationReport reportId="r-1" />);

    expect((await screen.findByRole("link", { name: "Control Clip" })).getAttribute("href")).toBe("/videos/v-1");
    expect(mocks.getReport).toHaveBeenCalledWith("r-1", expect.any(AbortSignal));
    expect(mocks.getReports).not.toHaveBeenCalled();
  });

  it("stays on the report after it is resolved, showing the saved outcome and note", async () => {
    mocks.getReport.mockResolvedValueOnce(REPORT);
    mocks.getReport.mockResolvedValue({ ...REPORT, status: "accepted", moderator_note: "Took it down" });
    mocks.resolveReport.mockResolvedValue(undefined);
    const { ModerationReport } = await import("./ModerationQueue");
    render(<ModerationReport reportId="r-1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Accept" }));

    expect(await screen.findByText("Took it down")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
  });

  it("returns to the queue once an admin deletes the report", async () => {
    mocks.user = { id: "a-1", username: "ada", role: "admin" };
    mocks.getReport.mockResolvedValue({ ...REPORT, status: "accepted" });
    mocks.deleteReport.mockResolvedValue(undefined);
    const { ModerationReport } = await import("./ModerationQueue");
    render(<ModerationReport reportId="r-1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Delete this video report" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/moderation"));
  });

  it("sends a signed-out visitor from the alert email back to this report", async () => {
    mocks.user = null;
    const { ModerationReport } = await import("./ModerationQueue");
    render(<ModerationReport reportId="r-1" />);
    expect(screen.getByRole("link", { name: "Sign in" }).getAttribute("href")).toContain("reports%2Fr-1");
    expect(mocks.getReport).not.toHaveBeenCalled();
  });

  it("offers a retry when the report cannot be loaded", async () => {
    mocks.getReport.mockRejectedValueOnce(new Error("404"));
    mocks.getReport.mockResolvedValue(REPORT);
    const { ModerationReport } = await import("./ModerationQueue");
    render(<ModerationReport reportId="r-1" />);
    fireEvent.click(await screen.findByRole("button", { name: /try again|retry/i }));
    expect(await screen.findByRole("link", { name: "Control Clip" })).toBeTruthy();
  });
});
