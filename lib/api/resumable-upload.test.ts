import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setAccessToken } from "./auth-store";
import * as client from "./client";
import { ApiError } from "./client";
import { UPLOAD_CANCELLED_CODE } from "./upload";
import { api } from "./endpoints";
import {
  findResumableUploadSession,
  forgetUploadSession,
  rememberUploadSession,
  resumableUpload,
} from "./resumable-upload";
import type { UploadSessionResponse, UploadStatusResponse, Video } from "./types";

const FUTURE = new Date(Date.now() + 3_600_000).toISOString();

// A minimal in-memory localStorage (the node test env has none).
function makeLocalStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => (map.has(k) ? (map.get(k) as string) : null),
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (k: string) => void map.delete(k),
    setItem: (k: string, v: string) => void map.set(k, String(v)),
  } as Storage;
}

// A 10-byte file: with an 8→(here 4)-byte chunk it splits into 3 chunks.
function makeFile(size = 10, name = "clip.mp4"): File {
  return new File([new Uint8Array(size)], name, { type: "video/mp4" });
}

function session(): UploadSessionResponse {
  return { upload_id: "up1", chunk_size: 4, total_chunks: 3, size: 10, expires_at: FUTURE };
}

function statusFor(
  received: number[],
  state: UploadStatusResponse["state"] = "active",
): UploadStatusResponse {
  const bytes = received.reduce((s, i) => s + (i === 2 ? 2 : 4), 0);
  return {
    upload_id: "up1",
    video_id: "v1",
    state,
    size: 10,
    chunk_size: 4,
    total_chunks: 3,
    received_chunks: [...received].sort((a, b) => a - b),
    bytes_received: bytes,
    expires_at: FUTURE,
    failure_reason: "",
  };
}

function publishedVideo(): Video {
  return {
    id: "v1",
    remote: false,
    channel_id: "c1",
    title: "clip",
    description: "",
    privacy: "public",
    state: "published",
    created_at: FUTURE,
    is_sensitive: false,
    sensitive_reason: "",
  };
}

function chunkResponse(status: UploadStatusResponse, httpStatus = 200): Response {
  return new Response(JSON.stringify(status), {
    status: httpStatus,
    headers: { "content-type": "application/json" },
  });
}

