import { describe, expect, it } from "vitest";

import {
  IMAGE_TYPE_MESSAGE,
  imageUploadErrorKind,
  imageUploadErrorMessage,
} from "./image-upload-errors";

function apiErr(status: number, code = "error") {
  return Object.assign(new Error(code), { status, code });
}

describe("imageUploadErrorMessage", () => {
  it("maps image_busy (503) to the server-busy copy", () => {
    expect(imageUploadErrorMessage(apiErr(503, "image_busy"))).toBe(
      "The server is busy processing images. Try again in a moment.",
    );
  });

  it("maps image_upload_in_flight (429) to the in-progress copy", () => {
    expect(imageUploadErrorMessage(apiErr(429, "image_upload_in_flight"))).toBe(
      "Another image upload from your account is still in progress.",
    );
  });

  it("keys the 429/503 answers on the code, not the status alone", () => {
    expect(imageUploadErrorMessage(apiErr(429, "rate_limited"))).toBeNull();
    expect(imageUploadErrorMessage(apiErr(503, "unavailable"))).toBeNull();
  });

  it("maps 415 without promising animated WebP", () => {
    const msg = imageUploadErrorMessage(apiErr(415));
    expect(msg).toBe(IMAGE_TYPE_MESSAGE);
    expect(msg).toMatch(/JPEG, PNG, or WebP/);
    expect(msg).toMatch(/not animated/i);
  });

  it("maps 413 to the too-large copy", () => {
    expect(imageUploadErrorMessage(apiErr(413))).toBe("The image is too large for this server.");
  });

  it("returns null for anything else so the caller falls back", () => {
    expect(imageUploadErrorMessage(apiErr(500))).toBeNull();
    expect(imageUploadErrorMessage(new Error("boom"))).toBeNull();
    expect(imageUploadErrorMessage("nope")).toBeNull();
    expect(imageUploadErrorMessage(null)).toBeNull();
  });
});

describe("imageUploadErrorKind", () => {
  it("classifies coded and uncoded 429/503 answers", () => {
    expect(imageUploadErrorKind(apiErr(429, "image_upload_in_flight"))).toBe("inFlight");
    expect(imageUploadErrorKind(apiErr(429, "rate_limited"))).toBe("rateLimited");
    expect(imageUploadErrorKind(apiErr(503, "image_busy"))).toBe("busy");
    expect(imageUploadErrorKind(apiErr(503, "scanner_not_configured"))).toBe("unavailable");
    expect(imageUploadErrorKind(apiErr(413))).toBe("tooLarge");
    expect(imageUploadErrorKind(apiErr(415))).toBe("unsupported");
    expect(imageUploadErrorKind(apiErr(500))).toBeNull();
  });
});
