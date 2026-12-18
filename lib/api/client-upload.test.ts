import { afterEach, expect, it, vi } from "vitest";

import { setAccessToken } from "./auth-store";
import { apiRequest } from "./client";

afterEach(() => {
  setAccessToken(null);
  vi.unstubAllGlobals();
});

function upload(statuses: number[], signal?: AbortSignal) {
  const body = new Blob(["original"]);
  const seen: number[] = [];
  const requests: { headers: Headers; data: Blob }[] = [];
  const abort = vi.fn();
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ token: "fresh" })));
  vi.stubGlobal("XMLHttpRequest", class {
    headers = new Headers();
    setRequestHeader = this.headers.set.bind(this.headers);
    open = vi.fn();
    status = statuses.shift();
    responseText = '{"ok":true}';
    getResponseHeader = (key: string) => key === "Retry-After" ? "7" : null;
    upload: { onprogress?: (event: { loaded: number }) => void } = {};
    onload!: () => void;
    onabort!: () => void;
    abort() { abort(); this.onabort(); }
    send(data: Blob) {
      requests.push({ headers: this.headers, data });
      this.upload.onprogress?.({ loaded: 4 });
      if (this.status) this.onload();
    }
  });
  const result = apiRequest("/chunks/0", {
    method: "PUT", body, signal, onUploadProgress: (loaded) => seen.push(loaded),
  });
  return { result, body, seen, requests, abort };
}

it("replays the same bytes with fresh progress and credentials after a 401", async () => {
  setAccessToken("old");
  const { result, body, seen, requests } = upload([401, 200]);
  await expect(result).resolves.toEqual({ ok: true });
  expect(seen).toEqual([0, 4, 0, 4]);
  expect(requests.map((r) => r.headers.get("authorization"))).toEqual(["Bearer old", "Bearer fresh"]);
  for (const { headers, data } of requests) {
    expect(data).toBe(body);
    expect(headers.get("content-type")).toBe("application/octet-stream");
    expect(headers.get("x-correlation-id")).toBeTruthy();
  }
});

it("retains the server's retry delay for chunk backoff", async () => {
  await expect(upload([429]).result).rejects.toMatchObject({ status: 429, retryAfter: "7" });
});

it("aborts a pending chunk when its signal fires", async () => {
  const controller = new AbortController();
  const { result, abort } = upload([], controller.signal);
  controller.abort();
  await expect(result).rejects.toMatchObject({ status: 0 });
  expect(abort).toHaveBeenCalledOnce();
});