describe("resumableUpload", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.stubGlobal("localStorage", makeLocalStorage());
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(api, "createUploadSession").mockResolvedValue(session());
    // Completion is asynchronous: the POST answers 202 with the session's
    // state. The default mock settles immediately (state "completed") so the
    // tests whose subject is the chunk protocol stay about the chunk protocol.
    vi.spyOn(api, "completeUploadSession").mockResolvedValue(statusFor([0, 1, 2], "completed"));
    vi.spyOn(api, "getVideo").mockResolvedValue(publishedVideo());
  });
  afterEach(() => {
    vi.useRealTimers();
    setAccessToken(null);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function bucket(replies: (number | "corrupt" | "stall")[]) {
    const sent: BucketPut[] = [];
    class BucketPut {
      upload = { onprogress: vi.fn<(event: { loaded: number }) => void>() };
      headers = new Headers();
      withCredentials = true;
      status = 0;
      onload!: () => void;
      onabort!: () => void;
      abort = vi.fn(() => this.onabort());
      body!: Blob;
      url!: string;
      open(method: string, url: string) { expect(method).toBe("PUT"); this.url = url; }
      setRequestHeader(name: string, value: string) { this.headers.set(name, value); }
      getResponseHeader(name: string) { return this.headers.get(name); }
      send(body: Blob) {
        this.body = body;
        sent.push(this);
        this.upload.onprogress({ loaded: body.size });
        const reply = replies.shift();
        if (reply === "stall") return;
        if (reply === "corrupt") this.headers.set("x-amz-checksum-sha256", "wrong");
        this.status = typeof reply === "number" ? reply : 200;
        this.onload();
      }
    }
    vi.stubGlobal("XMLHttpRequest", BucketPut);
    fetchMock.mockImplementation(async () => Response.json({ url: "https://bucket.example.test/part?sig=" + fetchMock.mock.calls.length }));
    return sent;
  }

  it("signs original bytes and sends no Vidra credentials to the bucket", async () => {
    setAccessToken("studio-token");
    const sent = bucket([]);
    vi.mocked(api.createUploadSession).mockResolvedValue({ ...session(), direct_upload: true });
    await resumableUpload("v1", new File(["abcdefghij"], "clip.mp4"));
    expect(api.createUploadSession).toHaveBeenCalledWith("v1", expect.objectContaining({ direct_upload: true }));
    expect(sent).toHaveLength(3);
    for (const [i, [path, request]] of fetchMock.mock.calls.entries()) {
      const index = Number(/\/parts\/(\d+)\/sign$/.exec(path)![1]);
      const bytes = ["abcd", "efgh", "ij"][index];
      const sha256 = createHash("sha256").update(bytes).digest("base64");
      expect(request.method).toBe("POST");
      expect(JSON.parse(request.body)).toEqual({ sha256 });
      const put = sent.find(p => p.url.endsWith("sig=" + (i + 1)))!;
      expect(put.withCredentials).toBe(false);
      expect(Object.fromEntries(put.headers)).toEqual({ "x-amz-checksum-sha256": sha256 });
      expect(await put.body.text()).toBe(bytes);
    }
  });
  const directResume = { ...statusFor([0, 1]), direct_upload: true };
  it("renews a rejected URL on resume and retries only the missing part", async () => {
    const sent = bucket([403, 200]);
    await resumableUpload("v1", makeFile(), { resume: directResume, retryBaseMs: 0 });
    expect(sent).toHaveLength(2);
    expect(sent[0].url).not.toBe(sent[1].url);
    expect(fetchMock.mock.calls.every(([path]) => path.endsWith("/parts/2/sign"))).toBe(true);
    expect(api.completeUploadSession).toHaveBeenCalledOnce();
  });

  it("does not complete a mismatched part or expose its URL", async () => {
    const sent = bucket(["corrupt"]);
    await expect(resumableUpload("v1", makeFile(), { resume: directResume }))
      .rejects.toMatchObject({ code: "upload_checksum_mismatch", message: expect.not.stringContaining("sig=") });
    expect(sent).toHaveLength(1);
    expect(api.completeUploadSession).not.toHaveBeenCalled();
  });

  it("aborts and signs again when storage stalls after sending the last byte", async () => {
    vi.useFakeTimers();
    const sent = bucket(["stall", 200]);
    const upload = resumableUpload("v1", makeFile(), { resume: directResume });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(61_000);
    await upload;
    expect(sent[0].abort).toHaveBeenCalledOnce();
    expect(sent).toHaveLength(2);
    expect(api.completeUploadSession).toHaveBeenCalledOnce();
  });

  // fetchMock that accumulates received chunks from the PUT URL's index.
  function acceptingChunks(): void {
    const received = new Set<number>();
    fetchMock.mockImplementation(async (url: string) => {
      const n = Number(/\/chunks\/(\d+)$/.exec(url)![1]);
      received.add(n);
      return chunkResponse(statusFor([...received]));
    });
  }

  it("uploads bytes but waits for metadata approval before completion", async () => {
    acceptingChunks();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const beforeComplete = vi.fn(() => gate);
    const running = resumableUpload("v1", makeFile(), { beforeComplete });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    expect(beforeComplete).toHaveBeenCalledTimes(1);
    expect(api.completeUploadSession).not.toHaveBeenCalled();
    release();
    await running;
    expect(api.completeUploadSession).toHaveBeenCalledTimes(1);
  });

  it("does not complete when the metadata gate rejects", async () => {
    acceptingChunks();
    await expect(resumableUpload("v1", makeFile(), {
      beforeComplete: async () => { throw new Error("metadata not saved"); },
    })).rejects.toThrow("metadata not saved");
    expect(api.completeUploadSession).not.toHaveBeenCalled();
  });

  it("opens a session, PUTs every chunk in order, and completes", async () => {
    acceptingChunks();
    const seen: number[] = [];
    const res = await resumableUpload("v1", makeFile(), { onProgress: (p) => seen.push(p.percent) });

    // The create carries the size, filename, AND the computed opaque fingerprint
    // (SHA-256 hex over size + first/last 1 MiB) for cross-device resume.
    expect(api.createUploadSession).toHaveBeenCalledWith(
      "v1",
      expect.objectContaining({ size: 10, filename: "clip.mp4", file_fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/) }),
    );
    // Three chunk PUTs at indices 0,1,2 (octet-stream, PUT).
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const urls = fetchMock.mock.calls.map((c) => c[0] as string);
    expect(urls[0]).toBe("http://localhost:8080/api/v1/uploads/up1/chunks/0");
    expect(urls[2]).toBe("http://localhost:8080/api/v1/uploads/up1/chunks/2");
    const init0 = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init0.method).toBe("PUT");
    expect((init0.headers as Record<string, string>)["content-type"]).toBe("application/octet-stream");

    expect(api.completeUploadSession).toHaveBeenCalledWith("up1");
    expect(res.video.state).toBe("published");
    // Progress ends at 100; the session is forgotten after completion.
    expect(seen.at(-1)).toBe(100);
    expect(findResumableUploadSession({ name: "clip.mp4", size: 10 })).toBeNull();
  });

  it("keeps two PUTs in flight, credits each index once and waits for slow acknowledgements", async () => {
    const puts = Array.from({ length: 3 }, () => Promise.withResolvers<Response>());
    fetchMock.mockImplementation((url: string) => puts[Number(url.at(-1))].promise);
    const loaded: number[] = [];
    const beforeComplete = vi.fn();
    const result = resumableUpload("v1", new File(["abcdefghij"], "clip.mp4"), {
      beforeComplete, onProgress: p => loaded.push(p.loaded),
    });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    puts[1].resolve(chunkResponse(statusFor([1])));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    puts[2].resolve(chunkResponse(statusFor([1, 2])));
    await vi.waitFor(() => expect(loaded).toEqual([0, 4, 6]));
    expect(beforeComplete).not.toHaveBeenCalled();
    puts[0].resolve(chunkResponse(statusFor([0]))); // older snapshot arrives last
    await result;
    expect(loaded[3]).toBe(10);
    expect(loaded).toEqual([...loaded].sort((a, b) => a - b));
    expect(beforeComplete).toHaveBeenCalledTimes(1);
    const parts = fetchMock.mock.calls.map(([, init]) => init.body as Blob);
    expect(await new Blob(parts).text()).toBe("abcdefghij");
  });

  it("ramps from two to four PUTs after fast acknowledgements and backs off on slow ones", async () => {
    vi.useFakeTimers();
    const size = 1024 ** 2;
    const resume = { ...statusFor([]), chunk_size: size, total_chunks: 14, size: 14 * size };
    const puts = Array.from({ length: 14 }, () => Promise.withResolvers<Response>());
    fetchMock.mockImplementation((url: string) => puts[Number(url.split("/").pop())].promise);
    const result = resumableUpload("v1", makeFile(resume.size), { resume });
    const ack = async (n: number) => {
      puts[n].resolve(chunkResponse(statusFor([n])));
      await vi.advanceTimersByTimeAsync(100);
    };
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await ack(0);
    await ack(1);
    expect(fetchMock).toHaveBeenCalledTimes(5);
    for (let n = 2; n < 5; n++) await ack(n);
    expect(fetchMock).toHaveBeenCalledTimes(9);
    await vi.advanceTimersByTimeAsync(15_000);
    for (let n = 5; n < 9; n++) await ack(n);
    expect(fetchMock).toHaveBeenCalledTimes(10);
    for (let n = 9; n < 14; n++) await ack(n);
    await result;
  });

  it("caps active PUTs across files and cancels while queued for a slot", async () => {
    const controllers = Array.from({ length: 3 }, () => new AbortController());
    fetchMock.mockImplementation(() => new Promise(() => {}));
    const results = controllers.map(({ signal }, i) => resumableUpload("v1", makeFile(), {
      resume: { ...statusFor([]), upload_id: String(i) }, signal,
    }).catch(err => err));
    expect(fetchMock).toHaveBeenCalledTimes(4);
    controllers[2].abort();
    await expect(results[2]).resolves.toMatchObject({ code: UPLOAD_CANCELLED_CODE });
    controllers.forEach(c => c.abort());
    for (const result of results) await expect(result).resolves.toMatchObject({ code: UPLOAD_CANCELLED_CODE });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("honors a new Retry-After even for a PUT already waiting for a tab slot", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    fetchMock.mockImplementation((url: string) => url.endsWith("/2/chunks/0")
      ? new Response(null, { status: 429, headers: { "Retry-After": "30" } })
      : new Promise(() => {}));
    const uploads = [[], [0, 1], []].map((received, i) => resumableUpload("v1", makeFile(), {
      resume: { ...statusFor(received), upload_id: String(i) }, signal: controller.signal,
    }).catch(err => err));
    await vi.advanceTimersByTimeAsync(29_999);
    controller.abort();
    await Promise.all(uploads);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("restarts the idle timer for progress, then retries a lost acknowledgement with backoff", async () => {
    vi.useFakeTimers();
    const request = vi.spyOn(client, "apiRequest")
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValueOnce(statusFor([0, 1, 2]));
    const progress = vi.fn();
    const result = resumableUpload("v1", makeFile(), { resume: statusFor([0, 1]), onProgress: progress });
    await vi.advanceTimersByTimeAsync(0);
    const first = request.mock.calls[0][1]!;
    await vi.advanceTimersByTimeAsync(45_000);
    first.onUploadProgress!(2);
    await vi.advanceTimersByTimeAsync(45_000);
    expect(first.signal!.aborted).toBe(false);
    first.onUploadProgress!(2); // Duplicate events cannot keep a stalled connection alive.
    await vi.advanceTimersByTimeAsync(15_499);
    expect(first.signal!.aborted).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await result;
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1][1]!.body).toBe(first.body);
    const loaded = progress.mock.calls.map(([p]) => p.loaded);
    expect([...new Set(loaded)]).toEqual([8, 9, 10]);
    expect(loaded).toEqual([...loaded].sort((a, b) => a - b));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reports stalled transfer rather than cancellation after exhausting retries", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(() => new Promise(() => {}));
    const result = resumableUpload("v1", makeFile(), { fingerprint: "test", chunkRetries: 1 }).catch(e => e);
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(result).resolves.toMatchObject({ status: 0, code: "upload_stalled" });
    expect(api.completeUploadSession).not.toHaveBeenCalled();
    expect(findResumableUploadSession(makeFile())?.uploadId).toBe("up1");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("combines in-flight bytes without crediting replayed bytes or finishing before acknowledgement", async () => {
    vi.useFakeTimers();
    const puts = [Promise.withResolvers<UploadStatusResponse>(), Promise.withResolvers<UploadStatusResponse>()];
    const sent: Array<(bytes: number) => void> = [];
    vi.spyOn(client, "apiRequest").mockImplementation((_, opts) => {
      sent.push(opts!.onUploadProgress!);
      return puts[sent.length - 1].promise;
    });
    const progress = vi.fn();
    const result = resumableUpload("v1", makeFile(), { resume: statusFor([0]), onProgress: progress });
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    sent[0](2);
    sent[1](1);
    sent[0](0);
    sent[0](2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({ loaded: 7 }));
    sent[0](4);
    sent[1](2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({ loaded: 9, percent: 90 }));
    puts[0].resolve(statusFor([0, 1]));
    puts[1].resolve(statusFor([0, 1, 2]));
    await result;
    expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({ loaded: 10, percent: 100 }));
  });

  it("skips a retry when the other response confirms those bytes during backoff", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(chunkResponse(statusFor([0, 1, 2])))
      .mockResolvedValueOnce(chunkResponse(statusFor([0, 1, 2])));
    const result = resumableUpload("v1", makeFile(), { resume: statusFor([2]) });
    await vi.advanceTimersByTimeAsync(1000);
    await result;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(api.completeUploadSession).toHaveBeenCalledOnce();
  });

  it("measures recent unique bytes from resume, expires stalled estimates and stops before Publish", async () => {
    vi.useFakeTimers();
    const puts = [Promise.withResolvers<UploadStatusResponse>(), Promise.withResolvers<UploadStatusResponse>()];
    const sent: Array<(bytes: number) => void> = [];
    vi.spyOn(client, "apiRequest").mockImplementation((_, opts) => {
      sent.push(opts!.onUploadProgress!);
      return puts[sent.length - 1].promise;
    });
    const progress = vi.fn();
    const gate = Promise.withResolvers<void>();
    const result = resumableUpload("v1", makeFile(), {
      resume: statusFor([0]), onProgress: progress, beforeComplete: () => gate.promise,
    });
    sent[0](1);
    sent[1](1);
    sent[0](0);
    sent[0](1);
    expect(progress.mock.lastCall![0].bytesPerSecond).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1000);
    expect(progress.mock.lastCall![0]).toMatchObject({ loaded: 6, bytesPerSecond: 2, remainingSeconds: 2 });
    await vi.advanceTimersByTimeAsync(6000);
    expect(progress.mock.lastCall![0].remainingSeconds).toBeUndefined();
    puts[1].resolve(statusFor([0, 2]));
    puts[0].resolve(statusFor([0, 1, 2]));
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(progress.mock.lastCall![0].bytesPerSecond).toBeUndefined();
    gate.resolve();
    await result;
    expect(progress.mock.lastCall![0].remainingSeconds).toBeUndefined();
  });

  it("aborts the other PUT on permanent failure without reporting a user cancellation", async () => {
    const failed = Promise.withResolvers<Response>();
    const sibling = Promise.withResolvers<Response>();
    fetchMock.mockReturnValueOnce(failed.promise).mockReturnValueOnce(sibling.promise);
    const result = resumableUpload("v1", makeFile());
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    failed.resolve(new Response(null, { status: 409 }));
    await expect(result).rejects.toMatchObject({ status: 409 });
    expect(fetchMock.mock.calls[1][1].signal.aborted).toBe(true);
    sibling.resolve(chunkResponse(statusFor([1])));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(api.completeUploadSession).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("renews an expired token mid-transfer and resends only the interrupted chunk", async () => {
    setAccessToken("first-token");
    const file = new File(["abcdefghij"], "clip.mp4");
    const sent: { index: number; token: string; bytes: string }[] = [];
    let renewals = 0;
    fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
      if (url.endsWith("/auth/refresh")) {
        renewals++;
        expect(init.credentials).toBe("include");
        return Response.json({ token: "second-token" });
      }
      const index = Number(url.slice(url.lastIndexOf("/") + 1));
      const headers = new Headers(init.headers);
      const token = headers.get("authorization") ?? "";
      expect(headers.get("content-type")).toBe("application/octet-stream");
      sent.push({ index, token, bytes: await (init.body as Blob).text() });
      if (index === 1 && token === "Bearer first-token") return new Response(null, { status: 401 });
      return chunkResponse(statusFor(Array.from({ length: index + 1 }, (_, i) => i)));
    });

    await resumableUpload("v1", file);

    expect(renewals).toBe(1);
    expect(sent.sort((a, b) => a.index - b.index)).toEqual([
      { index: 0, token: "Bearer first-token", bytes: "abcd" },
      { index: 1, token: "Bearer first-token", bytes: "efgh" },
      { index: 1, token: "Bearer second-token", bytes: "efgh" },
      // The free worker can start chunk 2 while chunk 1's 401 is in transit.
      { index: 2, token: expect.stringMatching(/^Bearer (first|second)-token$/), bytes: "ij" },
    ]);
    expect(api.completeUploadSession).toHaveBeenCalledTimes(1);
  });

  it("resumes by skipping already-received chunks", async () => {
    acceptingChunks();
    const resume = statusFor([0]); // chunk 0 already landed
    await resumableUpload("v1", makeFile(), { resume });

    // create is NOT called on a resume; only chunks 1 and 2 are PUT.
    expect(api.createUploadSession).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const urls = fetchMock.mock.calls.map((c) => c[0] as string);
    expect(urls).toEqual([
      "http://localhost:8080/api/v1/uploads/up1/chunks/1",
      "http://localhost:8080/api/v1/uploads/up1/chunks/2",
    ]);
    expect(api.completeUploadSession).toHaveBeenCalledWith("up1");
  });

  it("retries a transient chunk failure with backoff, then succeeds", async () => {
    const received = new Set<number>();
    let calls = 0;
    fetchMock.mockImplementation(async (url: string) => {
      const n = Number(/\/chunks\/(\d+)$/.exec(url)![1]);
      if (n === 0 && ++calls <= 2) return chunkResponse(statusFor([]), 503);
      received.add(n);
      return chunkResponse(statusFor([...received]));
    });

    const res = await resumableUpload("v1", makeFile(), { retryBaseMs: 0 });
    // 2 failed + 3 successful chunk PUTs.
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(res.video.state).toBe("published");
  });

  it("fails honestly when a chunk exhausts its retries, leaving the session resumable", async () => {
    fetchMock.mockImplementation(() => chunkResponse(statusFor([]), 503));
    const err = await resumableUpload("v1", makeFile(), { chunkRetries: 3, retryBaseMs: 0 }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(503);
    const indices = fetchMock.mock.calls.map(([url]) => url.at(-1));
    expect(indices.filter(n => n === "0")).toHaveLength(3);
    expect(indices.filter(n => n === "1").length).toBeLessThanOrEqual(3);
    expect(indices).not.toContain("2");
    expect(api.completeUploadSession).not.toHaveBeenCalled();
    // The session was remembered on open and is NOT forgotten on failure.
    expect(findResumableUploadSession({ name: "clip.mp4", size: 10 })).toMatchObject({
      uploadId: "up1",
      videoId: "v1",
    });
  });

  it("does not retry a 4xx chunk error (fails fast)", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: { code: "conflict", message: "already completed" } }), {
        status: 409,
        headers: { "content-type": "application/json" },
      }),
    );
    const err = await resumableUpload("v1", makeFile(), { retryBaseMs: 0 }).catch((e: unknown) => e);
    expect((err as ApiError).status).toBe(409);
    expect(fetchMock).toHaveBeenCalledTimes(2); // one attempt per active worker
  });

  it.each(["chunk", "complete"] as const)("waits for Retry-After before repeating the same %s request", async (stage) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-28T10:00:00Z"));
    vi.mocked(api.completeUploadSession).mockRestore();
    const attempts: RequestInit[] = [];
    const firstAttempt = Promise.withResolvers<void>();
    fetchMock.mockImplementation((url: string, opts: RequestInit) => {
      const target = stage === "chunk" ? "/chunks/0" : "/complete";
      if (url.endsWith(target) && attempts.push(opts) === 1) {
        firstAttempt.resolve();
        const retry = stage === "chunk" ? "60" : "Sat, 28 Nov 2026 10:01:00 GMT";
        return new Response(null, { status: 429, headers: { "Retry-After": retry } });
      }
      const complete = url.endsWith("/complete");
      const received = complete ? [0, 1, 2] : [Number(url.split("/").pop())];
      return chunkResponse(statusFor(received, complete ? "completed" : "active"));
    });
    const result = resumableUpload("v1", makeFile()).catch((err: unknown) => err);
    // Computing the file fingerprint uses native crypto before the first PUT.
    await firstAttempt.promise;
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(attempts).toHaveLength(1);
    if (stage === "chunk") expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(attempts).toHaveLength(2);
    expect(attempts[0].body).toBe(attempts[1].body);
    await expect(result).resolves.toMatchObject({ video: { id: "v1" } });
  });

  it("cancels a rate-limit wait without repeating the PUT", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const firstAttempt = Promise.withResolvers<void>();
    fetchMock.mockImplementation(() => {
      firstAttempt.resolve();
      return new Response(null, { status: 429, headers: { "Retry-After": "60" } });
    });
    const result = resumableUpload("v1", makeFile(), { signal: controller.signal }).catch((err: unknown) => err);
    await firstAttempt.promise;
    await vi.advanceTimersByTimeAsync(1_000);
    controller.abort();
    await expect(result).resolves.toMatchObject({ code: UPLOAD_CANCELLED_CODE });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [, init] of fetchMock.mock.calls) expect(init.signal.aborted).toBe(true);
  });

  it("preserves the resumable session when Retry-After exceeds the automatic wait limit", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 429, headers: { "Retry-After": "3600" } }));
    await expect(resumableUpload("v1", makeFile())).rejects.toMatchObject({ status: 429 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(findResumableUploadSession({ name: "clip.mp4", size: 10 })?.uploadId).toBe("up1");
  });

  it("uses the configured retry budget when a rate limit has no usable delay", async () => {
    fetchMock.mockImplementation(() => new Response(null, { status: 429, headers: { "Retry-After": "unavailable" } }));
    await expect(resumableUpload("v1", makeFile(), { chunkRetries: 2, retryBaseMs: 0 })).rejects.toMatchObject({ status: 429 });
    expect(fetchMock.mock.calls.map(([url]) => url.at(-1))).toEqual(["0", "1", "0", "1"]);
    expect(api.completeUploadSession).not.toHaveBeenCalled();
  });

  // --- asynchronous completion (202 → poll) --------------------------------
  //
  // Completion no longer returns the finalised video: the server validates,
  // enqueues, and answers 202, because assembling + probing the file takes
  // minutes on a remote object store and cannot fit an HTTP deadline (nor a
  // CDN's origin-response cap). The client polls the session instead.

  it("polls the session after a 202 and resolves with the finished video", async () => {
    acceptingChunks();
    vi.spyOn(api, "completeUploadSession").mockResolvedValue(statusFor([0, 1, 2], "queued"));
    const poll = vi
      .spyOn(api, "getUploadSession")
      .mockResolvedValueOnce(statusFor([0, 1, 2], "processing"))
      .mockResolvedValueOnce(statusFor([0, 1, 2], "completed"));
    const getVideo = vi.spyOn(api, "getVideo").mockResolvedValue(publishedVideo());

    const phases: string[] = [];
    const res = await resumableUpload("v1", makeFile(), {
      pollIntervalMs: 0,
      onProgress: (p) => phases.push(p.phase ?? "uploading"),
    });

    expect(poll).toHaveBeenCalledTimes(2);
    expect(getVideo).toHaveBeenCalledWith("v1", undefined, undefined);
    expect(res.video.state).toBe("published");
    // The UI is told the upload moved from sending bytes to server-side work.
    expect(phases).toContain("processing");
    expect(phases.at(-1)).toBe("processing");
    // A finished upload is forgotten only once it actually finished.
    expect(findResumableUploadSession({ name: "clip.mp4", size: 10 })).toBeNull();
  });

  it("keeps waiting while the server confirms a long-running upload", async () => {
    acceptingChunks();
    vi.spyOn(api, "completeUploadSession").mockResolvedValue(statusFor([0, 1, 2], "queued"));
    const realNow = Date.now();
    let time = realNow;
    vi.spyOn(Date, "now").mockImplementation(() => time);
    const poll = vi.spyOn(api, "getUploadSession").mockImplementationOnce(async () => {
      time += 45 * 60_000;
      return statusFor([0, 1, 2], "processing");
    }).mockResolvedValueOnce(statusFor([0, 1, 2], "completed"));
    vi.spyOn(api, "getVideo").mockResolvedValue(publishedVideo());
    const res = await resumableUpload("v1", makeFile(), { pollIntervalMs: 0 });
    expect(poll).toHaveBeenCalledTimes(2);
    expect(res.video.state).toBe("published");
  });

  it("rejects with the server's reason when the session ends failed", async () => {
    acceptingChunks();
    vi.spyOn(api, "completeUploadSession").mockResolvedValue(statusFor([0, 1, 2], "queued"));
    vi.spyOn(api, "getUploadSession").mockResolvedValue({
      ...statusFor([0, 1, 2], "failed"),
      failure_reason: "the file is not a playable video",
    });

    const err = await resumableUpload("v1", makeFile(), { pollIntervalMs: 0 }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe("upload_failed");
    expect((err as ApiError).message).toBe("the file is not a playable video");
  });

  it("retries a transient failure of the complete POST (it is cheap and idempotent)", async () => {
    acceptingChunks();
    const complete = vi
      .spyOn(api, "completeUploadSession")
      .mockRejectedValueOnce(new ApiError({ status: 503, code: "unavailable", message: "nope" }))
      .mockResolvedValue(statusFor([0, 1, 2], "completed"));
    vi.spyOn(api, "getVideo").mockResolvedValue(publishedVideo());

    const res = await resumableUpload("v1", makeFile(), { retryBaseMs: 0, pollIntervalMs: 0 });
    expect(complete).toHaveBeenCalledTimes(2);
    expect(res.video.state).toBe("published");
  });

  it("still works against a pre-async backend that finalises inline", async () => {
    acceptingChunks();
    // The old contract: 201 with { video, file } and no session state at all.
    // The frontend and the API deploy separately (and a core rollback is meant
    // to be a tag flip), so the new client must not tell every creator their
    // upload vanished.
    vi.spyOn(api, "completeUploadSession").mockResolvedValue({
      video: publishedVideo(),
      file: { id: "f1" },
    } as unknown as UploadStatusResponse);
    const poll = vi.spyOn(api, "getUploadSession");

    const res = await resumableUpload("v1", makeFile(), { pollIntervalMs: 0 });
    expect(res.video.state).toBe("published");
    expect(poll).not.toHaveBeenCalled();
    expect(findResumableUploadSession({ name: "clip.mp4", size: 10 })).toBeNull();
  });

  it("gives up after the overall processing cap instead of polling forever", async () => {
    acceptingChunks();
    vi.spyOn(api, "completeUploadSession").mockResolvedValue(statusFor([0, 1, 2], "queued"));
    vi.spyOn(api, "getUploadSession").mockResolvedValue(statusFor([0, 1, 2], "processing"));

    const err = await resumableUpload("v1", makeFile(), {
      pollIntervalMs: 0,
      processingTimeoutMs: 0,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe("upload_processing_timeout");
  });

  it("a pre-aborted signal rejects as a cancellation before opening a session", async () => {
    const controller = new AbortController();
    controller.abort();
    const err = await resumableUpload("v1", makeFile(), { signal: controller.signal }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe("upload_cancelled");
    expect(api.createUploadSession).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("upload session store", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", makeLocalStorage());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("remembers a session and finds it by matching name + size", () => {
    rememberUploadSession({ uploadId: "up1", videoId: "v1", filename: "a.mp4", size: 100, expiresAt: FUTURE });
    expect(findResumableUploadSession({ name: "a.mp4", size: 100 })).toMatchObject({ uploadId: "up1" });
    // A different name or size does not match.
    expect(findResumableUploadSession({ name: "a.mp4", size: 99 })).toBeNull();
    expect(findResumableUploadSession({ name: "b.mp4", size: 100 })).toBeNull();
  });

  it("forgets a session", () => {
    rememberUploadSession({ uploadId: "up1", videoId: "v1", filename: "a.mp4", size: 100, expiresAt: FUTURE });
    forgetUploadSession("up1");
    expect(findResumableUploadSession({ name: "a.mp4", size: 100 })).toBeNull();
  });

  it("drops an expired session instead of offering a resume", () => {
    const past = new Date(Date.now() - 1000).toISOString();
    rememberUploadSession({ uploadId: "old", videoId: "v1", filename: "a.mp4", size: 100, expiresAt: past });
    expect(findResumableUploadSession({ name: "a.mp4", size: 100 })).toBeNull();
  });
});
