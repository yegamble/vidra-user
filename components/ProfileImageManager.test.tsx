// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProfileImageManager } from "@/components/ProfileImageManager";

afterEach(cleanup);

function apiErr(status: number, code: string) {
  return Object.assign(new Error(code), { status, code });
}

async function pick(upload: () => Promise<unknown>) {
  render(
    <ProfileImageManager
      kind="avatar"
      label="Avatar"
      name="Ada"
      has={false}
      src="/api/v1/users/me/avatar"
      upload={upload}
      remove={vi.fn()}
    />,
  );
  const file = new File([new Uint8Array([1])], "face.png", { type: "image/png" });
  fireEvent.change(screen.getByLabelText("Avatar image"), { target: { files: [file] } });
}

describe("ProfileImageManager upload errors", () => {
  it.each([
    [503, "image_busy", "The server is busy processing images. Try again in a moment."],
    [429, "image_upload_in_flight", "Another image upload from your account is still in progress."],
    [415, "unsupported_media_type", "The image must be a JPEG, PNG, or WebP (not animated)."],
    [413, "payload_too_large", "The image is too large for this server."],
  ])("shows the shared copy for %i %s", async (status, code, message) => {
    await pick(() => Promise.reject(apiErr(status, code)));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", message);
  });
});
