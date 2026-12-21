// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAdminVideos: vi.fn(),
  getVideoMoveTargets: vi.fn(),
  moveVideoDirectly: vi.fn(),
  updateVideo: vi.fn(),
  giveVideoOwnership: vi.fn(),
  cancelVideoOwnership: vi.fn(),
  runVideoTranscoding: vi.fn(),
  requestAutoCaption: vi.fn(),
  blockVideo: vi.fn(),
  unblockVideo: vi.fn(),
  blockRemoteVideo: vi.fn(),
  unblockRemoteVideo: vi.fn(),
  deleteVideo: vi.fn(),
  push: vi.fn(),
}));

// The list state lives in the URL now, so the stub must re-render on navigation
// or "did paging refetch" would only be measuring the stub.
vi.mock("next/navigation", async () => {
  const { navigationMock } = await import("@/lib/test-navigation");
  return { ...navigationMock, useRouter: () => ({ ...navigationMock.useRouter(), push: mocks.push }) };
});
vi.mock("@/components/RoleGate", () => ({
  RoleGate: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("@/lib/api", () => ({
  api: {
    getAdminVideos: mocks.getAdminVideos,
    getVideoMoveTargets: mocks.getVideoMoveTargets,
    moveVideoDirectly: mocks.moveVideoDirectly,
    updateVideo: mocks.updateVideo,
    giveVideoOwnership: mocks.giveVideoOwnership,
    cancelVideoOwnership: mocks.cancelVideoOwnership,
    runVideoTranscoding: mocks.runVideoTranscoding,
    requestAutoCaption: mocks.requestAutoCaption,
    blockVideo: mocks.blockVideo,
    unblockVideo: mocks.unblockVideo,
    blockRemoteVideo: mocks.blockRemoteVideo,
    unblockRemoteVideo: mocks.unblockRemoteVideo,
    deleteVideo: mocks.deleteVideo,
  },
  errorMessage: (_error: unknown, fallback: string) => fallback,
  videoThumbnailUrl: (id: string) => `/videos/${id}/thumbnail`,
  remoteVideoThumbnailUrl: (id: string) => `/remote-videos/${id}/thumbnail`,
}));

import { AdminVideosView } from "@/components/AdminVideosView";
import { ToastProvider } from "@/components/ui";
import { navigation } from "@/lib/test-navigation";

const local = {
  id: "11111111-1111-1111-1111-111111111111",
  title: "Local film",
  privacy: "private" as const,
  state: "published" as const,
  channel_handle: "ada",
  channel_display_name: "Ada Films",
  views: 9,
  likes: 4,
  comments: 2,
  published_at: "2026-07-13T12:00:00Z",
  duration_seconds: 305,
  is_local: true,
  sensitive: true,
  external_link: true,
  has_thumbnail: true,
  has_original: true,
  hls_count: 3,
  web_video_count: 2,
  object_storage: true,
  size_bytes: 100_000_000,
  blocked: false,
};

const remote = {
  ...local,
  id: "22222222-2222-2222-2222-222222222222",
  title: "Federated film",
  privacy: "public" as const,
  channel_handle: "films@remote.example",
  channel_display_name: "films",
  is_local: false,
  origin_domain: "remote.example",
  watch_url: "https://remote.example/w/film",
  sensitive: false,
  external_link: false,
  has_original: false,
  hls_count: 0,
  web_video_count: 0,
  object_storage: false,
  size_bytes: 0,
};

beforeEach(() => {
  navigation.reset("/moderation/videos");
  // 4649 is deliberately NOT the row count: the header must read the server's
  // total, which is the whole point of this contract change. The echoed limit
  // is likewise deliberately not the 10 the view asks for — the pager steps by
  // what the server applied, so "Next" below must land on offset 20, not 10.
  mocks.getAdminVideos.mockResolvedValue({
    videos: [local, remote],
    total: 4649,
    limit: 20,
    offset: 0,
  });
  mocks.runVideoTranscoding.mockResolvedValue({ status: "queued" });
  mocks.requestAutoCaption.mockResolvedValue({ caption_job: { state: "pending" } });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("AdminVideosView", () => {
  // A16 slice 2: the quarantine UI told the moderator the rejection reason was
  // "recorded in the audit trail", and a sweep of all 290 text/JSON columns
  // found it nowhere — the note was discarded. Core now stores it and the
  // inventory row carries it, which is the only staff surface a rejected video
  // still appears on (it has left the quarantine queue by then). A row that
  // dropped the field would leave the moderator with the same nothing.
  it("shows the rejection note on a rejected video, and only when there is one", async () => {
    mocks.getAdminVideos.mockResolvedValue({
      videos: [
        { ...local, state: "failed", moderation_note: "Third-party music, no rights." },
        remote,
      ],
      total: 2,
      limit: 20,
      offset: 0,
    });
    render(<ToastProvider><AdminVideosView /></ToastProvider>);
    expect(await screen.findByText(/Third-party music, no rights\./)).toBeTruthy();
    expect(screen.getByText(/Rejected:/)).toBeTruthy();
  });

  it("shows no rejection note when the video was never rejected", async () => {
    render(<ToastProvider><AdminVideosView /></ToastProvider>);
    expect(await screen.findByText("Local film")).toBeTruthy();
    expect(screen.queryByText(/Rejected:/)).toBeNull();
  });

  it("renders PeerTube-style inventory facts and recovery actions", async () => {
    render(<ToastProvider><AdminVideosView /></ToastProvider>);

    expect(await screen.findByText("Local film")).toBeTruthy();
    expect(screen.getByText("Federated film")).toBeTruthy();
    expect(screen.getByText("Local")).toBeTruthy();
    expect(screen.getByText("Federated")).toBeTruthy();
    expect(screen.getByText("Sensitive")).toBeTruthy();
    expect(screen.getByText("External link")).toBeTruthy();
    expect(screen.getByText("Original")).toBeTruthy();
    expect(screen.getByText("HLS (3)")).toBeTruthy();
    expect(screen.getByText("Web Videos (2)")).toBeTruthy();
    expect(screen.getByText("Object storage")).toBeTruthy();
    expect(screen.getByText("remote.example")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Actions for Local film" }));
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Manage",
      "Move to another channel",
      "Transfer ownership",
      "Block",
      "Delete",
      "Run HLS transcoding",
      "Run Web Video transcoding",
      "Generate caption",
    ]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Run Web Video transcoding" }));
    await waitFor(() =>
      expect(mocks.runVideoTranscoding).toHaveBeenCalledWith(local.id, "web_video"),
    );
  });

  it("moves a local video between the owner's channels and reloads the filtered inventory", async () => {
    navigation.reset("/moderation/videos", "channel=ada");
    const source = { id: "a", owner_id: "owner", handle: "ada", display_name: "Ada Films" };
    const target = { ...source, id: "b", handle: "shorts", display_name: "Shorts" };
    mocks.getVideoMoveTargets.mockResolvedValue({ channel_id: "a", channels: [source, target] });
    mocks.updateVideo.mockResolvedValue({ id: local.id, channel_id: "b" });
    render(<ToastProvider><AdminVideosView /></ToastProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "Actions for Local film" }));
    expect(mocks.getVideoMoveTargets).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("menuitem", { name: "Move to another channel" }));
    const picker = await screen.findByLabelText("Destination channel");
    expect(mocks.getVideoMoveTargets).toHaveBeenCalledWith(local.id, expect.any(AbortSignal));
    fireEvent.change(picker, { target: { value: "b" } });
    fireEvent.click(screen.getByRole("button", { name: "Move video" }));
    await waitFor(() => expect(mocks.getAdminVideos).toHaveBeenCalledTimes(2));
    expect(mocks.getAdminVideos.mock.calls[1][0].channel).toEqual("ada");
    expect(mocks.updateVideo).toHaveBeenCalledWith(local.id, { channel_id: "b" });
  });

  it("retries a failed lookup and offers a transfer when the owner has only one channel", async () => {
    mocks.getVideoMoveTargets.mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ channel_id: "a", channels: [{ id: "a", owner_id: "owner" }] });
    render(<ToastProvider><AdminVideosView /></ToastProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "Actions for Local film" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Move to another channel" }));
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/No other channels/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Transfer ownership" }));
    expect(screen.getByLabelText("Recipient's username")).toBeTruthy();
    expect(mocks.updateVideo).not.toHaveBeenCalled();
  });

  it("lets staff offer a local video for transfer and withdraw the offer", async () => {
    render(<ToastProvider><AdminVideosView /></ToastProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "Actions for Local film" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Transfer ownership" }));
    expect(within(screen.getByRole("dialog")).getByText(local.title)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Recipient's username"), { target: { value: "@bob" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByText(/current owner/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send request" }));
    fireEvent.click(await screen.findByRole("button", { name: "Withdraw offer" }));
    expect(await screen.findByText(/Offer withdrawn/)).toBeTruthy();
    expect(mocks.giveVideoOwnership).toHaveBeenCalledWith(local.id, "bob");
    expect(mocks.cancelVideoOwnership).toHaveBeenCalledWith(local.id);
    expect(mocks.updateVideo).not.toHaveBeenCalled();
  });

  const source = { id: "a", owner_id: "owner", handle: "ada", display_name: "Ada Films" };
  const target = { id: "b", owner_id: "bob-id", handle: "shorts", display_name: "Shorts" };

  async function openDirectMove(channels = [source]) {
    mocks.getVideoMoveTargets.mockResolvedValueOnce({ channel_id: "a", channels });
    render(<ToastProvider><AdminVideosView /></ToastProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "Actions for Local film" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Move to another channel" }));
    fireEvent.click(await screen.findByRole("button", { name: "Another user" }));
    return screen.getByLabelText("Recipient's username");
  }

  it("directly moves a single-channel owner's video after reviewing the new owner and channel", async () => {
    const input = await openDirectMove();
    mocks.getVideoMoveTargets.mockResolvedValueOnce({
      channel_id: "a", channels: [{ ...target, id: "c", handle: "films" }, target],
    });
    fireEvent.change(input, { target: { value: " @bob " } });
    fireEvent.click(screen.getByRole("button", { name: "Find channels" }));
    const picker = await screen.findByLabelText("Destination channel");
    expect(mocks.getVideoMoveTargets).toHaveBeenLastCalledWith(local.id, expect.any(AbortSignal), "bob");
    fireEvent.change(picker, { target: { value: "b" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText(/@bob/).textContent).toContain("@shorts");
    expect(dialog.getByText(/without approval/)).toBeTruthy();
    expect(mocks.moveVideoDirectly).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole("button", { name: "Move now" }));
    await waitFor(() => expect(mocks.getAdminVideos).toHaveBeenCalledTimes(2));
    expect(mocks.moveVideoDirectly).toHaveBeenCalledWith(local.id, {
      from_channel_id: "a", channel_id: "b", username: "bob",
    });
    expect(mocks.giveVideoOwnership).not.toHaveBeenCalled();
    expect(mocks.updateVideo).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("drops the destination when the username changes and refuses a stale source", async () => {
    const input = await openDirectMove([source, { ...source, id: "d" }]);
    mocks.getVideoMoveTargets.mockResolvedValueOnce({ channel_id: "a", channels: [target] })
      .mockResolvedValueOnce({ channel_id: "moved", channels: [target] });
    fireEvent.change(input, { target: { value: "bob" } });
    fireEvent.click(screen.getByRole("button", { name: "Find channels" }));
    expect(await screen.findByLabelText("Destination channel")).toBeTruthy();
    fireEvent.change(input, { target: { value: "eve" } });
    expect(screen.queryByLabelText("Destination channel")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Find channels" }));
    expect(await screen.findByText(/video has moved/i)).toBeTruthy();
    expect(screen.queryByLabelText("Destination channel")).toBeNull();
    expect(mocks.moveVideoDirectly).not.toHaveBeenCalled();
  });

  it("aborts an outdated lookup and keeps a failed move open for correction", async () => {
    const input = await openDirectMove();
    mocks.getVideoMoveTargets.mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValueOnce({ channel_id: "a", channels: [target] });
    mocks.moveVideoDirectly.mockRejectedValueOnce(new Error("quota"));
    fireEvent.change(input, { target: { value: "eve" } });
    fireEvent.click(screen.getByRole("button", { name: "Find channels" }));
    await waitFor(() => expect(mocks.getVideoMoveTargets).toHaveBeenCalledTimes(2));
    const lookup = mocks.getVideoMoveTargets.mock.calls[1][1] as AbortSignal;
    fireEvent.change(input, { target: { value: "bob" } });
    expect(lookup.aborted).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Find channels" }));
    await screen.findByLabelText("Destination channel");
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Move now" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/could not move/i);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect((screen.getByLabelText("Recipient's username") as HTMLInputElement).value).toBe("bob");
    expect(mocks.getAdminVideos).toHaveBeenCalledTimes(1);
    expect(mocks.moveVideoDirectly).toHaveBeenCalledTimes(1);
  });

  it.each(["draft", "processing"])("hides direct moves for a %s video", async (state) => {
    mocks.getAdminVideos.mockResolvedValueOnce({ videos: [{ ...local, state }], total: 1 });
    mocks.getVideoMoveTargets.mockResolvedValueOnce({ channel_id: "a", channels: [source] });
    render(<ToastProvider><AdminVideosView /></ToastProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "Actions for Local film" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Move to another channel" }));
    expect(await screen.findByText(/No other channels/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Another user" })).toBeNull();
  });

  it("keeps move and transfer out of federated rows", async () => {
    render(<ToastProvider><AdminVideosView /></ToastProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "Actions for Federated film" }));
    expect(screen.queryByRole("menuitem", { name: /Move|Transfer/ })).toBeNull();
  });

  it("counts the instance, not the page — the reported bug", async () => {
    render(<ToastProvider><AdminVideosView /></ToastProvider>);
    // Two rows on screen, 4,649 on the instance. This line used to read "2".
    expect(await screen.findByText("4649 videos")).toBeTruthy();
    // And it asks for a real window — the shared 10-row default — not a fixed page.
    expect(mocks.getAdminVideos.mock.calls[0][0]).toMatchObject({ limit: 10, offset: 0 });
  });

  it("pages forward with a real offset and remembers it in the URL", async () => {
    render(<ToastProvider><AdminVideosView /></ToastProvider>);
    await screen.findByText("Local film");

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(navigation.lastUrl()).toBe("/moderation/videos?offset=20");
    await waitFor(() =>
      expect(mocks.getAdminVideos).toHaveBeenLastCalledWith(
        expect.objectContaining({ offset: 20 }),
        expect.anything(),
      ),
    );
  });

  it("lets the operator change the page size", async () => {
    render(<ToastProvider><AdminVideosView /></ToastProvider>);
    await screen.findByText("Local film");

    fireEvent.change(screen.getByRole("combobox", { name: "Rows per page" }), {
      target: { value: "50" },
    });
    expect(navigation.lastUrl()).toBe("/moderation/videos?limit=50");
    await waitFor(() =>
      expect(mocks.getAdminVideos).toHaveBeenLastCalledWith(
        expect.objectContaining({ limit: 50 }),
        expect.anything(),
      ),
    );
  });

  it("has a Transcoding preset that asks for both in-flight states", async () => {
    render(<ToastProvider><AdminVideosView /></ToastProvider>);
    await screen.findByText("Local film");

    fireEvent.click(screen.getByRole("button", { name: "Transcoding" }));
    expect(navigation.params().get("state")).toBe("processing,transcoding");
    await waitFor(() =>
      expect(mocks.getAdminVideos).toHaveBeenLastCalledWith(
        expect.objectContaining({ state: ["processing", "transcoding"] }),
        expect.anything(),
      ),
    );
  });

  it("can ask for videos that have NO HLS — the query a checkbox would delete", async () => {
    navigation.reset("/moderation/videos", "hls=false");
    render(<ToastProvider><AdminVideosView /></ToastProvider>);
    await screen.findByText("Local film");

    expect(mocks.getAdminVideos.mock.calls[0][0]).toMatchObject({ hasHls: false });
  });

  it("treats an absent tri-state as 'all', not as false", async () => {
    render(<ToastProvider><AdminVideosView /></ToastProvider>);
    await screen.findByText("Local film");
    const params = mocks.getAdminVideos.mock.calls[0][0];
    expect(params.hasHls).toBeUndefined();
    expect(params.hasOriginal).toBeUndefined();
    expect(params.hasWebFiles).toBeUndefined();
  });

  it("refuses an inverted publish window instead of requesting a 400", async () => {
    navigation.reset("/moderation/videos", "after=2026-08-01T00:00&before=2026-07-01T00:00");
    render(<ToastProvider><AdminVideosView /></ToastProvider>);

    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      expect.stringContaining("ends before it starts"),
    );
    expect(mocks.getAdminVideos).not.toHaveBeenCalled();
  });

  it("offers no storage filter — the backend has no per-file truth behind one", async () => {
    render(<ToastProvider><AdminVideosView /></ToastProvider>);
    await screen.findByText("Local film");
    fireEvent.click(screen.getByRole("button", { name: "Filters" }));
    const panel = screen.getByRole("group", { name: "Filters" });
    // The "Object storage" pill still appears on a row; what must not exist is a
    // control to filter on it, since every local row reports the same value.
    expect(within(panel).queryByText(/storage/i)).toBeNull();
  });
});
