// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const setVideoThumbnail = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api", () => ({
  api: { setVideoThumbnail, setVideoThumbnailFrame: vi.fn() },
  ApiError: class extends Error {},
  errorMessage: (_e: unknown, fallback: string) => fallback,
  videoOriginalUrl: () => "",
  videoStoryboardImageUrl: () => "",
  videoStoryboardVttUrl: () => "",
  videoThumbnailUrl: (id: string) => `/api/v1/videos/${id}/thumbnail`,
}));

import { ThumbnailManager } from "@/components/ThumbnailManager";

afterEach(cleanup);

describe("ThumbnailManager preview", () => {
  it("busts the preview with _r (never the server's v token) and changes after an upload", async () => {
    setVideoThumbnail.mockResolvedValue({});
    const onChanged = vi.fn();
    render(<ThumbnailManager videoId="v1" hasThumbnail onChanged={onChanged} />);
    const before = screen.getByAltText("Current thumbnail").getAttribute("src") ?? "";
    expect(before).toContain("_r=0");
    expect(before).not.toMatch(/[?&]v=/);

    const file = new File(["x"], "p.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("Thumbnail image"), { target: { files: [file] } });
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    const after = screen.getByAltText("Current thumbnail").getAttribute("src") ?? "";
    expect(after).toContain("_r=1");
    expect(after).not.toMatch(/[?&]v=/);
    expect(after).not.toBe(before);
  });

  it("does not report a change when the upload fails", async () => {
    setVideoThumbnail.mockRejectedValue(new Error("nope"));
    const onChanged = vi.fn();
    render(<ThumbnailManager videoId="v1" hasThumbnail onChanged={onChanged} />);
    const file = new File(["x"], "p.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("Thumbnail image"), { target: { files: [file] } });
    await screen.findByText("Could not set the thumbnail.");
    expect(onChanged).not.toHaveBeenCalled();
  });
});
