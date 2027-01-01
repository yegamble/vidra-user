// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getVideoDownloads: vi.fn(),
  prepareVideoDownload: vi.fn(),
  anchorClick: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  api: {
    getVideoDownloads: mocks.getVideoDownloads,
    prepareVideoDownload: mocks.prepareVideoDownload,
  },
  errorMessage: (error: { status?: number }, fallback: string, overrides?: Record<string, string>) =>
    overrides?.[String(error.status)] ?? fallback,
}));

// The session in context. null is the shipped default for this file: the
// dialog is rendered bare here, with no AuthProvider above it, which is
// exactly what useOptionalSession answers null for.
let optionalSession: { status: string; user: { id: string } | null } | null = null;
vi.mock("@/components/auth/AuthProvider", () => ({
  useOptionalSession: () => optionalSession,
}));

import { DownloadDialog } from "@/components/DownloadButton";
import type { VideoDownloadFile } from "@/lib/api";

const files: VideoDownloadFile[] = [
  {
    kind: "original",
    url: "/api/v1/videos/video-1/download/original",
    filename: "source.mov",
    content_type: "video/quicktime",
    size_bytes: 900_000_000,
    original_name: "camera-source.mov",
    width: 3840,
    height: 2160,
  },
  {
    kind: "webm",
    url: "/api/v1/videos/video-1/download/webm",
    filename: "video.webm",
    content_type: "video/webm",
    size_bytes: 80_000_000,
    width: 1920,
    height: 1080,
  },
  {
    kind: "hls",
    url: "/api/v1/videos/video-1/download/hls/720",
    video_only_url: "/api/v1/videos/video-1/download/hls/720?audio=false",
    filename: "video-720p.mp4",
    content_type: "video/mp4",
    size_bytes: 28_000_000,
    width: 1280,
    height: 720,
  },
  {
    kind: "hls",
    url: "/api/v1/videos/video-1/download/hls/2160",
    video_only_url: "/api/v1/videos/video-1/download/hls/2160?audio=false",
    filename: "video-2160p.mp4",
    content_type: "video/mp4",
    size_bytes: 283_200_000,
    width: 3840,
    height: 2160,
  },
  {
    kind: "audio",
    url: "/api/v1/videos/video-1/download/audio",
    filename: "audio.m4a",
    content_type: "audio/mp4",
    size_bytes: 4_700_000,
  },
  {
    kind: "subtitle",
    url: "/api/v1/videos/video-1/download/subtitles/en",
    filename: "subtitles-en.vtt",
    content_type: "text/vtt",
    size_bytes: 1_200,
    language: "en",
    label: "English",
  },
];

function renderDialog(playbackToken: string | null = "playback-secret") {
  return render(
    <DownloadDialog videoId="video-1" playbackToken={playbackToken} onClose={vi.fn()} />,
  );
}

