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

/**
 * The message for a known image-upload answer, or null so the caller can fall
 * back to its own `errorMessage(err, ...)`.
 */
export function imageUploadErrorMessage(err: unknown): string | null {
  if (!(err instanceof Error)) return null;
  const { status, code } = err as Error & { status?: unknown; code?: unknown };
  if (status === 503 && code === "image_busy") {
    return "The server is busy processing images. Try again in a moment.";
  }
  if (status === 429 && code === "image_upload_in_flight") {
    return "Another image upload from your account is still in progress.";
  }
  if (status === 415) return IMAGE_TYPE_MESSAGE;
  if (status === 413) return "The image is too large for this server.";
  return null;
}
