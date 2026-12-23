// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { Suspense } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

import { AuthProvider, SessionHydrationBoundary, useSession } from "@/components/auth/AuthProvider";
import { VideoFeed } from "@/components/VideoFeed";
import type { Video, VideoFeedResponse } from "@/lib/api";
import { hydrateContentPreferences, resetContentPreferences } from "@/lib/content-preferences";

const mocks = vi.hoisted(() => ({ getFeed: vi.fn() }));
vi.mock("@/lib/api", () => ({
  api: { getFeed: mocks.getFeed },
  authApi: { me: async () => ({ id: "viewer" }) },
  restoreSession: async () => ({ expires_in: 900 }),
  setSessionExpiredHandler: vi.fn(),
  getInstanceCached: async () => ({}),
}));
vi.mock("@/lib/e2ee/session", () => ({ setE2EEUser: vi.fn() }));
vi.mock("@/components/VideoCard", () => ({
  VideoCard: ({ video }: { video: Video }) => <span>{video.title}</span>,
}));

afterEach(() => {
  cleanup();
  resetContentPreferences();
});

function SessionStatus() {
  return <p>{useSession().status}</p>;
}

it("hydrates the public grid when the session restores before the streamed feed", async () => {
  const page = (title: string) => ({ total: 1, videos: [{ id: title, title }] }) as VideoFeedResponse;
  mocks.getFeed.mockResolvedValue(page("Viewer results"));
  const chunk = Promise.withResolvers<void>();
  let pending = false;
  function Stream() {
    if (pending) throw chunk.promise;
    return <VideoFeed sort="recent" initialPage={page("Public results")} />;
  }
  const app = (
    <AuthProvider>
      <SessionStatus />
      <Suspense fallback={null}>
        <SessionHydrationBoundary>
          <Stream />
        </SessionHydrationBoundary>
      </Suspense>
    </AuthProvider>
  );
  const container = document.body.appendChild(document.createElement("div"));
  container.innerHTML = renderToString(app);
  pending = true;
  const onRecoverableError = vi.fn();
  render(app, { container, hydrate: true, onRecoverableError });
  expect(await screen.findByText("authed")).toBeTruthy();
  expect(screen.getByText("Public results")).toBeTruthy();
  act(() => hydrateContentPreferences({ sensitive_flag_policies: {}, preferred_languages: ["fr"] }));
  await act(async () => {
    pending = false;
    chunk.resolve();
  });
  expect(await screen.findByText("Viewer results")).toBeTruthy();
  expect(onRecoverableError).not.toHaveBeenCalled();
  expect(mocks.getFeed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ language: "fr" }), expect.anything());
});
