import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ token: null as string | null, restore: vi.fn() }));
vi.mock("./client", async (load) => ({
  ...(await load<typeof import("./client")>()),
  restoreSession: session.restore,
}));
vi.mock("./auth-store", async (load) => ({
  ...(await load<typeof import("./auth-store")>()),
  getAccessToken: () => session.token,
}));

import { apiBaseUrl } from "@/lib/config";
import { api } from "./endpoints";

const path = "/api/v1/videos/v1/download/hls/720";
const url = `${apiBaseUrl}${path}`;
const answer = (status: number, type = "basic") => ({ ok: status === 200, status, type }) as Response;
const fetchMock = vi.fn();

beforeEach(() => {
  session.token = null;
  session.restore.mockReset().mockResolvedValue({ token: "fresh" });
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("prepareVideoDownload", () => {
  it("checks with the cookie alone, as the browser's own download will", async () => {
    session.token = "access";
    fetchMock.mockResolvedValue(answer(200));
    await expect(api.prepareVideoDownload("v1", path)).resolves.toBe(url);
    const [calledUrl, init] = fetchMock.mock.calls[0];
    expect(calledUrl).toBe(url);
    expect(init).toMatchObject({ method: "HEAD", credentials: "include", redirect: "manual" });
    expect(init.headers).toBeUndefined();
  });

  it("accepts a redirect to the CDN", async () => {
    fetchMock.mockResolvedValue(answer(0, "opaqueredirect"));
    await expect(api.prepareVideoDownload("v1", path)).resolves.toBe(url);
  });

  it("carries a password video's playback token in the URL", async () => {
    fetchMock.mockResolvedValue(answer(200));
    await expect(api.prepareVideoDownload("v1", `${path}?audio=false`, "a b")).resolves.toBe(
      `${url}?audio=false&pt=a%20b`,
    );
  });

  it("renews an expired cookie once for a signed-in viewer", async () => {
    session.token = "access";
    fetchMock.mockResolvedValueOnce(answer(403)).mockResolvedValueOnce(answer(200));
    await expect(api.prepareVideoDownload("v1", path)).resolves.toBe(url);
    expect(session.restore).toHaveBeenCalledTimes(1);
  });

  it("reports a refusal without refreshing for a signed-out visitor", async () => {
    fetchMock.mockResolvedValue(answer(403));
    await expect(api.prepareVideoDownload("v1", path)).rejects.toMatchObject({
      status: 403,
      code: "download_unavailable",
    });
    expect(session.restore).not.toHaveBeenCalled();
  });

  it("refuses a URL outside this video's downloads", async () => {
    await expect(api.prepareVideoDownload("v1", "/api/v1/videos/v2/download/audio")).rejects.toMatchObject({
      code: "invalid_download_url",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
