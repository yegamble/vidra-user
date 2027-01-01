import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  adminWatchedWordLists,
  api,
  myWatchedWordLists,
  channelAvatarUrl,
  channelBannerUrl,
  ipfsHlsMasterUrl,
  remoteVideoThumbnailUrl,
  userAvatarUrl,
  userBannerUrl,
  liveHlsMasterUrl,
  videoCaptionUrl,
  videoHlsMasterUrl,
  videoOriginalUrl,
  videoStoryboardImageUrl,
  videoStoryboardVttUrl,
  videoThumbnailUrl,
  playlistThumbnailUrl,
} from "./endpoints";
import { setAccessToken } from "./auth-store";

function okJson(): Response {
  return new Response(JSON.stringify({}), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

describe("api endpoints", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn().mockResolvedValue(okJson());
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function calledUrl(): string {
    return (fetchMock.mock.calls[0] as [string])[0];
  }

  it("remote-video rating endpoints use the remote-videos path with PUT/DELETE verbs", async () => {
    fetchMock.mockImplementation(async () => okJson());
    await api.setRemoteVideoRating("r1", "dislike");
    const [url, put] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/remote-videos/r1/rating");
    expect(put.method).toBe("PUT");
    expect(put.body).toBe(JSON.stringify({ rating: "dislike" }));
    fetchMock.mockClear();
    await api.clearRemoteVideoRating("r1");
    expect((fetchMock.mock.calls[0] as [string, RequestInit])[1].method).toBe("DELETE");
  });

  it("clears the encoded user login lockout with DELETE", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    await api.clearUserLoginLockout("user/one");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/users/user%2Fone/login-lockout");
    expect(init.method).toBe("DELETE");
    expect(init.body).toBeUndefined();
  });

  it("getFeed targets the feed with sort + pagination", async () => {
    await api.getFeed({ sort: "trending", limit: 10 });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/videos?sort=trending&limit=10");
  });

  it("getFeed passes the offset for subsequent pages", async () => {
    await api.getFeed({ sort: "popular", limit: 20, offset: 20 });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/videos?sort=popular&limit=20&offset=20");
  });

  it("getFeed passes the tag/category/language filters, encoded", async () => {
    await api.getFeed({ sort: "recent", tag: "cats & dogs", category: "7", language: "en" });
    expect(calledUrl()).toBe(
      "http://localhost:8080/api/v1/videos?sort=recent&tag=cats+%26+dogs&category=7&language=en",
    );
  });

  it("getFeed omits unset filters entirely", async () => {
    await api.getFeed({ sort: "recent", limit: 20 });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/videos?sort=recent&limit=20");
  });

  it("searchVideos encodes the query", async () => {
    await api.searchVideos("go lang");
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/videos/search?q=go+lang");
  });

  it("searchVideos passes pagination through", async () => {
    await api.searchVideos("go", { limit: 20, offset: 40 });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/videos/search?q=go&limit=20&offset=40");
  });

  it("searchVideos passes the category/language/tag filters, encoded", async () => {
    await api.searchVideos("go", { category: "7", language: "en", tag: "cats & dogs" });
    expect(calledUrl()).toBe(
      "http://localhost:8080/api/v1/videos/search?q=go&tag=cats+%26+dogs&category=7&language=en",
    );
  });

  it("searchVideos omits unset filters entirely", async () => {
    await api.searchVideos("go", { limit: 20 });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/videos/search?q=go&limit=20");
  });

  it("getChannel encodes the handle in the path", async () => {
    await api.getChannel("ada makes");
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/channels/ada%20makes");
  });

  it("getVideo targets the detail endpoint", async () => {
    await api.getVideo("v1");
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/videos/v1");
  });

  it("getVideoConfig targets the video-config endpoint", async () => {
    await api.getVideoConfig();
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/videos/config");
  });

  it("getInstanceAbout targets the instance about endpoint", async () => {
    await api.getInstanceAbout();
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/instance/about");
  });

  it("setFollowNotifications PUTs the bell mode on the follow, handle-encoded", async () => {
    await api.setFollowNotifications("grade house", "none");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      "http://localhost:8080/api/v1/channels/grade%20house/follow/notifications",
    );
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body as string)).toEqual({ notification_setting: "none" });
  });

  it("createAdminUserPasswordResetLink POSTs the admin's password to the target's reset-link route", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({ reset_url: "https://v.example/reset-password/confirm?token=t", expires_at: "2026-10-02T13:00:00Z" }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const res = await api.createAdminUserPasswordResetLink("u/1", { password: "hunter2" });
    expect(calledUrl()).toContain("/api/v1/admin/users/u%2F1/password-reset-link");
    const init = (fetchMock.mock.calls[0] as [string, RequestInit])[1];
    expect(init.method).toBe("POST");
    expect(init.body).toBe(JSON.stringify({ password: "hunter2" }));
    expect(res.reset_url).toContain("token=t");
  });

  it("createAdminUser POSTs the account and the admin's own password to /admin/users", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ user: { id: "u1" }, link_emailed: false, reset_url: "https://v.example/x?token=t", expires_at: "2026-10-02T13:00:00Z" }), {
        status: 201,
        headers: { "content-type": "application/json" },
      }),
    );
    const res = await api.createAdminUser({ username: "nina", email: "n@example.test", role: "user", password: "hunter2" });
    expect(calledUrl()).toContain("/api/v1/admin/users");
    const init = (fetchMock.mock.calls[0] as [string, RequestInit])[1];
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ username: "nina", email: "n@example.test", role: "user", password: "hunter2" });
    expect(res.reset_url).toContain("token=t");
  });

  it("contactInstance posts the visitor message", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 202 }));
    await api.contactInstance({
      from_name: "Ada",
      from_email: "ada@example.test",
      subject: "Hello",
      body: "This is a thoughtful message.",
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/instance/contact");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      from_name: "Ada",
      from_email: "ada@example.test",
      subject: "Hello",
      body: "This is a thoughtful message.",
    });
  });

  it("videoThumbnailUrl asks for the long-lived URL only when it is safe to", () => {
    const base = "http://localhost:8080/api/v1/videos/v1/thumbnail";
    // A server-issued version: exactly ?v=, nothing else, or the URL is no longer canonical.
    expect(videoThumbnailUrl("v1", null, "0123456789abcdef0123456789abcdef")).toBe(
      `${base}?v=0123456789abcdef0123456789abcdef`,
    );
    expect(videoThumbnailUrl("v1", undefined, "abc")).toBe(`${base}?v=abc`);
    // No / empty version: the bare URL, as before.
    expect(videoThumbnailUrl("v1", null, "")).toBe(base);
    expect(videoThumbnailUrl("v1", null, undefined)).toBe(base);
    // A credentialed request is never long-lived: keep pt, drop the version.
    expect(videoThumbnailUrl("v1", "tok1", "abc")).toBe(`${base}?pt=tok1`);
    // The id and the version are both URL-encoded.
    expect(videoThumbnailUrl("a/b", null, "x y&z")).toBe(
      "http://localhost:8080/api/v1/videos/a%2Fb/thumbnail?v=x%20y%26z",
    );
  });

  it("media URL helpers build direct stream/poster/caption URLs", () => {
    expect(videoOriginalUrl("v1")).toBe("http://localhost:8080/api/v1/videos/v1/original");
    expect(videoThumbnailUrl("v1")).toBe("http://localhost:8080/api/v1/videos/v1/thumbnail");
    expect(videoCaptionUrl("v1", "pt-BR")).toBe(
      "http://localhost:8080/api/v1/videos/v1/captions/pt-BR",
    );
    expect(videoStoryboardVttUrl("v1")).toBe(
      "http://localhost:8080/api/v1/videos/v1/storyboard.vtt",
    );
    expect(videoStoryboardImageUrl("v1")).toBe(
      "http://localhost:8080/api/v1/videos/v1/storyboard.jpg",
    );
    expect(playlistThumbnailUrl("p1")).toBe("http://localhost:8080/api/v1/playlists/p1/thumbnail");
  });

  it("videoHlsMasterUrl builds the master-playlist URL with the id encoded", () => {
    expect(videoHlsMasterUrl("v1")).toBe(
      "http://localhost:8080/api/v1/videos/v1/hls/master.m3u8",
    );
    expect(videoHlsMasterUrl("a/b")).toBe(
      "http://localhost:8080/api/v1/videos/a%2Fb/hls/master.m3u8",
    );
    expect(
      videoHlsMasterUrl("v1", null, "/api/v1/videos/v1/hls/master.m3u8?v=generation-1"),
    ).toBe("http://localhost:8080/api/v1/videos/v1/hls/master.m3u8?v=generation-1");
  });

  it("media URL helpers append a ?pt= playback token (CORE-17) when one is passed", () => {
    // The token rides on the media reads a header cannot: progressive/native-HLS
    // src, poster, captions, storyboard. It is URL-encoded and placed as a query.
    expect(videoOriginalUrl("v1", "tok/1")).toBe(
      "http://localhost:8080/api/v1/videos/v1/original?pt=tok%2F1",
    );
    expect(videoHlsMasterUrl("v1", "tok1")).toBe(
      "http://localhost:8080/api/v1/videos/v1/hls/master.m3u8?pt=tok1",
    );
    expect(
      videoHlsMasterUrl(
        "v1",
        "tok1",
        "/api/v1/videos/v1/hls/master.m3u8?v=generation-1",
      ),
    ).toBe(
      "http://localhost:8080/api/v1/videos/v1/hls/master.m3u8?v=generation-1&pt=tok1",
    );
    expect(videoThumbnailUrl("v1", "tok1")).toBe(
      "http://localhost:8080/api/v1/videos/v1/thumbnail?pt=tok1",
    );
    expect(videoCaptionUrl("v1", "en", "tok1")).toBe(
      "http://localhost:8080/api/v1/videos/v1/captions/en?pt=tok1",
    );
    expect(videoStoryboardVttUrl("v1", "tok1")).toBe(
      "http://localhost:8080/api/v1/videos/v1/storyboard.vtt?pt=tok1",
    );
    expect(videoStoryboardImageUrl("v1", "tok1")).toBe(
      "http://localhost:8080/api/v1/videos/v1/storyboard.jpg?pt=tok1",
    );
  });

  it("media URL helpers omit the query when the token is absent/empty/null", () => {
    expect(videoOriginalUrl("v1")).toBe("http://localhost:8080/api/v1/videos/v1/original");
    expect(videoOriginalUrl("v1", null)).toBe("http://localhost:8080/api/v1/videos/v1/original");
    expect(videoOriginalUrl("v1", "")).toBe("http://localhost:8080/api/v1/videos/v1/original");
  });

  it("unlockVideo POSTs the password to the unlock endpoint", async () => {
    await api.unlockVideo("v1", "hunter2");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/videos/v1/unlock");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ password: "hunter2" });
  });

  it("password management hits the owner endpoints (list/add/replace/delete)", async () => {
    // Re-arm a FRESH Response per call (a single shared Response's body can only
    // be read once — this test makes several calls).
    fetchMock.mockImplementation(async () => okJson());

    await api.listVideoPasswords("v1");
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe(
      "http://localhost:8080/api/v1/videos/v1/passwords",
    );

    fetchMock.mockClear();
    await api.addVideoPassword("v1", "secret9");
    const init = (fetchMock.mock.calls[0] as [string, RequestInit])[1];
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ password: "secret9" });

    fetchMock.mockClear();
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await api.deleteVideoPassword("v1", "pw1");
    const [url, del] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/videos/v1/passwords/pw1");
    expect(del.method).toBe("DELETE");
  });

  it("embed-privacy reads and writes the policy endpoint", async () => {
    fetchMock.mockImplementation(async () => okJson());

    await api.getVideoEmbedPrivacy("v1");
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe(
      "http://localhost:8080/api/v1/videos/v1/embed-privacy",
    );

    fetchMock.mockClear();
    await api.setVideoEmbedPrivacy("v1", { status: "whitelist", allowed_domains: ["example.com"] });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/videos/v1/embed-privacy");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body as string)).toEqual({
      status: "whitelist",
      allowed_domains: ["example.com"],
    });
  });

  it("ipfsHlsMasterUrl builds a content-addressed gateway URL, or null when unpinned", () => {
    expect(
      ipfsHlsMasterUrl({ gateway_url: "https://ipfs.example.org", hls_cid: "bafyCID" }),
    ).toBe("https://ipfs.example.org/ipfs/bafyCID/master.m3u8");
    // Trailing slashes on the gateway are trimmed (no double slash).
    expect(
      ipfsHlsMasterUrl({ gateway_url: "https://ipfs.example.org/", hls_cid: "bafyCID" }),
    ).toBe("https://ipfs.example.org/ipfs/bafyCID/master.m3u8");
    // Either field missing (HLS tree not pinned / IPFS off) ⇒ no IPFS source.
    expect(ipfsHlsMasterUrl({ gateway_url: "https://ipfs.example.org" })).toBeNull();
    expect(ipfsHlsMasterUrl({ hls_cid: "bafyCID" })).toBeNull();
    expect(ipfsHlsMasterUrl(undefined)).toBeNull();
  });

  it("liveHlsMasterUrl builds the live master-playlist URL with the id encoded", () => {
    expect(liveHlsMasterUrl("ls1")).toBe(
      "http://localhost:8080/api/v1/live/ls1/hls/master.m3u8",
    );
    expect(liveHlsMasterUrl("a/b")).toBe(
      "http://localhost:8080/api/v1/live/a%2Fb/hls/master.m3u8",
    );
  });

  it("liveHlsMasterUrl prefers the playlist the session advertised, and carries a live token", () => {
    expect(liveHlsMasterUrl("ls1", null, "/api/v1/live/ls1/hls/master.m3u8")).toBe(
      "http://localhost:8080/api/v1/live/ls1/hls/master.m3u8",
    );
    // A PRIVATE stream's token rides as `?pt=` — the API rewrites the rolling
    // playlist's segment URIs to keep it, since relative resolution would drop it.
    expect(liveHlsMasterUrl("ls1", "pt-live")).toBe(
      "http://localhost:8080/api/v1/live/ls1/hls/master.m3u8?pt=pt-live",
    );
    // ...and a public stream gets no credential at all.
    expect(liveHlsMasterUrl("ls1", null)).not.toContain("pt=");
  });

  // The client already JSON-encodes every body it is handed (lib/api/client.ts),
  // so an endpoint that stringifies its own sends a JSON STRING and core rejects
  // the whole request with 400 "malformed or invalid request body" — measured in
  // the A26 rehearsal, where the moderator's End-stream dialog could not end a
  // single broadcast. The assertion is on the DECODED body being an object,
  // because a double-encoded body still parses: JSON.parse of it returns the
  // inner string, and only `toEqual` against the object catches that.
  it("terminateLiveStream POSTs the reason as an object, not a re-encoded string", async () => {
    await api.terminateLiveStream("ls 1", { reason_code: "policy_violation", reason: "note" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/live/ls%201/terminate");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      reason_code: "policy_violation",
      reason: "note",
    });
  });

  it("createVideoPlaybackSession POSTs, carrying an unlock token as a bearer", async () => {
    await api.createVideoPlaybackSession("v1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/videos/v1/playback-session");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).authorization).toBeUndefined();

    fetchMock.mockResolvedValue(okJson());
    await api.createVideoPlaybackSession("v1", "pt-unlock");
    const [, authed] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect((authed.headers as Record<string, string>).authorization).toBe("Bearer pt-unlock");
  });

  it("searchVideos declares that the client emits its own search.submitted", async () => {
    // Without this declaration a browser search writes TWO query_log rows in
    // vidra-search: the client's POST /search/events batch AND the routed
    // search.submitted core emits behind this very request. The header is what
    // tells core to leave the record to the client — see vidra-core's
    // searchEventsHeader for why the client is the only party that can know.
    await api.searchVideos("cats");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/api/v1/videos/search?q=cats");
    expect((init.headers as Record<string, string>)["X-Vidra-Search-Events"]).toBe("client");
  });

  it("createLivePlaybackSession POSTs to the live endpoint", async () => {
    await api.createLivePlaybackSession("ls1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/live/ls1/playback-session");
    expect(init.method).toBe("POST");
  });

  it("postQoEEvents batches to the beacon endpoint without the browse session header", async () => {
    // The QoE endpoint correlates on the playback session id; the browse
    // `X-Vidra-Session` the search beacon sends is identity it never asked for.
    await api.postQoEEvents(
      [
        {
          type: "playback.start",
          video_id: "v1",
          engine: "hls-js",
          packaging_format: "cmaf",
          ttff_ms: 900,
        },
      ],
      { keepalive: true },
    );
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/qoe/events");
    expect(init.method).toBe("POST");
    expect(init.keepalive).toBe(true);
    expect((init.headers as Record<string, string>)["X-Vidra-Session"]).toBeUndefined();
    expect(JSON.parse(init.body as string).events).toHaveLength(1);
  });

  it("getWatchHistory targets the history endpoint with pagination", async () => {
    await api.getWatchHistory({ limit: 5 });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/me/history?limit=5");
  });

  it("recordWatchProgress PUTs the position to the watch-progress endpoint", async () => {
    await api.recordWatchProgress("v1", 42);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/videos/v1/watch-progress");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body as string)).toEqual({ position_seconds: 42 });
  });

  it("getWatchProgress targets the watch-progress endpoint", async () => {
    await api.getWatchProgress("v1");
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/videos/v1/watch-progress");
  });

  it("recordVideoView POSTs to the video view endpoint", async () => {
    await api.recordVideoView("v1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/videos/v1/view");
    expect(init.method).toBe("POST");
  });

  it("recordVideoView encodes the video id in the path", async () => {
    await api.recordVideoView("a/b");
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/videos/a%2Fb/view");
  });

  it("deleteHistoryEntry DELETEs a single history entry", async () => {
    await api.deleteHistoryEntry("v1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/me/history/v1");
    expect(init.method).toBe("DELETE");
  });

  it("clearWatchHistory DELETEs the whole history", async () => {
    await api.clearWatchHistory();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/me/history");
    expect(init.method).toBe("DELETE");
  });

  it("getNotifications targets the inbox with the unread filter", async () => {
    await api.getNotifications({ unread: true, limit: 10 });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/me/notifications?unread=true&limit=10");
  });

  it("getUnreadNotificationCount targets the count endpoint", async () => {
    await api.getUnreadNotificationCount();
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/me/notifications/unread-count");
  });

  it("markNotificationRead POSTs to the per-notification read endpoint", async () => {
    await api.markNotificationRead("n1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/me/notifications/n1/read");
    expect(init.method).toBe("POST");
  });

  it("markAllNotificationsRead POSTs to the read-all endpoint", async () => {
    await api.markAllNotificationsRead();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/me/notifications/read-all");
    expect(init.method).toBe("POST");
  });

  it("getMyPlaylists targets the playlists endpoint", async () => {
    await api.getMyPlaylists();
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/me/playlists");
  });

  it("createPlaylist POSTs the body to /playlists", async () => {
    await api.createPlaylist({ title: "Faves", visibility: "public" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/playlists");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ title: "Faves", visibility: "public" });
  });

  it("listChannelPlaylists pages a channel's playlists", async () => {
    await api.listChannelPlaylists("ada", undefined, { limit: 20, offset: 20 });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/channels/ada/playlists?limit=20&offset=20");
  });

  it("listUserVideos pages and sorts an account's videos", async () => {
    await api.listUserVideos("ada", undefined, { limit: 20, offset: 0, sort: "published_at" });
    const url = calledUrl();
    expect(url).toContain("http://localhost:8080/api/v1/users/ada/videos?");
    expect(url).toContain("sort=published_at");
    expect(url).toContain("limit=20");
  });

  it("getPlaylist targets the detail endpoint", async () => {
    await api.getPlaylist("p1");
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/playlists/p1");
  });

  it("getPlaylist pages its items with limit/offset", async () => {
    await api.getPlaylist("p1", { limit: 20, offset: 40 });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/playlists/p1?limit=20&offset=40");
  });

  it("updatePlaylist PATCHes the playlist", async () => {
    await api.updatePlaylist("p1", { title: "Renamed" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/playlists/p1");
    expect(init.method).toBe("PATCH");
  });

  it("deletePlaylist DELETEs the playlist", async () => {
    await api.deletePlaylist("p1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/playlists/p1");
    expect(init.method).toBe("DELETE");
  });

  it("addToPlaylist POSTs the video id", async () => {
    await api.addToPlaylist("p1", "v1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/playlists/p1/videos");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ video_id: "v1" });
  });

  it("removeFromPlaylist DELETEs the item", async () => {
    await api.removeFromPlaylist("p1", "v1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/playlists/p1/videos/v1");
    expect(init.method).toBe("DELETE");
  });

  it("movePlaylistItem POSTs the anchor the video should follow", async () => {
    await api.movePlaylistItem("p1", "v2", "v1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/playlists/p1/videos/v2/move");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ after_video_id: "v1" });
  });

  it("movePlaylistItem sends a null anchor to move a video to the front", async () => {
    await api.movePlaylistItem("p1", "v2", null);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ after_video_id: null });
  });

  it("getMyChannels targets the channels endpoint", async () => {
    await api.getMyChannels();
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/me/channels");
  });

  it("getMyQuota targets the quota endpoint", async () => {
    await api.getMyQuota();
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/me/quota");
  });

  it("createChannel POSTs the body to /channels", async () => {
    await api.createChannel({ handle: "ada_makes", display_name: "Ada Makes" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/channels");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ handle: "ada_makes", display_name: "Ada Makes" });
  });

  it("updateChannel PATCHes the name/description to the channel endpoint", async () => {
    await api.updateChannel("ada_makes", { display_name: "Ada Builds", description: "Now with more." });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/channels/ada_makes");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body as string)).toEqual({
      display_name: "Ada Builds",
      description: "Now with more.",
    });
  });

  it("deleteChannel DELETEs the channel by handle", async () => {
    await api.deleteChannel("ada_makes");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/channels/ada_makes");
    expect(init.method).toBe("DELETE");
  });

  it("getMyStats targets the account stats endpoint", async () => {
    await api.getMyStats();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/me/stats");
    expect(init.method ?? "GET").toBe("GET");
  });

  it("listChannelMembers GETs the channel's members with the handle encoded", async () => {
    await api.listChannelMembers("ada makes");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/channels/ada%20makes/members");
    expect(init.method ?? "GET").toBe("GET");
  });

  it("addChannelMember POSTs the target handle + role to the members endpoint", async () => {
    await api.addChannelMember("ada_makes", { handle: "bob", role: "editor" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/channels/ada_makes/members");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ handle: "bob", role: "editor" });
  });

  it("removeChannelMember DELETEs the member by channel handle + user id", async () => {
    await api.removeChannelMember("ada_makes", "u 1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/channels/ada_makes/members/u%201");
    expect(init.method).toBe("DELETE");
  });

  it("listChannelSyncs GETs the caller's channel-syncs", async () => {
    await api.listChannelSyncs();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/channel-syncs");
    expect(init.method ?? "GET").toBe("GET");
  });

  it("createChannelSync POSTs the channel id + external URL", async () => {
    await api.createChannelSync({
      channel_id: "c1",
      external_channel_url: "https://www.youtube.com/@example",
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/channel-syncs");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      channel_id: "c1",
      external_channel_url: "https://www.youtube.com/@example",
    });
  });

  it("deleteChannelSync DELETEs the sync by id (encoded)", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await api.deleteChannelSync("s 1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/channel-syncs/s%201");
    expect(init.method).toBe("DELETE");
  });

  it("syncChannelNow POSTs to the sync's sync-now endpoint (202)", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 202 }));
    await api.syncChannelNow("s1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/channel-syncs/s1/sync-now");
    expect(init.method).toBe("POST");
  });

  it("listMyDonationAddresses targets the caller's donation-addresses endpoint", async () => {
    await api.listMyDonationAddresses();
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/me/donation-addresses");
  });

  it("addDonationAddress POSTs the body to the donation-addresses endpoint", async () => {
    await api.addDonationAddress({
      network: "ethereum",
      address: "0x52908400098527886E0F7030069857D2E4169EE7",
      label: "Tips",
      channel_id: "c1",
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/me/donation-addresses");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      network: "ethereum",
      address: "0x52908400098527886E0F7030069857D2E4169EE7",
      label: "Tips",
      channel_id: "c1",
    });
  });

  it("deleteDonationAddress DELETEs the address by id (encoded)", async () => {
    await api.deleteDonationAddress("d 1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/me/donation-addresses/d%201");
    expect(init.method).toBe("DELETE");
  });

  it("challengeDonationAddress POSTs to the address's challenge endpoint", async () => {
    await api.challengeDonationAddress("d1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/me/donation-addresses/d1/challenge");
    expect(init.method).toBe("POST");
  });

  it("verifyDonationAddress POSTs the signature to the verify endpoint", async () => {
    await api.verifyDonationAddress("d1", { signature: "0xsig" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/me/donation-addresses/d1/verify");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ signature: "0xsig" });
  });

  it("listUserDonationAddresses targets the public user donation-addresses endpoint", async () => {
    await api.listUserDonationAddresses("u1");
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/users/u1/donation-addresses");
  });

  it("listChannelDonationAddresses targets the public channel donation-addresses endpoint", async () => {
    await api.listChannelDonationAddresses("ada_makes");
    expect(calledUrl()).toBe(
      "http://localhost:8080/api/v1/channels/ada_makes/donation-addresses",
    );
  });

  it("createVideoDraft POSTs to the channel's videos endpoint", async () => {
    await api.createVideoDraft("ada_makes", { title: "Hi", privacy: "public" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/channels/ada_makes/videos");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ title: "Hi", privacy: "public" });
  });

  it("getVideoComments targets a video's comments with pagination", async () => {
    await api.getVideoComments("v1", { limit: 100 });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/videos/v1/comments?limit=100");
  });

  it("postComment POSTs the body to a video's comments (no parent_id for a top-level comment)", async () => {
    await api.postComment("v1", "great video");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/videos/v1/comments");
    expect(init.method).toBe("POST");
    const parsed = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(parsed).toEqual({ body: "great video" });
    // A top-level comment must not send a parent_id key at all.
    expect(parsed).not.toHaveProperty("parent_id");
  });

  it("postComment sends parent_id when replying to another comment", async () => {
    await api.postComment("v1", "nice point", "c1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/videos/v1/comments");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ body: "nice point", parent_id: "c1" });
  });

  it("postComment percent-encodes the video id in the path", async () => {
    await api.postComment("v/1", "hi", "c 1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/videos/v%2F1/comments");
    expect(JSON.parse(init.body as string)).toEqual({ body: "hi", parent_id: "c 1" });
  });

  it("pinComment PUTs to a comment's pin endpoint", async () => {
    await api.pinComment("c1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/comments/c1/pin");
    expect(init.method).toBe("PUT");
  });

  it("unpinComment DELETEs a comment's pin endpoint (encoding the id)", async () => {
    await api.unpinComment("c/1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/comments/c%2F1/pin");
    expect(init.method).toBe("DELETE");
  });

  it("heartComment PUTs to a comment's heart endpoint", async () => {
    await api.heartComment("c1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/comments/c1/heart");
    expect(init.method).toBe("PUT");
  });

  it("unheartComment DELETEs a comment's heart endpoint (encoding the id)", async () => {
    await api.unheartComment("c/1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/comments/c%2F1/heart");
    expect(init.method).toBe("DELETE");
  });

  it("approveComment POSTs the reviewed version to the video-scoped approve endpoint", async () => {
    await api.approveComment("v/1", "c 1", "2026-10-12T10:00:00.123456Z");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/videos/v%2F1/comments/c%201/approve");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ updated_at: "2026-10-12T10:00:00.123456Z" });
  });

  it("listManagedComments targets the review queue with the held filter and paging", async () => {
    await api.listManagedComments({ held: true, limit: 10, offset: 20 });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/me/videos/comments?held=true&limit=10&offset=20");
  });

  it("listManagedComments omits held when the caller wants every comment", async () => {
    await api.listManagedComments({ limit: 10 });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/me/videos/comments?limit=10");
  });

  it("reportVideo POSTs the reason to the video report endpoint", async () => {
    await api.reportVideo("v1", "spam");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/videos/v1/report");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ reason: "spam" });
  });

  it("reportVideo sends predefined reasons and the time range when given", async () => {
    await api.reportVideo("v1", "spam", { reasons: ["captions"], start_seconds: 5, end_seconds: 9 });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      reason: "spam",
      reasons: ["captions"],
      start_seconds: 5,
      end_seconds: 9,
    });
  });

  it("getReports passes the reason filter", async () => {
    await api.getReports({ status: "open", reason: "privacy" });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/admin/reports?status=open&reason=privacy");
  });

  it("sends the chosen categories with every kind of report", async () => {
    fetchMock.mockImplementation(async () => new Response(null, { status: 204 }));
    await api.reportComment("x", "bad", ["spamOrMisleading"]);
    await api.reportAccount("x", "bad", ["spamOrMisleading"]);
    await api.reportMessage("x", "bad", ["spamOrMisleading"]);
    expect(fetchMock.mock.calls.map(([, init]) => JSON.parse((init as RequestInit).body as string))).toEqual(
      Array(3).fill({ reason: "bad", reasons: ["spamOrMisleading"] }),
    );
  });

  it("reportComment POSTs the reason to the comment report endpoint", async () => {
    await api.reportComment("c1", "abuse");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/comments/c1/report");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ reason: "abuse" });
  });

  it("reportAccount POSTs the reason to the user report endpoint", async () => {
    await api.reportAccount("u1", "impersonation");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/users/u1/report");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ reason: "impersonation" });
  });

  it("updateVideo PATCHes the metadata to the video endpoint", async () => {
    await api.updateVideo("v1", { title: "New title", privacy: "unlisted" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/videos/v1");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body as string)).toEqual({ title: "New title", privacy: "unlisted" });
  });

  it("listMyVideos sends only the filters that are set, plus the page window", async () => {
    await api.listMyVideos({ q: "holiday", privacy: "internal", channel_id: "c1", limit: 20, offset: 40 });
    const url = new URL(calledUrl());
    expect(url.pathname).toBe("/api/v1/me/videos");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      q: "holiday",
      privacy: "internal",
      channel_id: "c1",
      limit: "20",
      offset: "40",
    });
  });

  it("bulkMyVideos POSTs the action to /me/videos/bulk", async () => {
    await api.bulkMyVideos({ video_ids: ["a", "b"], action: "set_privacy", privacy: "private" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/me/videos/bulk");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      video_ids: ["a", "b"],
      action: "set_privacy",
      privacy: "private",
    });
  });

  it("deleteVideo DELETEs the video", async () => {
    await api.deleteVideo("v1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/videos/v1");
    expect(init.method).toBe("DELETE");
  });

  it("createLiveStream POSTs the metadata to the channel live endpoint", async () => {
    await api.createLiveStream("ada", {
      title: "Show",
      permanent: true,
      privacy: "public",
      replay_enabled: false,
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/channels/ada/live");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      title: "Show",
      permanent: true,
      privacy: "public",
      replay_enabled: false,
    });
  });

  it("getLiveStreams targets the channel live list", async () => {
    await api.getLiveStreams("ada");
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/channels/ada/live");
  });

  it("regenerateLiveStreamKey POSTs to the key endpoint", async () => {
    await api.regenerateLiveStreamKey("s1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/live/s1/key");
    expect(init.method).toBe("POST");
  });

  it("deleteLiveStream DELETEs the live stream", async () => {
    await api.deleteLiveStream("s1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/live/s1");
    expect(init.method).toBe("DELETE");
  });

  it("getLiveStream targets the single live-stream endpoint", async () => {
    await api.getLiveStream("s1");
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/live/s1");
  });

  it("listUpcomingLiveStreams targets /live/upcoming with the channel filter", async () => {
    await api.listUpcomingLiveStreams({ channel: "ada", limit: 1 });
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/live/upcoming?limit=1&channel=ada");
  });

  it("updateLiveStream PATCHes the metadata (incl. replay_enabled)", async () => {
    await api.updateLiveStream("s1", {
      title: "Show",
      replay_enabled: true,
      privacy: "public",
      permanent: false,
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/live/s1");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body as string)).toEqual({
      title: "Show",
      replay_enabled: true,
      privacy: "public",
      permanent: false,
    });
  });

  it("importVideoFile POSTs the url + default resolver to the import endpoint (async job)", async () => {
    await api.importVideoFile("v1", "https://example.com/clip.mp4");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/videos/v1/import");
    expect(init.method).toBe("POST");
    // The UI never guesses the fetch mechanism — it always sends resolver "auto".
    expect(JSON.parse(init.body as string)).toEqual({
      url: "https://example.com/clip.mp4",
      resolver: "auto",
    });
  });

  it("getVideoImport GETs the import status endpoint", async () => {
    await api.getVideoImport("v1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/videos/v1/import");
    expect(init.method ?? "GET").toBe("GET");
  });

  it("createUploadSession POSTs the size/filename to the upload-session endpoint", async () => {
    await api.createUploadSession("v1", { size: 1024, filename: "clip.mp4" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/videos/v1/upload-session");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ size: 1024, filename: "clip.mp4" });
  });

  it("getUploadSession GETs the resume-status endpoint", async () => {
    await api.getUploadSession("up1");
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/uploads/up1");
  });

  it("cancelUploadSession DELETEs the session endpoint", async () => {
    await api.cancelUploadSession("up1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/uploads/up1");
    expect(init.method).toBe("DELETE");
  });

  it("completeUploadSession POSTs the complete endpoint", async () => {
    await api.completeUploadSession("up1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/uploads/up1/complete");
    expect(init.method).toBe("POST");
  });

  it("setPlaylistThumbnail POSTs multipart to the playlist thumbnail endpoint", async () => {
    const file = new File(["img"], "cover.png", { type: "image/png" });
    await api.setPlaylistThumbnail("p1", file);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit & { headers: Record<string, string> }];
    expect(url).toBe("http://localhost:8080/api/v1/playlists/p1/thumbnail");
    expect(init.method).toBe("POST");
    expect((init.body as FormData).get("file")).toBeInstanceOf(File);
    expect(init.headers["content-type"]).toBeUndefined();
  });

  it("deletePlaylistThumbnail DELETEs the playlist thumbnail endpoint", async () => {
    await api.deletePlaylistThumbnail("p1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/playlists/p1/thumbnail");
    expect(init.method).toBe("DELETE");
  });

  it("setVideoThumbnail POSTs multipart to the thumbnail endpoint", async () => {
    const file = new File(["img"], "poster.png", { type: "image/png" });
    await api.setVideoThumbnail("v1", file);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit & { headers: Record<string, string> }];
    expect(url).toBe("http://localhost:8080/api/v1/videos/v1/thumbnail");
    expect(init.method).toBe("POST");
    expect(init.body).toBeInstanceOf(FormData);
    expect((init.body as FormData).get("file")).toBeInstanceOf(File);
    expect(init.headers["content-type"]).toBeUndefined();
  });

  it("setVideoThumbnailFrame POSTs JSON {at_seconds} to the thumbnail endpoint", async () => {
    await api.setVideoThumbnailFrame("v1", 12.5);
    const [url, init] = fetchMock.mock.calls[0] as [
      string,
      RequestInit & { headers: Record<string, string> },
    ];
    expect(url).toBe("http://localhost:8080/api/v1/videos/v1/thumbnail");
    expect(init.method).toBe("POST");
    expect(init.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(init.body as string)).toEqual({ at_seconds: 12.5 });
  });

  it("setMyAvatar POSTs multipart to the account avatar endpoint", async () => {
    const file = new File(["img"], "face.png", { type: "image/png" });
    await api.setMyAvatar(file);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit & { headers: Record<string, string> }];
    expect(url).toBe("http://localhost:8080/api/v1/me/avatar");
    expect(init.method).toBe("POST");
    expect(init.body).toBeInstanceOf(FormData);
    expect((init.body as FormData).get("file")).toBeInstanceOf(File);
    expect(init.headers["content-type"]).toBeUndefined();
  });

  it("deleteMyAvatar DELETEs the account avatar endpoint", async () => {
    await api.deleteMyAvatar();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/me/avatar");
    expect(init.method).toBe("DELETE");
  });

  it("setMyBanner POSTs multipart to the account banner endpoint", async () => {
    const file = new File(["img"], "wide.png", { type: "image/png" });
    await api.setMyBanner(file);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/me/banner");
    expect(init.method).toBe("POST");
    expect((init.body as FormData).get("file")).toBeInstanceOf(File);
  });

  it("deleteMyBanner DELETEs the account banner endpoint", async () => {
    await api.deleteMyBanner();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/me/banner");
    expect(init.method).toBe("DELETE");
  });

  it("setChannelAvatar POSTs multipart with the handle encoded", async () => {
    const file = new File(["img"], "face.png", { type: "image/png" });
    await api.setChannelAvatar("ada makes", file);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/channels/ada%20makes/avatar");
    expect(init.method).toBe("POST");
    expect((init.body as FormData).get("file")).toBeInstanceOf(File);
  });

  it("deleteChannelAvatar DELETEs the channel avatar endpoint", async () => {
    await api.deleteChannelAvatar("ada_makes");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/channels/ada_makes/avatar");
    expect(init.method).toBe("DELETE");
  });

  it("setChannelBanner POSTs multipart to the channel banner endpoint", async () => {
    const file = new File(["img"], "wide.png", { type: "image/png" });
    await api.setChannelBanner("ada_makes", file);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/channels/ada_makes/banner");
    expect(init.method).toBe("POST");
    expect((init.body as FormData).get("file")).toBeInstanceOf(File);
  });

  it("deleteChannelBanner DELETEs the channel banner endpoint", async () => {
    await api.deleteChannelBanner("ada_makes");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/channels/ada_makes/banner");
    expect(init.method).toBe("DELETE");
  });

  it("profile-image URL helpers build the public serve URLs", () => {
    expect(userAvatarUrl("u1")).toBe("http://localhost:8080/api/v1/users/u1/avatar");
    expect(userBannerUrl("u1")).toBe("http://localhost:8080/api/v1/users/u1/banner");
    expect(channelAvatarUrl("ada makes")).toBe(
      "http://localhost:8080/api/v1/channels/ada%20makes/avatar",
    );
    expect(channelBannerUrl("ada_makes")).toBe(
      "http://localhost:8080/api/v1/channels/ada_makes/banner",
    );
  });

  it("getReports defaults to all reports (no status filter)", async () => {
    await api.getReports();
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/admin/reports");
  });

  it("getReports passes the three-way status through verbatim", async () => {
    await api.getReports({ status: "open", limit: 100 });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/admin/reports?status=open&limit=100");
  });

  it("getReports can ask for the resolved half, which used to mean everything", async () => {
    await api.getReports({ status: "resolved" });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/admin/reports?status=resolved");
  });

  it("getReport reads one report by id", async () => {
    await api.getReport("r1");
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/admin/reports/r1");
  });

  it("resolveReport POSTs the status + note to the resolve endpoint", async () => {
    await api.resolveReport("r1", { status: "accepted", note: "spam" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/reports/r1/resolve");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ status: "accepted", note: "spam" });
  });

  it("getAdminStats targets the instance-overview stats endpoint", async () => {
    await api.getAdminStats();
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/admin/stats");
  });

  it("getAdminUsers sends search and account filters together", async () => {
    await api.getAdminUsers({ q: "ada", filter: "staff", limit: 100 });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/admin/users?q=ada&filter=staff&limit=100");
  });

  it("getAdminUsers omits q when not provided", async () => {
    await api.getAdminUsers();
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/admin/users");
  });

  it("getRegistrationRequests targets the queue with the pending filter", async () => {
    await api.getRegistrationRequests({ status: "pending", limit: 100 });
    expect(calledUrl()).toBe(
      "http://localhost:8080/api/v1/admin/registration-requests?status=pending&limit=100",
    );
  });

  it("getRegistrationRequests omits the status filter when not provided", async () => {
    await api.getRegistrationRequests();
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/admin/registration-requests");
  });

  it("approveRegistrationRequest POSTs to the approve endpoint", async () => {
    await api.approveRegistrationRequest("r1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/registration-requests/r1/approve");
    expect(init.method).toBe("POST");
  });

  it("rejectRegistrationRequest POSTs the optional note to the reject endpoint", async () => {
    await api.rejectRegistrationRequest("r1", { note: "spam signup" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/registration-requests/r1/reject");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ note: "spam signup" });
  });

  it("rejectRegistrationRequest sends an empty body when no note is given", async () => {
    await api.rejectRegistrationRequest("r1");
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({});
  });

  it("getAuditLog targets the audit-log endpoint with the action filter", async () => {
    await api.getAuditLog({ action: "auth.login", limit: 100 });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/admin/audit-log?action=auth.login&limit=100");
  });

  it("getAuditLog omits the action filter when not provided", async () => {
    await api.getAuditLog();
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/admin/audit-log");
  });

  it("getSystemStatus targets the admin system endpoint", async () => {
    await api.getSystemStatus();
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/admin/system");
  });

  it("getStorageMigrations targets the campaign list", async () => {
    await api.getStorageMigrations();
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/admin/storage/migrations");
  });

  it("getStorageMigration targets one campaign by id", async () => {
    await api.getStorageMigration("11111111-1111-1111-1111-111111111111");
    expect(calledUrl()).toBe(
      "http://localhost:8080/api/v1/admin/storage/migrations/11111111-1111-1111-1111-111111111111",
    );
  });

  // The rest of the migration verbs (A34: the surface was start, cancel and a
  // read-only list, so both writes were API-only on the most destructive thing
  // an instance does to itself).
  const CAMPAIGN = "11111111-1111-1111-1111-111111111111";
  const BASE = `http://localhost:8080/api/v1/admin/storage/migrations/${CAMPAIGN}`;

  it("previewStorageMigration POSTs dry_run and creates nothing", async () => {
    await api.previewStorageMigration();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/storage/migrations");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ dry_run: true });
  });

  it("startStorageMigration POSTs with no dry_run", async () => {
    await api.startStorageMigration();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/storage/migrations");
    expect(init.method).toBe("POST");
    expect(init.body).toBeUndefined();
  });

  it.each([
    ["pause", (id: string) => api.pauseStorageMigration(id)],
    ["resume", (id: string) => api.resumeStorageMigration(id)],
    ["switch", (id: string) => api.switchStorageMigrationAuthority(id)],
    ["release", (id: string) => api.releaseStorageMigrationSource(id)],
  ])("%s POSTs to its own control", async (path, call) => {
    await call(CAMPAIGN);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${BASE}/${path}`);
    expect(init.method).toBe("POST");
  });

  it("abortStorageMigration sends the clean-up flag and the typed confirmation", async () => {
    await api.abortStorageMigration(CAMPAIGN, {
      cleanDestination: true,
      confirm: "PURGE",
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${BASE}/abort`);
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      clean_destination: true,
      confirm: "PURGE",
    });
  });

  it("a plain abort never asks for the destination to be cleared", async () => {
    await api.abortStorageMigration(CAMPAIGN);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      clean_destination: false,
      confirm: "",
    });
  });

  it("updateAdminUser PATCHes the role / active flag", async () => {
    await api.updateAdminUser("u1", { role: "moderator", is_active: false });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/users/u1");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body as string)).toEqual({ role: "moderator", is_active: false });
  });

  it("deleteAdminUser DELETEs the user by id (no body — no password confirm)", async () => {
    await api.deleteAdminUser("u2");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/users/u2");
    expect(init.method).toBe("DELETE");
    expect(init.body).toBeUndefined();
  });

  it("getBlockedVideos targets the block-list endpoint with pagination", async () => {
    await api.getBlockedVideos({ limit: 100 });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/admin/videos/blocked?limit=100");
  });

  it("unblockVideo DELETEs the block for the video", async () => {
    await api.unblockVideo("v1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/videos/v1/block");
    expect(init.method).toBe("DELETE");
  });

  it("blockVideo POSTs the block with the reason", async () => {
    await api.blockVideo("v1", { reason: "copyright" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/videos/v1/block");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ reason: "copyright" });
  });

  it("muteAccount POSTs to the mute endpoint for the user", async () => {
    await api.muteAccount("u2");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/me/mutes/accounts/u2");
    expect(init.method).toBe("POST");
  });

  it("unmuteAccount DELETEs the mute for the user", async () => {
    await api.unmuteAccount("u2");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/me/mutes/accounts/u2");
    expect(init.method).toBe("DELETE");
  });

  it("getMutedAccounts targets the mutes endpoint with pagination", async () => {
    await api.getMutedAccounts({ limit: 100 });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/me/mutes/accounts?limit=100");
  });

  it("getVideoOwnershipChanges pages the caller's incoming ownership requests", async () => {
    await api.getVideoOwnershipChanges({ limit: 20, offset: 20 });
    expect(calledUrl()).toBe(
      "http://localhost:8080/api/v1/me/video-ownership-changes?limit=20&offset=20",
    );
  });

  it("giveVideoOwnership POSTs the recipient's username", async () => {
    await api.giveVideoOwnership("v1", "bob");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/videos/v1/give-ownership");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ username: "bob" });
  });

  it("cancelVideoOwnership DELETEs the caller's pending offer", async () => {
    await api.cancelVideoOwnership("v1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/videos/v1/give-ownership");
    expect(init.method).toBe("DELETE");
  });

  it("acceptVideoOwnershipChange POSTs the chosen channel", async () => {
    await api.acceptVideoOwnershipChange("oc1", "c2");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/me/video-ownership-changes/oc1/accept");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ channel_id: "c2" });
  });

  it("refuseVideoOwnershipChange POSTs to the refuse route", async () => {
    await api.refuseVideoOwnershipChange("oc1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/me/video-ownership-changes/oc1/refuse");
    expect(init.method).toBe("POST");
  });

  it("startConversation POSTs the recipient id to the conversations endpoint", async () => {
    await api.startConversation("u2");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/conversations");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ recipient_id: "u2" });
  });

  it("getConversations targets the inbox endpoint with pagination", async () => {
    await api.getConversations({ limit: 20 });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/me/conversations?limit=20");
  });

  it("startConversation names several people by id and by username, with an optional title, to make a group", async () => {
    await api.startConversation({ recipientIds: ["u2", "u3"], recipientUsernames: ["dee"], title: "Launch crew" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/conversations");
    expect(JSON.parse(init.body as string)).toEqual({
      recipient_ids: ["u2", "u3"], recipient_usernames: ["dee"], title: "Launch crew",
    });
  });

  it.each([
    [{ userId: "u4" }, { user_id: "u4" }],
    [{ username: "cy" }, { username: "cy" }],
  ])("addConversationMember POSTs exactly one of user_id or username: %o", async (who, body) => {
    await api.addConversationMember("g1", who);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/conversations/g1/members");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual(body);
  });

  it("removeConversationMember DELETEs one member of a group, the caller's own id to leave", async () => {
    await api.removeConversationMember("g1", "u 2");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/conversations/g1/members/u%202");
    expect(init.method).toBe("DELETE");
  });

  it("muteConversation PUTs the caller's own mute setting", async () => {
    await api.muteConversation("g1", false);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/conversations/g1/mute");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body as string)).toEqual({ muted: false });
  });

  it("getConversations asks for group conversations only when told to", async () => {
    await api.getConversations({ limit: 20, includeGroups: true });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/me/conversations?include_groups=true&limit=20");
  });

  it("sendMessage POSTs the body to a conversation's messages", async () => {
    await api.sendMessage("c1", "hi");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/conversations/c1/messages");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ body: "hi" });
  });

  it("startConversation adds encrypted:true when starting an encrypted thread", async () => {
    await api.startConversation("u2", { encrypted: true });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/conversations");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ recipient_id: "u2", encrypted: true });
  });

  it("startConversation POSTs recipient_username for the username (compose) form", async () => {
    await api.startConversation({ recipientUsername: "bob" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/conversations");
    expect(init.method).toBe("POST");
    // Exactly one identifier — the username — and no recipient_id key.
    expect(JSON.parse(init.body as string)).toEqual({ recipient_username: "bob" });
  });

  it("startConversation carries encrypted:true in the object (username) form", async () => {
    await api.startConversation({ recipientUsername: "bob", encrypted: true });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      recipient_username: "bob",
      encrypted: true,
    });
  });

  it("getConversationMessages targets a conversation's messages (union endpoint)", async () => {
    await api.getConversationMessages("c1", { limit: 50 });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/conversations/c1/messages?limit=50");
  });

  it("getConversationMessages sends before_id as the keyset cursor, with no offset", async () => {
    await api.getConversationMessages("c1", { limit: 100, before_id: "m9" });
    // No `offset` may ride along: the backend 422s on before_id + offset, and it
    // checks for the param's PRESENCE, so even offset=0 would be rejected.
    expect(calledUrl()).toBe(
      "http://localhost:8080/api/v1/conversations/c1/messages?limit=100&before_id=m9",
    );
  });

  it("sendEncryptedMessage POSTs the envelopes + timer to the messages endpoint", async () => {
    await api.sendEncryptedMessage("c1", {
      sender_device_id: "d1",
      envelopes: [{ recipient_device_id: "d2", message_type: 0, ciphertext: "xx" }],
      expires_in_seconds: 3600,
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/conversations/c1/messages");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      sender_device_id: "d1",
      envelopes: [{ recipient_device_id: "d2", message_type: 0, ciphertext: "xx" }],
      expires_in_seconds: 3600,
    });
  });

  it("sendMessage includes attachment_ids when attachments are attached", async () => {
    await api.sendMessage("c1", "hi", ["a1", "a2"]);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/conversations/c1/messages");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ body: "hi", attachment_ids: ["a1", "a2"] });
  });

  it("sendMessage omits an empty body when sending attachments only", async () => {
    await api.sendMessage("c1", "", ["a1"]);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ attachment_ids: ["a1"] });
  });

  it("uploadDMAttachment POSTs multipart to the conversation attachments endpoint", async () => {
    const file = new File(["bytes"], "photo.png", { type: "image/png" });
    await api.uploadDMAttachment("c1", file);
    const [url, init] = fetchMock.mock.calls[0] as [
      string,
      RequestInit & { headers: Record<string, string> },
    ];
    expect(url).toBe("http://localhost:8080/api/v1/conversations/c1/attachments");
    expect(init.method).toBe("POST");
    expect(init.body).toBeInstanceOf(FormData);
    expect((init.body as FormData).get("file")).toBeInstanceOf(File);
    expect(init.headers["content-type"]).toBeUndefined();
  });

  it("fetchAttachment GETs the participant-gated attachment bytes", async () => {
    fetchMock.mockResolvedValueOnce(new Response("bytes", { status: 200 }));
    const blob = await api.fetchAttachment("a1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/attachments/a1");
    expect(init.method ?? "GET").toBe("GET");
    expect(blob).toBeInstanceOf(Blob);
  });

  it("markConversationRead POSTs without a body for the newest-message watermark", async () => {
    await api.markConversationRead("c1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/conversations/c1/read");
    expect(init.method).toBe("POST");
    expect(init.body).toBeUndefined();
  });

  it("markConversationRead pins the watermark to a message id when given", async () => {
    await api.markConversationRead("c1", "m9");
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ message_id: "m9" });
  });

  it("deleteMessage DELETEs the message endpoint", async () => {
    await api.deleteMessage("m1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/messages/m1");
    expect(init.method).toBe("DELETE");
  });

  it("reportMessage POSTs the reason to the message report endpoint", async () => {
    await api.reportMessage("m1", "abuse");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/messages/m1/report");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ reason: "abuse" });
  });

  it("requests encrypted recovery items only through the authenticated endpoint", async () => {
    const payload = { action: "read" as const, offset: 50 };
    fetchMock.mockResolvedValueOnce(Response.json({ public_key: "", items: [] }));
    expect((await api.messageRecovery(payload)).items).toEqual([]);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/e2ee/recovery");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual(payload);
  });

  it("polls for same-account history and posts encrypted replies on a separate endpoint", async () => {
    const poll = { device_id: "new", request: "signed-request" };
    const reply = { device_id: "old", request: poll.request, target_device_id: "new", ciphertext: "sealed" };
    for (const payload of [poll, reply]) {
      fetchMock.mockResolvedValueOnce(Response.json({ pending: [] }));
      expect(await api.syncHistory(payload)).toEqual({ pending: [] });
      const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
      expect(url).toBe("http://localhost:8080/api/v1/e2ee/history-sync");
      expect(init.method).toBe("POST");
      expect(JSON.parse(init.body as string)).toEqual(payload);
    }
  });

  it("sends only the encrypted snapshot and verifier to the history relay", async () => {
    const payload = { device_id: "old", verifier: "a".repeat(64), ciphertext: "sealed" };
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await api.createHistoryTransfer(payload);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/e2ee/history-transfers");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual(payload);
  });

  it("claims the snapshot without putting the verifier in the URL", async () => {
    const payload = { device_id: "new", verifier: "a".repeat(64) };
    const result = { source_device_id: "old", ciphertext: "sealed" };
    fetchMock.mockResolvedValueOnce(Response.json(result));
    expect(await api.claimHistoryTransfer(payload)).toEqual(result);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/e2ee/history-transfers/claim");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual(payload);
  });

  it("registerE2EEDevice POSTs the public keys to the devices endpoint", async () => {
    await api.registerE2EEDevice({ device_name: "Laptop", identity_key: "ik", signing_key: "sk" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/e2ee/devices");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      device_name: "Laptop",
      identity_key: "ik",
      signing_key: "sk",
    });
  });

  it("listMyE2EEDevices targets the devices probe endpoint", async () => {
    await api.listMyE2EEDevices();
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/e2ee/devices");
  });

  it("deleteE2EEDevice DELETEs the device by id", async () => {
    await api.deleteE2EEDevice("d1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/e2ee/devices/d1");
    expect(init.method).toBe("DELETE");
  });

  it("uploadE2EEOneTimeKeys POSTs the key batch", async () => {
    await api.uploadE2EEOneTimeKeys("d1", [{ key_id: "k1", key: "otk1" }]);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/e2ee/devices/d1/one-time-keys");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      one_time_keys: [{ key_id: "k1", key: "otk1" }],
    });
  });

  it("countE2EEOneTimeKeys GETs the unclaimed count", async () => {
    await api.countE2EEOneTimeKeys("d1");
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/e2ee/devices/d1/one-time-keys/count");
  });

  it("listUserE2EEDevices targets a peer's public devices", async () => {
    await api.listUserE2EEDevices("u2");
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/users/u2/e2ee/devices");
  });

  it("claimE2EEOneTimeKeys POSTs to the user's claim endpoint", async () => {
    await api.claimE2EEOneTimeKeys("u2");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/users/u2/e2ee/claim");
    expect(init.method).toBe("POST");
  });

  it("blockUser POSTs to the blocks endpoint for the user", async () => {
    await api.blockUser("u2");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/me/blocks/u2");
    expect(init.method).toBe("POST");
  });

  it("unblockUser DELETEs the block for the user", async () => {
    await api.unblockUser("u2");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/me/blocks/u2");
    expect(init.method).toBe("DELETE");
  });

  it("getBlockedUsers targets the blocks endpoint with pagination", async () => {
    await api.getBlockedUsers({ limit: 100 });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/me/blocks?limit=100");
  });

  it("getAdminVideos targets the admin videos overview with the q filter", async () => {
    await api.getAdminVideos({ q: "cat", limit: 100 });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/admin/videos?q=cat&limit=100");
  });

  it("getAdminVideos omits q when not provided", async () => {
    await api.getAdminVideos();
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/admin/videos");
  });

  it("getAdminVideos comma-joins the repeatable state/privacy filters", async () => {
    await api.getAdminVideos({ state: ["processing", "transcoding"], privacy: ["private"] });
    expect(calledUrl()).toBe(
      "http://localhost:8080/api/v1/admin/videos?state=processing%2Ctranscoding&privacy=private",
    );
  });

  it("getAdminVideos drops an empty state/privacy selection rather than sending a blank", async () => {
    await api.getAdminVideos({ state: [], privacy: [] });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/admin/videos");
  });

  it("getAdminVideos sends has_* as tri-state: false is a filter, undefined is not", async () => {
    await api.getAdminVideos({ hasHls: false, hasOriginal: true, hasWebFiles: undefined });
    expect(calledUrl()).toBe(
      "http://localhost:8080/api/v1/admin/videos?has_original=true&has_hls=false",
    );
  });

  it("getAdminVideos passes sort, scope, channel and the publish window", async () => {
    await api.getAdminVideos({
      sort: "-views",
      scope: "local",
      channel: "ada",
      publishedAfter: "2026-01-01T00:00:00.000Z",
      publishedBefore: "2026-02-01T00:00:00.000Z",
    });
    const url = new URL(calledUrl());
    expect(Object.fromEntries(url.searchParams)).toEqual({
      sort: "-views",
      scope: "local",
      channel: "ada",
      published_after: "2026-01-01T00:00:00.000Z",
      published_before: "2026-02-01T00:00:00.000Z",
    });
  });

  it("loads the owner’s channels for a local video through the staff route", async () => {
    await api.getVideoMoveTargets("v 1");
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/admin/videos/v%201/move-targets");
  });

  it("looks up another local user's channels for a direct move", async () => {
    await api.getVideoMoveTargets("v 1", undefined, "alex");
    expect(calledUrl()).toContain("/api/v1/admin/videos/v%201/move-targets?username=alex");
  });

  it("sends the selected recipient, source and destination to the staff move route", async () => {
    const move = { username: "alex", from_channel_id: "before", channel_id: "after" };
    await api.moveVideoDirectly("v 1", move);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/videos/v%201/move");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual(move);
  });

  it("runVideoTranscoding POSTs the selected recovery target", async () => {
    await api.runVideoTranscoding("v 1", "web_video");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/videos/v%201/transcoding");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ type: "web_video" });
  });

  it("getAdminComments targets the admin comments overview with the q filter", async () => {
    await api.getAdminComments({ q: "spam", limit: 100 });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/admin/comments?q=spam&limit=100");
  });

  it("getAdminComments forwards the auto_tag filter", async () => {
    await api.getAdminComments({ auto_tag: "external-link", limit: 10 });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/admin/comments?auto_tag=external-link&limit=10");
  });

  it("bulkRemoveAdminComments POSTs the account to the bulk-remove endpoint", async () => {
    await api.bulkRemoveAdminComments("spammer");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/comments/bulk-remove");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ account: "spammer" });
  });

  it("getCaptions targets the video captions endpoint", async () => {
    await api.getCaptions("v1");
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/videos/v1/captions");
  });

  it("uploadCaption POSTs multipart with language + file", async () => {
    const file = new File(["WEBVTT"], "cap.vtt", { type: "text/vtt" });
    await api.uploadCaption("v1", { language: "en", label: "English", file });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/videos/v1/captions");
    expect(init.method).toBe("POST");
    const form = init.body as FormData;
    expect(form.get("language")).toBe("en");
    expect(form.get("label")).toBe("English");
    expect(form.get("file")).toBeInstanceOf(File);
  });

  it("deleteCaption DELETEs the language track", async () => {
    await api.deleteCaption("v1", "en");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/videos/v1/captions/en");
    expect(init.method).toBe("DELETE");
  });

  it("downloadCaptionText GETs the WebVTT body with the bearer token, as text", async () => {
    fetchMock.mockResolvedValueOnce(new Response("WEBVTT\n", { status: 200 }));
    await expect(api.downloadCaptionText("v1", "pt-BR")).resolves.toBe("WEBVTT\n");
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/videos/v1/captions/pt-BR");
  });

  it("downloadCaptionText throws an ApiError carrying the status on failure", async () => {
    fetchMock.mockResolvedValueOnce(new Response("", { status: 404 }));
    await expect(api.downloadCaptionText("v1", "en")).rejects.toMatchObject({ status: 404 });
  });

  it("downloadCaptionText retries once with a refreshed token after a 401", async () => {
    setAccessToken("old");
    fetchMock
      .mockResolvedValueOnce(new Response("", { status: 401 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ token: "fresh", user: {} }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(new Response("WEBVTT\n", { status: 200 }));
    await expect(api.downloadCaptionText("v1", "en")).resolves.toBe("WEBVTT\n");
    const last = fetchMock.mock.calls[2] as [string, RequestInit];
    expect((last[1].headers as Record<string, string>).authorization).toBe("Bearer fresh");
    setAccessToken(null);
  });

  it("requestAutoCaption POSTs the auto-caption endpoint with a language hint", async () => {
    await api.requestAutoCaption("v1", { language: "en" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/videos/v1/captions/auto");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ language: "en" });
  });

  it("requestAutoCaption defaults to an empty body when no hint is given", async () => {
    await api.requestAutoCaption("v1");
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({});
  });

  it("getAutoCaption targets the auto-caption status endpoint", async () => {
    await api.getAutoCaption("v1");
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/videos/v1/captions/auto");
  });

  it("getWatchedWords targets the watched-words endpoint with pagination", async () => {
    await api.getWatchedWords({ limit: 100 });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/admin/watched-words?limit=100");
  });

  it("getWatchedWordMatches targets the watched-word-matches endpoint", async () => {
    await api.getWatchedWordMatches({ limit: 100 });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/admin/watched-word-matches?limit=100");
  });

  it("getWatchedWordMatches sends the triage filter to the SERVER", async () => {
    await api.getWatchedWordMatches({ status: "dismissed", limit: 20 });
    expect(calledUrl()).toBe(
      "http://localhost:8080/api/v1/admin/watched-word-matches?status=dismissed&limit=20",
    );
  });

  it("resolveWatchedWordMatch POSTs the outcome + note to the resolve endpoint", async () => {
    await api.resolveWatchedWordMatch("m1", { status: "dismissed", note: "false positive" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/watched-word-matches/m1/resolve");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      status: "dismissed",
      note: "false positive",
    });
  });

  it("addWatchedWord POSTs the word", async () => {
    await api.addWatchedWord("spam");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/watched-words");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ word: "spam" });
  });

  it("deleteWatchedWord DELETEs the word by id", async () => {
    await api.deleteWatchedWord("w1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/watched-words/w1");
    expect(init.method).toBe("DELETE");
  });

  it("watched-word lists: the admin scope and the account scope are distinct URLs", async () => {
    await adminWatchedWordLists.list({ limit: 20 });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/admin/watched-word-lists?limit=20");
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(okJson());
    await myWatchedWordLists.get("l 1");
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/me/watched-word-lists/l%201");
  });

  it("watched-word lists: update PATCHes the replaced words, remove DELETEs", async () => {
    await myWatchedWordLists.update("l1", { action: "hold", words: [] });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/me/watched-word-lists/l1");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body as string)).toEqual({ action: "hold", words: [] });
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    await adminWatchedWordLists.remove("l1");
    expect((fetchMock.mock.calls[0] as [string, RequestInit])[1].method).toBe("DELETE");
  });

  it("getVideoStats targets the video stats endpoint with the id encoded", async () => {
    await api.getVideoStats("v 1");
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/videos/v%201/stats");
  });

  it("getChannelStats targets the channel stats endpoint with the handle encoded", async () => {
    await api.getChannelStats("ada makes");
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/channels/ada%20makes/stats");
  });

  it("getNotificationPrefs targets the notification-prefs endpoint", async () => {
    await api.getNotificationPrefs();
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/me/notification-prefs");
  });

  it("updateNotificationPrefs PATCHes the partial prefs map", async () => {
    await api.updateNotificationPrefs({ follow: false });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/me/notification-prefs");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body as string)).toEqual({ prefs: { follow: false } });
  });

  it("updateNotificationEmailPrefs PATCHes only the partial email map", async () => {
    await api.updateNotificationEmailPrefs({ new_video: true });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/me/notification-prefs");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body as string)).toEqual({ email: { new_video: true } });
  });

  it("getPlayerSettings targets the player-settings endpoint", async () => {
    await api.getPlayerSettings();
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/me/player-settings");
  });

  it("updatePlayerSettings PUTs only the changed field (merge)", async () => {
    await api.updatePlayerSettings({ default_speed: 1.5 });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/me/player-settings");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body as string)).toEqual({ default_speed: 1.5 });
  });

  it("deleteReport DELETEs the report by id", async () => {
    await api.deleteReport("r1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/reports/r1");
    expect(init.method).toBe("DELETE");
  });

  it("getQuarantinedVideos targets the quarantine queue with pagination", async () => {
    await api.getQuarantinedVideos({ limit: 100 });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/admin/videos/quarantined?limit=100");
  });

  it("approveQuarantinedVideo POSTs to the approve endpoint", async () => {
    await api.approveQuarantinedVideo("v1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/videos/v1/approve");
    expect(init.method).toBe("POST");
  });

  it("rejectQuarantinedVideo POSTs the optional reason to the reject endpoint", async () => {
    await api.rejectQuarantinedVideo("v1", { reason: "not allowed here" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/videos/v1/reject");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ reason: "not allowed here" });
  });

  it("rejectQuarantinedVideo defaults to an empty body", async () => {
    await api.rejectQuarantinedVideo("v1");
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({});
  });

  it("getFeed passes scope=all through and omits it when unset", async () => {
    await api.getFeed({ sort: "recent", scope: "all", limit: 20 });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/videos?sort=recent&scope=all&limit=20");
  });

  it("getRemoteVideo targets the remote-video detail with the id encoded", async () => {
    await api.getRemoteVideo("r 1");
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/remote-videos/r%201");
  });

  it("getRemoteVideoComments targets the remote-video comments with pagination", async () => {
    await api.getRemoteVideoComments("r1", { limit: 100 });
    expect(calledUrl()).toBe(
      "http://localhost:8080/api/v1/remote-videos/r1/comments?limit=100",
    );
  });

  it("createRemoteVideoComment POSTs the body to the remote-video comments endpoint", async () => {
    await api.createRemoteVideoComment("r 1", "nice video");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/remote-videos/r%201/comments");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ body: "nice video" });
  });

  it("updateRemoteVideoComment PATCHes the body to the authored-comment endpoint", async () => {
    await api.updateRemoteVideoComment("c 1", "edited");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/remote-video-comments/c%201");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body as string)).toEqual({ body: "edited" });
  });

  it("deleteRemoteVideoComment DELETEs the authored-comment endpoint", async () => {
    await api.deleteRemoteVideoComment("c 1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/remote-video-comments/c%201");
    expect(init.method).toBe("DELETE");
  });

  it("remoteVideoThumbnailUrl builds the cached-poster URL", () => {
    expect(remoteVideoThumbnailUrl("r1")).toBe(
      "http://localhost:8080/api/v1/remote-videos/r1/thumbnail",
    );
  });

  it("reportRemoteVideo POSTs the reason to the remote-video report endpoint", async () => {
    await api.reportRemoteVideo("r1", "stolen content");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/remote-videos/r1/report");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ reason: "stolen content" });
  });

  it("getBlockedRemoteVideos targets the remote block-list with pagination", async () => {
    await api.getBlockedRemoteVideos({ limit: 100 });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/admin/remote-videos/blocked?limit=100");
  });

  it("blockRemoteVideo POSTs the block with the audit reason", async () => {
    await api.blockRemoteVideo("r1", { reason: "reported spam" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/remote-videos/r1/block");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ reason: "reported spam" });
  });

  it("unblockRemoteVideo DELETEs the remote video's block", async () => {
    await api.unblockRemoteVideo("r1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/remote-videos/r1/block");
    expect(init.method).toBe("DELETE");
  });

  it("createRemoteFollow POSTs the handle target", async () => {
    await api.createRemoteFollow({ handle: "films@videos.example" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/me/remote-follows");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ handle: "films@videos.example" });
  });

  it("createRemoteFollow POSTs the actor_url target", async () => {
    await api.createRemoteFollow({ actor_url: "https://videos.example/video-channels/films" });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      actor_url: "https://videos.example/video-channels/films",
    });
  });

  it("listRemoteFollows targets the remote-follows list with pagination", async () => {
    await api.listRemoteFollows({ limit: 100 });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/me/remote-follows?limit=100");
  });

  it("deleteRemoteFollow DELETEs the follow by row id", async () => {
    await api.deleteRemoteFollow("f1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/me/remote-follows/f1");
    expect(init.method).toBe("DELETE");
  });

  it("getATProtoAccount GETs the linked Bluesky status", async () => {
    await api.getATProtoAccount();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/me/atproto");
    // No explicit method => GET.
    expect(init.method ?? "GET").toBe("GET");
  });

  it("linkATProtoAccount PUTs the handle, app password, and auto-post flag", async () => {
    await api.linkATProtoAccount({
      handle: "alice.bsky.social",
      app_password: "xxxx-xxxx-xxxx-xxxx",
      auto_post: true,
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/me/atproto");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body as string)).toEqual({
      handle: "alice.bsky.social",
      app_password: "xxxx-xxxx-xxxx-xxxx",
      auto_post: true,
    });
  });

  it("linkATProtoAccount forwards an optional custom PDS URL", async () => {
    await api.linkATProtoAccount({
      handle: "alice.example",
      app_password: "yyyy-yyyy-yyyy-yyyy",
      pds_url: "https://pds.example",
      auto_post: false,
    });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      handle: "alice.example",
      app_password: "yyyy-yyyy-yyyy-yyyy",
      pds_url: "https://pds.example",
      auto_post: false,
    });
  });

  it("unlinkATProtoAccount DELETEs the Bluesky link", async () => {
    await api.unlinkATProtoAccount();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/me/atproto");
    expect(init.method).toBe("DELETE");
  });

  it("muteInstance POSTs to the instance-mute endpoint with the domain encoded", async () => {
    await api.muteInstance("videos.example:8443");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/me/mutes/instances/videos.example%3A8443");
    expect(init.method).toBe("POST");
  });

  it("unmuteInstance DELETEs the instance mute", async () => {
    await api.unmuteInstance("videos.example");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/me/mutes/instances/videos.example");
    expect(init.method).toBe("DELETE");
  });

  it("getMutedInstances targets the instance-mutes list with pagination", async () => {
    await api.getMutedInstances({ limit: 100 });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/me/mutes/instances?limit=100");
  });

  it("getBlockedInstances targets the admin blocklist with pagination", async () => {
    await api.getBlockedInstances({ limit: 100 });
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/admin/instances/blocked?limit=100");
  });

  it("blockInstance POSTs the domain + reason", async () => {
    await api.blockInstance({ domain: "spam.example", reason: "spam waves" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/instances/blocked");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ domain: "spam.example", reason: "spam waves" });
  });

  it("unblockInstance DELETEs the blocklist entry with the domain encoded", async () => {
    await api.unblockInstance("spam.example:8443");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/instances/blocked/spam.example%3A8443");
    expect(init.method).toBe("DELETE");
  });

  it("blocklist subscription calls hit the admin routes with ids and domains encoded", async () => {
    const base = "http://localhost:8080/api/v1/admin/instances/blocklist-subscriptions";
    fetchMock.mockImplementation(async () => okJson()); // one Response per call: a body is read once
    await api.getBlocklistSubscriptions({ limit: 10 });
    expect(calledUrl()).toBe(`${base}?limit=10`);
    await api.createBlocklistSubscription({ url: "https://l.example/a.csv", format: "mastodon_csv" });
    let [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect([url, init.method]).toEqual([base, "POST"]);
    expect(JSON.parse(init.body as string)).toEqual({ url: "https://l.example/a.csv", format: "mastodon_csv" });
    await api.updateBlocklistSubscription("abc", { enabled: false });
    [url, init] = fetchMock.mock.calls[2] as [string, RequestInit];
    expect([url, init.method]).toEqual([`${base}/abc`, "PATCH"]);
    await api.syncBlocklistSubscription("abc");
    [url, init] = fetchMock.mock.calls[3] as [string, RequestInit];
    expect([url, init.method]).toEqual([`${base}/abc/sync`, "POST"]);
    await api.deleteBlocklistSubscription("abc");
    [url, init] = fetchMock.mock.calls[4] as [string, RequestInit];
    expect([url, init.method]).toEqual([`${base}/abc`, "DELETE"]);
    await api.removeBlocklistAllow("spam.example:8443");
    [url, init] = fetchMock.mock.calls[5] as [string, RequestInit];
    expect([url, init.method]).toEqual([
      "http://localhost:8080/api/v1/admin/instances/blocklist-allowlist/spam.example%3A8443",
      "DELETE",
    ]);
    await api.addBlocklistAllow({ domain: "ok.example" });
    [url, init] = fetchMock.mock.calls[6] as [string, RequestInit];
    expect([url, init.method]).toEqual(["http://localhost:8080/api/v1/admin/instances/blocklist-allowlist", "POST"]);
  });

  it("getBlockedRemoteActors targets the instance-wide actor blocklist", async () => {
    await api.getBlockedRemoteActors({ limit: 10, offset: 20 });
    expect(calledUrl()).toBe(
      "http://localhost:8080/api/v1/admin/federation/blocked-actors?limit=10&offset=20",
    );
  });

  it("blockRemoteActorInstanceWide POSTs the actor + reason", async () => {
    await api.blockRemoteActorInstanceWide({ actor: "@kaisa@peer.example", reason: "harassment" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/federation/blocked-actors");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      actor: "@kaisa@peer.example",
      reason: "harassment",
    });
  });

  it("unblockRemoteActorInstanceWide DELETEs with the actor URL as a query param", async () => {
    await api.unblockRemoteActorInstanceWide("https://peer.example/accounts/kaisa");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      "http://localhost:8080/api/v1/admin/federation/blocked-actors?actor=https%3A%2F%2Fpeer.example%2Faccounts%2Fkaisa",
    );
    expect(init.method).toBe("DELETE");
  });

  it("getInstanceSettings targets the admin instance-settings endpoint", async () => {
    await api.getInstanceSettings();
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/admin/instance-settings");
  });

  it("updateInstanceSettings PATCHes the flat key→value patch", async () => {
    await api.updateInstanceSettings({ instance_name: "My Vidra", uploads_enabled: false });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/instance-settings");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body as string)).toEqual({
      instance_name: "My Vidra",
      uploads_enabled: false,
    });
  });

  it("updateInstanceSettings sends a null value to clear an override", async () => {
    await api.updateInstanceSettings({ terms_url: null });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body as string)).toEqual({ terms_url: null });
  });

  it("setInstanceAvatar POSTs multipart to the admin instance-avatar endpoint (W4)", async () => {
    const file = new File(["img"], "avatar.png", { type: "image/png" });
    await api.setInstanceAvatar(file);
    const [url, init] = fetchMock.mock.calls[0] as [
      string,
      RequestInit & { headers: Record<string, string> },
    ];
    expect(url).toBe("http://localhost:8080/api/v1/admin/instance-avatar");
    expect(init.method).toBe("POST");
    expect(init.body).toBeInstanceOf(FormData);
    expect((init.body as FormData).get("file")).toBeInstanceOf(File);
    expect(init.headers["content-type"]).toBeUndefined();
  });

  it("deleteInstanceAvatar DELETEs the admin instance-avatar endpoint", async () => {
    await api.deleteInstanceAvatar();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/instance-avatar");
    expect(init.method).toBe("DELETE");
  });

  it("setInstanceBanner POSTs multipart to the admin instance-banner endpoint", async () => {
    const file = new File(["img"], "banner.png", { type: "image/png" });
    await api.setInstanceBanner(file);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/instance-banner");
    expect(init.method).toBe("POST");
    expect((init.body as FormData).get("file")).toBeInstanceOf(File);
  });

  it("deleteInstanceBanner DELETEs the admin instance-banner endpoint", async () => {
    await api.deleteInstanceBanner();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/instance-banner");
    expect(init.method).toBe("DELETE");
  });

  it("setInstanceLogo POSTs multipart to the typed logo-slot endpoint", async () => {
    const file = new File(["img"], "wide.png", { type: "image/png" });
    await api.setInstanceLogo("header-wide", file);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/instance-logo/header-wide");
    expect(init.method).toBe("POST");
    expect((init.body as FormData).get("file")).toBeInstanceOf(File);
  });

  it("deleteInstanceLogo DELETEs the typed logo-slot endpoint", async () => {
    await api.deleteInstanceLogo("opengraph");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/instance-logo/opengraph");
    expect(init.method).toBe("DELETE");
  });

  it("getJobs targets the admin jobs endpoint", async () => {
    await api.getJobs();
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/admin/jobs");
  });

  it("gets IPFS status and scopes reconciliation to one network", async () => {
    fetchMock.mockImplementation(async () => okJson());
    await api.getIPFSStatus();
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/ipfs/status");

    fetchMock.mockClear();
    await api.reconcileIPFS("private");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/ipfs/reconcile?network=private");
    expect(init.method).toBe("POST");
  });

  it("starts and polls the playback-only re-pin", async () => {
    fetchMock.mockImplementation(async () => okJson());
    await api.startIPFSRepin();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/ipfs/repin-playback-only");
    expect(init.method).toBe("POST");
    fetchMock.mockClear();
    await api.getIPFSRepin();
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/admin/ipfs/repin-playback-only");
    fetchMock.mockClear();
    await api.cancelIPFSRepin();
    expect((fetchMock.mock.calls[0] as [string, RequestInit])[1].method).toBe("DELETE");
  });

  it("reads and atomically saves IPFS configuration with its expected revision", async () => {
    fetchMock.mockImplementation(async () => okJson());
    const controller = new AbortController();
    await api.getIPFSConfig(controller.signal);
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/admin/ipfs/config");
    expect(fetchMock.mock.calls[0][1].signal).toBe(controller.signal);
    fetchMock.mockClear();
    const update = { expected_revision: 3, config: { provider: "internal" as const,
      enabled: false, auto_pin_new: true, demand_pin: false, backfill_enabled: false,
      budget_bytes: 21474836480, min_free_bytes: 21474836480, copy_bytes_per_second: 2097152, workers: 1 } };
    await api.updateIPFSConfig(update);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/ipfs/config");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body as string)).toEqual(update);
  });

  it.each(["apply", "restart"] as const)("preserves the caller's idempotency key for IPFS %s", async (action) => {
    const request = { expected_revision: 3, request_id: "22222222-2222-4222-8222-222222222222" };
    await api.runIPFSOperation(action, request);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`http://localhost:8080/api/v1/admin/ipfs/${action}`);
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual(request);
  });

  it("omits the IPFS network query when reconciling all tiers", async () => {
    await api.reconcileIPFS();
    expect(calledUrl()).toBe("http://localhost:8080/api/v1/admin/ipfs/reconcile");
  });

  it("getJobRuns sends the server-backed operations filters and pagination", async () => {
    await api.getJobRuns({
      state: "failed",
      type: "video.transcode",
      queue: "transcode",
      resourceType: "video",
      resourceId: "video/one",
      workerId: "worker one",
      failure: true,
      createdAfter: "2026-07-01T00:00:00.000Z",
      createdBefore: "2026-07-12T00:00:00.000Z",
      limit: 25,
      offset: 50,
    });
    expect(calledUrl()).toBe(
      "http://localhost:8080/api/v1/admin/jobs/runs?state=failed&type=video.transcode&queue=transcode&resource_type=video&resource_id=video%2Fone&worker_id=worker+one&failure=true&created_after=2026-07-01T00%3A00%3A00.000Z&created_before=2026-07-12T00%3A00%3A00.000Z&limit=25&offset=50",
    );
  });

  it("getJobRuns omits unset filters", async () => {
    await api.getJobRuns({ limit: 25, offset: 0 });
    expect(calledUrl()).toBe(
      "http://localhost:8080/api/v1/admin/jobs/runs?limit=25&offset=0",
    );
  });

  it("getJobRun encodes the id and sends event pagination", async () => {
    await api.getJobRun("run/one", { eventsLimit: 50, eventsOffset: 100 });
    expect(calledUrl()).toBe(
      "http://localhost:8080/api/v1/admin/jobs/runs/run%2Fone?events_limit=50&events_offset=100",
    );
  });

  it("runMediaGC POSTs a dry run by default (dry_run=true)", async () => {
    await api.runMediaGC(true);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/media/gc");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ dry_run: true });
  });

  it("runMediaGC POSTs dry_run=false for a confirmed purge", async () => {
    await api.runMediaGC(false);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ dry_run: false });
  });

  it("getMediaGCConfig GETs the boot facts from the same media/gc path", async () => {
    await api.getMediaGCConfig();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/media/gc");
    // A GET, not a sweep: reading the boot facts must never trigger one.
    expect(init.method).toBe("GET");
  });

  it("adoptMediaGCBucket POSTs to adopt-bucket with no body", async () => {
    await api.adoptMediaGCBucket();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/media/gc/adopt-bucket");
    expect(init.method).toBe("POST");
    expect(init.body).toBeUndefined();
  });

  it("launchPeerTubeImport POSTs the mode + conflict policy (no source credentials)", async () => {
    await api.launchPeerTubeImport({ mode: "dry_run", conflict_policy: "rename" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/peertube-import");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ mode: "dry_run", conflict_policy: "rename" });
  });

  it("launchPeerTubeImport carries an admin's schema sign-off as the version itself", async () => {
    // Not a boolean: the server opens the version gate only when this equals the
    // version preflight actually detects, so the number has to reach the wire.
    await api.launchPeerTubeImport({
      mode: "run",
      conflict_policy: "skip",
      acknowledged_schema_version: 1040,
    });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      mode: "run",
      conflict_policy: "skip",
      acknowledged_schema_version: 1040,
    });
  });

  it("listPeerTubeImports targets the admin peertube-import collection", async () => {
    await api.listPeerTubeImports();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/api/v1/admin/peertube-import");
    expect(init.method ?? "GET").toBe("GET");
  });

  it("getPeerTubeImport targets one run by id (encoded)", async () => {
    await api.getPeerTubeImport("11111111-1111-1111-1111-111111111111");
    expect(calledUrl()).toBe(
      "http://localhost:8080/api/v1/admin/peertube-import/11111111-1111-1111-1111-111111111111",
    );
  });
});