beforeEach(() => {
  mocks.getVideoDownloads.mockResolvedValue({ files });
  mocks.prepareVideoDownload.mockImplementation(async (_id: string, path: string) => `http://api.test${path}`);
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    mocks.anchorClick(this.href, this.download);
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("DownloadDialog", () => {
  it("groups formats and sorts transcoded video choices by kind and quality", async () => {
    renderDialog();

    await screen.findByRole("radio", { name: /2160p/ });
    expect(mocks.getVideoDownloads).toHaveBeenCalledWith(
      "video-1",
      "playback-secret",
      expect.any(AbortSignal),
    );
    const labels = screen.getAllByRole("radio").map((radio) => radio.parentElement?.textContent ?? "");
    expect(labels[0]).toContain("2160p");
    expect(labels[1]).toContain("720p");
    expect(labels[2]).toContain("1080p WebM");
    expect(labels[3]).toContain("Original file");
    expect((screen.getByRole("radio", { name: /2160p/ }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("option", { name: "Audio only" }) as HTMLOptionElement).disabled).toBe(false);
    expect((screen.getByRole("option", { name: "Subtitles" }) as HTMLOptionElement).disabled).toBe(false);
  });

  it("downloads HLS with audio by default and uses the video-only URL when unchecked", async () => {
    renderDialog();
    const includeAudio = await screen.findByRole("checkbox", {
      name: "Include audio in the same file",
    });
    expect((includeAudio as HTMLInputElement).checked).toBe(true);

    const download = screen.getByRole("button", { name: "Download" });
    fireEvent.click(download);
    await waitFor(() =>
      expect(mocks.prepareVideoDownload).toHaveBeenCalledWith(
        "video-1",
        "/api/v1/videos/video-1/download/hls/2160",
        "playback-secret",
      ),
    );
    // The browser downloads the server's URL itself; the page never holds the file.
    expect(await screen.findByText(/Download started/)).toBeTruthy();
    expect(mocks.anchorClick).toHaveBeenCalledTimes(1);
    expect(mocks.anchorClick).toHaveBeenCalledWith(
      "http://api.test/api/v1/videos/video-1/download/hls/2160",
      "video-2160p.mp4",
    );

    await waitFor(() => expect((download as HTMLButtonElement).disabled).toBe(false));
    mocks.prepareVideoDownload.mockClear();
    fireEvent.click(includeAudio);
    expect((includeAudio as HTMLInputElement).checked).toBe(false);
    fireEvent.click(download);
    await waitFor(() =>
      expect(mocks.prepareVideoDownload).toHaveBeenCalledWith(
        "video-1",
        "/api/v1/videos/video-1/download/hls/2160?audio=false",
        "playback-secret",
      ),
    );
  });

  it("labels a portrait rung by its short side, like the quality it was encoded as", async () => {
    mocks.getVideoDownloads.mockResolvedValueOnce({
      files: [
        {
          kind: "hls",
          url: "/api/v1/videos/video-1/download/hls/1280",
          filename: "video-1280p.mp4",
          content_type: "video/mp4",
          size_bytes: 95_000_000,
          width: 720,
          height: 1280,
        },
      ],
    });
    renderDialog();

    const radio = await screen.findByRole("radio", { name: /720p/ });
    expect(radio.parentElement?.textContent).toContain("720×1280");
    expect(screen.queryByRole("radio", { name: /1280p/ })).toBeNull();
  });

  it("selects and downloads the audio and subtitle groups with the playback token", async () => {
    renderDialog("gate-token");
    const format = await screen.findByRole("combobox", { name: "Download format" });
    const download = screen.getByRole("button", { name: "Download" });

    fireEvent.change(format, { target: { value: "audio" } });
    expect(screen.getByRole("radio", { name: /Audio only/ })).toBeTruthy();
    fireEvent.click(download);
    await waitFor(() =>
      expect(mocks.prepareVideoDownload).toHaveBeenCalledWith(
        "video-1",
        "/api/v1/videos/video-1/download/audio",
        "gate-token",
      ),
    );

    await waitFor(() => expect((download as HTMLButtonElement).disabled).toBe(false));
    mocks.prepareVideoDownload.mockClear();
    fireEvent.change(format, { target: { value: "subtitles" } });
    expect(screen.getByRole("radio", { name: /English/ })).toBeTruthy();
    fireEvent.click(download);
    await waitFor(() =>
      expect(mocks.prepareVideoDownload).toHaveBeenCalledWith(
        "video-1",
        "/api/v1/videos/video-1/download/subtitles/en",
        "gate-token",
      ),
    );
  });

  it("shows an error and disables downloading when format discovery fails", async () => {
    mocks.getVideoDownloads.mockRejectedValueOnce(new Error("metadata unavailable"));
    renderDialog();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not load the available downloads.");
    expect((screen.getByRole("button", { name: "Download" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it("says to try again when the server is busy, and starts nothing", async () => {
    mocks.prepareVideoDownload.mockRejectedValueOnce(Object.assign(new Error("busy"), { status: 503 }));
    renderDialog();
    await screen.findByRole("radio", { name: /2160p/ });

    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Try again shortly.");
    expect(mocks.anchorClick).not.toHaveBeenCalled();
  });

  it("keeps the dialog open and reports an attachment download failure", async () => {
    mocks.prepareVideoDownload.mockRejectedValueOnce(new Error("attachment unavailable"));
    renderDialog();
    await screen.findByRole("radio", { name: /2160p/ });

    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not download this file.");
    expect(mocks.anchorClick).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Download" })).toBeTruthy();
  });
});

// What GET /videos/{id}/download offers is PER VIEWER: videoForDownload resolves
// the file set for the caller, so an owner (and a video whose download policy
// is not "everyone") sees a different list from an anonymous visitor. The
// dialog opens over a server-rendered watch page, so it could mount before the
// refresh cookie had been redeemed and take the anonymous answer for good.
describe("DownloadDialog session settling", () => {
  beforeEach(() => {
    optionalSession = null;
  });

  afterEach(() => {
    optionalSession = null;
  });

  it("does not ask for the file list while the session is still restoring", async () => {
    optionalSession = { status: "restoring", user: null };
    mocks.getVideoDownloads.mockResolvedValue({ files });
    render(<DownloadDialog videoId="video-1" onClose={() => {}} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(mocks.getVideoDownloads).not.toHaveBeenCalled();
  });

  it("asks exactly once when the session settles", async () => {
    optionalSession = { status: "restoring", user: null };
    mocks.getVideoDownloads.mockResolvedValue({ files });
    const { rerender } = render(
      <DownloadDialog videoId="video-1" onClose={() => {}} />,
    );
    optionalSession = { status: "authed", user: { id: "u-1" } };
    rerender(<DownloadDialog videoId="video-1" onClose={() => {}} />);
    await waitFor(() => expect(mocks.getVideoDownloads).toHaveBeenCalledTimes(1));
  });
});
