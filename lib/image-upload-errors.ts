// The one place the identity-image upload answers (my/channel avatar + banner,
// admin instance avatar/banner/logo) become user-facing copy. vidra-core
// decodes and re-encodes every upload, so the answers are about the pixels,
// not the filename: 413 too large, 415 unsupported (an animated WebP is
// refused; a still WebP is accepted and stored as JPEG/PNG), 429
// `image_upload_in_flight` (this account already has an upload running) and
// 503 `image_busy` (server busy) — both carry Retry-After.
//
// Duck-typed on status/code rather than `instanceof ApiError` so this module
// stays free of the API client (server metadata code imports lib/branding).

export const IMAGE_TYPE_MESSAGE = "The image must be a JPEG, PNG, or WebP (not animated).";

export type ImageUploadErrorKind =
  | "busy"
  | "inFlight"
  | "unsupported"
  | "tooLarge"
  | "rateLimited"
  | "unavailable";

/**
 * Classify an image-upload failure. The one place status/code become a kind, so
 * the English helper below and the translated surfaces (ThumbnailManager) agree
 * on what each answer means. `rateLimited` / `unavailable` are the uncoded 429 /
 * 503 (a global limiter, a scanner or normaliser that is down); the coded ones
 * win when the server names the reason.
 */
export function imageUploadErrorKind(err: unknown): ImageUploadErrorKind | null {
  if (!(err instanceof Error)) return null;
  const { status, code } = err as Error & { status?: unknown; code?: unknown };
  if (status === 503) return code === "image_busy" ? "busy" : "unavailable";
  if (status === 429) return code === "image_upload_in_flight" ? "inFlight" : "rateLimited";
  if (status === 415) return "unsupported";
  if (status === 413) return "tooLarge";
  return null;
}

/**
 * The message for a known image-upload answer, or null so the caller can fall
 * back to its own `errorMessage(err, ...)`. Only the coded 429/503 and 413/415
 * answers have English copy here; the uncoded ones fall through to the shared
 * formatter on these surfaces.
 */
export function imageUploadErrorMessage(err: unknown): string | null {
  switch (imageUploadErrorKind(err)) {
    case "busy":
      return "The server is busy processing images. Try again in a moment.";
    case "inFlight":
      return "Another image upload from your account is still in progress.";
    case "unsupported":
      return IMAGE_TYPE_MESSAGE;
    case "tooLarge":
      return "The image is too large for this server.";
    default:
      return null;
  }
}
