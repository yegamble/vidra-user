import { expect, test, type Page } from "@playwright/test";

const REFRESH = /\/api\/v1\/auth\/refresh$/;
const ME = /\/api\/v1\/auth\/me$/;
const UNREAD = /\/api\/v1\/me\/notifications\/unread-count$/;
const INSTANCE = /\/api\/v1\/instance$/;
const FEED = /\/api\/v1\/videos(\?|$)/;
const PLAYER_SETTINGS = /\/api\/v1\/me\/player-settings$/;
const ORIGINAL = /\/api\/v1\/videos\/v[12]\/original/;
const CAPTION_LIST = /\/api\/v1\/videos\/v[12]\/captions$/;
const CAPTION_VTT = /\/api\/v1\/videos\/v[12]\/captions\/en$/;
const STORYBOARD_VTT = /\/api\/v1\/videos\/v[12]\/storyboard\.vtt$/;
const STORYBOARD_IMAGE = /\/api\/v1\/videos\/v[12]\/storyboard\.jpg$/;

// A deterministic ten-second 160×90 H.264 MP4. Keeping the media in the test
// makes the interaction test hermetic: Chromium performs real metadata/playback
// work without a backend or an external network dependency.
const TINY_MP4 = Buffer.from(
  "AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAOzbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAJxAAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAt10cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAJxAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAKAAAABaAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAACcQAACAAAABAAAAAAJVbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAABAAAACgABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAACAG1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAcBzdGJsAAAAwHN0c2QAAAAAAAAAAQAAALBhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAKAAWgBIAAAASAAAAAAAAAABFUxhdmM2Mi4yOC4xMDAgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAANmF2Y0MBZAAK/+EAGWdkAAqs2UKN+TARAAADAAEAAAMAAg8SJZYBAAZo6+PLIsD9+PgAAAAAEHBhc3AAAAABAAAAAQAAABRidHJ0AAAAAAAAAsAAAAAAAAAAGHN0dHMAAAAAAAAAAQAAAAoAAEAAAAAAFHN0c3MAAAAAAAAAAQAAAAEAAABgY3R0cwAAAAAAAAAKAAAAAQAAgAAAAAABAAFAAAAAAAEAAIAAAAAAAQAAAAAAAAABAABAAAAAAAEAAUAAAAAAAQAAgAAAAAABAAAAAAAAAAEAAEAAAAAAAQAAgAAAAAAcc3RzYwAAAAAAAAABAAAAAQAAAAoAAAABAAAAPHN0c3oAAAAAAAAAAAAAAAoAAALlAAAAEAAAAA0AAAANAAAADQAAABYAAAAPAAAADQAAAA0AAAAWAAAAFHN0Y28AAAAAAAAAAQAAA+MAAABidWR0YQAAAFptZXRhAAAAAAAAACFoZGxyAAAAAAAAAABtZGlyYXBwbAAAAAAAAAAAAAAAAC1pbHN0AAAAJal0b28AAAAdZGF0YQAAAAEAAAAATGF2ZjYyLjEyLjEwMAAAAAhmcmVlAAADeW1kYXQAAAKtBgX//6ncRem95tlIt5Ys2CDZI+7veDI2NCAtIGNvcmUgMTY1IHIzMjIyIGIzNTYwNWEgLSBILjI2NC9NUEVHLTQgQVZDIGNvZGVjIC0gQ29weWxlZnQgMjAwMy0yMDI1IC0gaHR0cDovL3d3dy52aWRlb2xhbi5vcmcveDI2NC5odG1sIC0gb3B0aW9uczogY2FiYWM9MSByZWY9MyBkZWJsb2NrPTE6MDowIGFuYWx5c2U9MHgzOjB4MTEzIG1lPWhleCBzdWJtZT03IHBzeT0xIHBzeV9yZD0xLjAwOjAuMDAgbWl4ZWRfcmVmPTEgbWVfcmFuZ2U9MTYgY2hyb21hX21lPTEgdHJlbGxpcz0xIDh4OGRjdD0xIGNxbT0wIGRlYWR6b25lPTIxLDExIGZhc3RfcHNraXA9MSBjaHJvbWFfcXBfb2Zmc2V0PS0yIHRocmVhZHM9MyBsb29rYWhlYWRfdGhyZWFkcz0xIHNsaWNlZF90aHJlYWRzPTAgbnI9MCBkZWNpbWF0ZT0xIGludGVybGFjZWQ9MCBibHVyYXlfY29tcGF0PTAgY29uc3RyYWluZWRfaW50cmE9MCBiZnJhbWVzPTMgYl9weXJhbWlkPTIgYl9hZGFwdD0xIGJfYmlhcz0wIGRpcmVjdD0xIHdlaWdodGI9MSBvcGVuX2dvcD0wIHdlaWdodHA9MiBrZXlpbnQ9MjUwIGtleWludF9taW49MSBzY2VuZWN1dD00MCBpbnRyYV9yZWZyZXNoPTAgcmNfbG9va2FoZWFkPTQwIHJjPWNyZiBtYnRyZWU9MSBjcmY9MjMuMCBxY29tcD0wLjYwIHFwbWluPTAgcXBtYXg9NjkgcXBzdGVwPTQgaXBfcmF0aW89MS40MCBhcT0xOjEuMDAAgAAAADBliIQAF//+99S3zLLuByK2C6j3op4mX0N1JQGf193qE5JXXgFhvOYYwGbAAaUGnP0AAAAMQZokbEF//tqmWAPyAAAACUGeQniC3wABgwAAAAkBnmF0QV8AAk4AAAAJAZ5jakFfAAJPAAAAEkGaaEmoQWiZTAgt//7WpVAD8wAAAAtBnoZFESwW/wABgwAAAAkBnqV0QV8AAk8AAAAJAZ6nakFfAAJOAAAAEkGaqUmoQWyZTAgr//7WpVAD8g==",
  "base64",
);

