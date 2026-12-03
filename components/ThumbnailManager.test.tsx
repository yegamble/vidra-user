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

import { I18nProvider } from "@/components/I18nProvider";
import { ThumbnailManager } from "@/components/ThumbnailManager";
import { fr } from "@/lib/i18n/fr";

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

describe("ThumbnailManager upload errors", () => {
  function failWith(status: number, code?: string) {
    setVideoThumbnail.mockRejectedValue(Object.assign(new Error(code ?? "err"), { status, code }));
    render(<ThumbnailManager videoId="v1" hasThumbnail />);
    const file = new File(["x"], "p.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("Thumbnail image"), { target: { files: [file] } });
  }

  it.each([
    [413, undefined, "That image is too large. Posters must be 8 MiB or smaller, no more than 8192 px on a side and 25 megapixels in total — resize or re-export it smaller and try again."],
    [415, undefined, "The image must be a JPEG, PNG, or WebP (not animated)."],
    [429, "image_upload_in_flight", "Another image upload from your account is still in progress. Wait for it to finish, then try again."],
    [429, "rate_limited", "Too many requests. Wait a moment, then try again."],
    [503, "image_busy", "The server is busy processing images. Try again in a moment."],
    [503, "unavailable", "Thumbnail uploads are unavailable on this instance right now — ask the instance operator."],
  ])("maps %s %s to specific copy", async (status, code, copy) => {
    failWith(status, code);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(copy);
  });

  it.each([
    [413, undefined, "Cette image est trop volumineuse. Une miniature doit peser 8 Mio au plus, mesurer au maximum 8192 px de côté et 25 mégapixels au total — redimensionnez-la ou exportez-la plus petite, puis réessayez."],
    [503, "image_busy", "Le serveur est occupé à traiter des images. Réessayez dans un instant."],
    [429, "rate_limited", "Trop de requêtes. Patientez un instant, puis réessayez."],
  ])("renders exact French copy for %s %s under a fr locale", async (status, code, copy) => {
    setVideoThumbnail.mockRejectedValue(Object.assign(new Error("x"), { status, code }));
    render(
      <I18nProvider locale="fr" messages={fr}>
        <ThumbnailManager videoId="v1" hasThumbnail />
      </I18nProvider>,
    );
    const file = new File(["x"], "p.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("Thumbnail image"), { target: { files: [file] } });
    expect((await screen.findByRole("alert")).textContent).toBe(copy);
  });
});
