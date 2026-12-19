// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { ManagedVideoView } from "./ManagedVideoView";

const user = { id: "staff", role: "moderator" };
const channels = ["movies", "shorts"].map((id) => ({ id, handle: id, owner_id: "creator" }));
const getVideoMoveTargets = vi.hoisted(() => vi.fn());
vi.mock("@/components/auth/AuthProvider", () => ({ useSession: () => ({ user }) }));
vi.mock("./StudioContext", () => ({
  useStudio: () => ({ status: "ready", channels: user.role === "user" ? channels : [] }),
}));
vi.mock("@/lib/api", () => ({
  isSensitiveVideo: () => false,
  api: {
    getVideo: async () => ({ id: "clip", title: "Clip", state: "published", channel_id: "movies" }),
    getVideoConfig: async () => null,
    getVideoMoveTargets,
  },
}));
vi.mock("@/components/CaptionsManager", () => ({ CaptionsManager: () => null }));
vi.mock("@/components/ChaptersManager", () => ({ ChaptersManager: () => null }));
vi.mock("@/components/EmbedPrivacyManager", () => ({ EmbedPrivacyManager: () => null }));
vi.mock("@/components/ThumbnailManager", () => ({ ThumbnailManager: () => null }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it.each(["admin", "moderator"])("lets %s manage a video without belonging to its channel", async (role) => {
  user.role = role;
  getVideoMoveTargets.mockResolvedValue({ channel_id: "movies", channels });
  render(<ManagedVideoView videoId="clip" />);
  expect(await screen.findByLabelText("Edit channel")).toBeTruthy();
  expect(getVideoMoveTargets).toHaveBeenCalledWith("clip", expect.any(AbortSignal));
  expect(screen.getByRole("button", { name: /Transfer/ })).toBeTruthy();
});

it("lets an editor move within managed channels without staff access or transfer rights", async () => {
  user.role = "user";
  render(<ManagedVideoView videoId="clip" />);
  expect(await screen.findByLabelText("Edit channel")).toBeTruthy();
  expect(getVideoMoveTargets).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: /Transfer/ })).toBeNull();
});