const user = {
  id: "u1",
  username: "ada",
  email: "ada@example.test",
  role: "user",
  email_verified: true,
  display_name: "Ada",
  bio: "",
  created_at: "2026-07-13T12:00:00Z",
};

function video(id: string, title: string) {
  return {
    id,
    channel_id: "c1",
    channel_handle: "ada",
    channel_display_name: "Ada Makes",
    title,
    description: "",
    privacy: "public",
    state: "published",
    created_at: "2026-07-13T12:00:00Z",
    duration_seconds: 10,
    views: 3,
    has_thumbnail: false,
  };
}

async function mockPreviewBrowse(page: Page) {
  await page.route(REFRESH, (route) =>
    route.fulfill({
      json: {
        token: "acc",
        refresh_token: "ref",
        token_type: "Bearer",
        expires_in: 900,
        user,
      },
    }),
  );
  await page.route(ME, (route) => route.fulfill({ json: user }));
  await page.route(UNREAD, (route) => route.fulfill({ json: { unread_count: 0 } }));
  await page.route(INSTANCE, (route) =>
    route.fulfill({
      json: {
        name: "Vidra",
        federation_enabled: true,
        features: {
          video_card_previews: true,
          video_card_previews_default_enabled: false,
          live: false,
          downloads: true,
        },
      },
    }),
  );
  await page.route(PLAYER_SETTINGS, (route) =>
    route.fulfill({
      json: {
        autoplay_next: true,
        default_speed: 1,
        default_quality: "auto",
        captions_default: false,
        theater_default: false,
        video_card_previews_enabled: true,
      },
    }),
  );
  await page.route(FEED, (route) =>
    route.fulfill({
      json: {
        videos: [video("v1", "Preview One"), video("v2", "Preview Two")],
        sort: "recent",
        limit: 20,
        offset: 0,
      },
    }),
  );
  await page.route(/\/api\/v1\/videos\/v[12]$/, (route) =>
    route.fulfill({ json: video(route.request().url().split("/").at(-1)!, "Progressive preview") }),
  );
  await page.route(ORIGINAL, (route) =>
    route.fulfill({
      status: 200,
      contentType: "video/mp4",
      headers: { "Accept-Ranges": "bytes", "Cache-Control": "no-store" },
      body: TINY_MP4,
    }),
  );
  await page.route(/\/api\/v1\/videos\/v[12]\/watch-progress$/, (route) =>
    route.fulfill({ json: { position_seconds: 0 } }),
  );
  await page.route(CAPTION_LIST, (route) =>
    route.fulfill({
      json: {
        captions: [{ language: "en", label: "English", created_at: "2026-07-13T12:00:00Z" }],
      },
    }),
  );
  await page.route(CAPTION_VTT, (route) =>
    route.fulfill({
      contentType: "text/vtt",
      body: "WEBVTT\n\n00:00:00.000 --> 00:00:10.000\nPreview caption\n",
    }),
  );
  // A card payload carries no has_storyboard flag, so a card must never probe
  // the storyboard — on an instance whose videos have none, every probe is a
  // 404 on every hover. These routes answer the way the server really would,
  // and record the hits so a regression fails the test rather than degrading
  // quietly to a timestamp.
  const storyboardHits: string[] = [];
  await page.route(STORYBOARD_VTT, (route) => {
    storyboardHits.push(route.request().url());
    return route.fulfill({ status: 404, contentType: "application/json", body: "{}" });
  });
  await page.route(STORYBOARD_IMAGE, (route) => {
    storyboardHits.push(route.request().url());
    return route.fulfill({ status: 404, contentType: "application/json", body: "{}" });
  });
  return storyboardHits;
}

test("inline card playback is hover-intent driven, captioned, seekable, and keeps audio mode for the tab", async ({
  page,
}) => {
  const storyboardHits = await mockPreviewBrowse(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Preview One" })).toBeVisible();

  const previews = page.getByTestId("video-card-preview");
  const first = previews.nth(0);
  const second = previews.nth(1);
  const firstActions = page.getByRole("button", { name: "Actions for Preview One" });

  const actionReveal = firstActions.locator("xpath=../..");
  await expect(actionReveal).toHaveClass(/opacity-0/);
  await expect(actionReveal).toHaveClass(/group-hover\/card:opacity-100/);
  await expect(firstActions.locator("svg")).toHaveAttribute("width", "26");
  await expect(first.getByTestId("video-card-preview-media")).toHaveCount(0);

  await first.hover();
  const firstMedia = first.getByTestId("video-card-preview-media");
  await expect(firstMedia).toBeAttached();
  await expect.poll(() => firstMedia.evaluate((node: HTMLVideoElement) => node.muted)).toBe(true);
  await expect(first.getByRole("button", { name: "Hide preview captions" })).toBeVisible();
  await expect(first.getByRole("button", { name: /play/i })).toHaveCount(0);

  const timeline = first.getByRole("slider", { name: "Preview timeline" });
  const box = await timeline.boundingBox();
  if (!box) throw new Error("preview timeline has no bounding box");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  // Scrubbing a card shows the timestamp bubble and nothing more: the card was
  // never told a storyboard exists, so it neither paints a frame nor asks for
  // one. The regex is mid-track of a ten-second clip, floored, and tolerant of
  // sub-pixel rounding at the midpoint; the 0:10 duration badge cannot match it.
  await expect(first.getByText(/^0:0[45]$/)).toBeVisible();
  await expect(first.getByTestId("video-card-preview-storyboard")).toHaveCount(0);
  expect(storyboardHits).toEqual([]);
  await page.mouse.click(box.x + box.width * 0.725, box.y + box.height / 2);
  await expect.poll(() => firstMedia.evaluate((node: HTMLVideoElement) => node.currentTime)).toBeGreaterThan(6);
  await expect(first.getByRole("link")).toHaveAttribute("href", /\?t=[6-9]\.\d+$/);

  await first.getByRole("button", { name: "Unmute preview" }).click();
  await expect.poll(() => firstMedia.evaluate((node: HTMLVideoElement) => node.muted)).toBe(false);

  await second.hover();
  await expect(firstMedia).not.toBeAttached();
  const secondMedia = second.getByTestId("video-card-preview-media");
  await expect(secondMedia).toBeAttached();
  await expect.poll(() => secondMedia.evaluate((node: HTMLVideoElement) => node.muted)).toBe(false);
  await expect(second.getByRole("button", { name: "Show preview captions" })).toBeVisible();

  // Seek and activate synchronously, before the browser dispatches timeupdate.
  // A link based on the last render would lose this subsecond position.
  await expect.poll(() => secondMedia.evaluate((node: HTMLVideoElement) => node.readyState)).toBeGreaterThan(0);
  await second.evaluate((card) => {
    const media = card.querySelector("video")!;
    media.pause();
    media.currentTime = 0.625;
    card.querySelector("a")!.click();
  });
  await expect(page).toHaveURL(/\?t=0\.625$/);
});
