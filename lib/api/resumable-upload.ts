// Resumable (chunked) upload orchestration for the studio's original-file upload.
//
// The flow: open a session (POST /videos/:id/upload-session), PUT each chunk of
// the file using an adaptive window (PUT /uploads/:id/chunks/:n), then
// complete (POST /uploads/:id/complete) — which ACCEPTS the completion and
// answers 202 — and poll GET /uploads/:id until the server has assembled and
// finalised the file.
//
// The completion is asynchronous because it cannot be anything else: assembling
// the chunks back out of object storage, re-uploading the assembled file while
// hashing it, then probing and decoding it for the thumbnail and storyboard is
// minutes of work on a remote bucket — far past the API's 30s request deadline,
// and past a CDN's origin-response cap besides. Uploads used to reach 100% and
// then 5xx for exactly that reason.
//
// Progress combines browser upload events and confirmed chunks, then switches
// to "processing" during the poll. Cancellation aborts outstanding PUTs and the
// caller DELETEs the session. An interruption (a
// browser refresh) leaves a resumable session recorded in localStorage so the
// same file, re-picked, can resume from the chunks that already landed.

import { logger } from "@/lib/logger";

import { ApiError, apiRequest, sendBlob } from "./client";
import type { components } from "./generated";
import { api } from "./endpoints";
import { UploadWindow, withUploadWatchdog } from "./upload-transfer";
import { computeFileFingerprint } from "./fingerprint";
import type { UploadProgress } from "./upload";
import { UPLOAD_CANCELLED_CODE } from "./upload";
import type { UploadStatusResponse, Video } from "./types";
import { storageKey } from "@/lib/storage-keys";

/** A resumable upload session remembered across an interruption (localStorage). */
export interface StoredUploadSession {
  uploadId: string;
  videoId: string;
  /** The client filename, to match against a re-picked file. */
  filename: string;
  /** The declared byte size, to match against a re-picked file. */
  size: number;
  /**
   * The opaque file fingerprint sent on session create (UPLOAD-02). Optional so
   * legacy cache entries written before fingerprinting still load; the server's
   * GET /api/v1/me/uploads is the source of truth for cross-device resume.
   */
  fileFingerprint?: string;
  /** ISO expiry — a session past this is dropped without offering a resume. */
  expiresAt: string;
}

const STORE_KEY = storageKey("upload-sessions");

/** The ApiError code carried when the server finalised the upload as failed. */
const UPLOAD_FAILED_CODE = "upload_failed";

/**
 * The ApiError code carried when server-side processing did not settle inside
 * the client's overall cap. The upload is NOT necessarily lost — the job may
 * still finish — so the message says so rather than claiming failure.
 */
const UPLOAD_PROCESSING_TIMEOUT_CODE = "upload_processing_timeout";

/** Default poll interval while the server finalises (before backoff). */
const DEFAULT_POLL_INTERVAL_MS = 2_000;
/** The poll interval never grows past this — a stalled bar needs a live signal. */
const MAX_POLL_INTERVAL_MS = 10_000;
/**
 * Stop polling after this long without a status response. A large video can
 * spend longer in the processing queue while the server keeps reporting it.
 */
const DEFAULT_PROCESSING_TIMEOUT_MS = 30 * 60_000;

function cancelledError(): ApiError {
  return new ApiError({ status: 0, code: UPLOAD_CANCELLED_CODE, message: "upload cancelled" });
}

function isCancelled(err: unknown): boolean {
  return err instanceof ApiError && err.status === 0 && err.code === UPLOAD_CANCELLED_CODE;
}

// The same chunk and completion are safe to replay after a temporary failure.
function isRetriable(err: unknown): err is ApiError {
  return err instanceof ApiError && !isCancelled(err) && (err.status === 0 || err.status === 429 || err.status >= 500);
}

function uploadRetryDelay(err: ApiError, backoff: number): number {
  if (err.status !== 429 || !err.retryAfter) return backoff;
  const hint = err.retryAfter.trim();
  const delay = /^\d+$/.test(hint) ? Number(hint) * 1_000 : Date.parse(hint) - Date.now();
  // Preserve the resumable session for a later retry if the server requires a
  // long wait. Clamping the delay would retry before that window has elapsed.
  if (delay > 5 * 60_000) throw err;
  return Number.isNaN(delay) ? backoff : Math.max(backoff, delay);
}

// --- localStorage session store ---------------------------------------------

function readStore(): StoredUploadSession[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as StoredUploadSession[]) : [];
  } catch {
    return [];
  }
}

function writeStore(list: StoredUploadSession[]): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(list));
  } catch {
    // A full/blocked storage is non-fatal — resume is a best-effort nicety.
  }
}

// Drop expired sessions (and de-dupe on uploadId) whenever the store is touched.
function prune(list: StoredUploadSession[]): StoredUploadSession[] {
  const now = Date.now();
  const seen = new Set<string>();
  const kept: StoredUploadSession[] = [];
  for (const s of list) {
    if (seen.has(s.uploadId)) continue;
    const expiry = Date.parse(s.expiresAt);
    if (!Number.isNaN(expiry) && expiry <= now) continue;
    seen.add(s.uploadId);
    kept.push(s);
  }
  return kept;
}

/** rememberUploadSession records an open session so it can survive a refresh. */
export function rememberUploadSession(s: StoredUploadSession): void {
  const list = prune(readStore()).filter((x) => x.uploadId !== s.uploadId);
  list.push(s);
  writeStore(list);
}

/** forgetUploadSession drops a session once it is completed or abandoned. */
export function forgetUploadSession(uploadId: string): void {
  writeStore(prune(readStore()).filter((x) => x.uploadId !== uploadId));
}

/**
 * findResumableUploadSession returns a non-expired remembered session whose
 * filename + size match the given file (the resume match key), or null.
 */
export function findResumableUploadSession(file: { name: string; size: number }): StoredUploadSession | null {
  const pruned = prune(readStore());
  // Persist the prune so expired entries do not accumulate.
  writeStore(pruned);
  return pruned.find((s) => s.filename === file.name && s.size === file.size) ?? null;
}

// --- chunk transport ---------------------------------------------------------

// abortableDelay resolves after ms, or rejects as a cancellation if aborted.
function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(cancelledError());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(cancelledError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

// --- orchestration -----------------------------------------------------------

export interface ResumableUploadOptions {
  /** Byte progress across all workers, falling back to acknowledged chunks. */
  onProgress?: (progress: UploadProgress) => void;
  /** Abort to cancel all in-flight requests. */
  signal?: AbortSignal;
  /** Per-chunk transient-failure retries before failing honestly (default 3). */
  chunkRetries?: number;
  /** Base backoff between chunk retries in ms; doubles each retry (default 500). */
  retryBaseMs?: number;
  /**
   * An existing session status to resume from (its received_chunks are skipped)
   * instead of opening a new session — the "Resume upload" path.
   */
  resume?: UploadStatusResponse;
  /**
   * Called with the upload id as soon as the session is opened (or resumed), so
   * a caller can DELETE the session if it later cancels.
   */
  onSessionOpened?: (uploadId: string) => void;
  /** Wait for caller metadata to persist before finalization can publish the draft. */
  beforeComplete?: () => Promise<void>;
  /**
   * A precomputed file fingerprint to send on session create. When omitted it is
   * computed from the file (SHA-256 over size + first/last 1 MiB). Ignored on a
   * resume (no new session is opened). Lets a caller that already fingerprinted
   * the file (e.g. to match it against GET /me/uploads) avoid recomputing it.
   */
  fingerprint?: string;
  /**
   * "replace" opens the session via POST /videos/{id}/replace-session, so
   * completion REPLACES the published video's source instead of publishing a
   * draft (config-parity W14). Replace sessions are NOT remembered in
   * localStorage — an interrupted replacement is simply restarted (the server
   * sweeper collects the abandoned session), keeping the resume-match logic
   * scoped to plain uploads. Default "upload".
   */
  mode?: "upload" | "replace";
  /**
   * How long to wait between polls of the session while the server finalises
   * (default 2s, then mild backoff up to 10s). Tests pass 0.
   */
  pollIntervalMs?: number;
  /**
   * Optional overall cap on the server-side processing phase. Past it
   * the promise rejects with UPLOAD_PROCESSING_TIMEOUT_CODE rather than polling
   * forever; the bytes are safely stored either way.
   */
  processingTimeoutMs?: number;
}

/**
 * What a finished resumable upload resolves to: the finalised video, read back
 * once the server reports the session completed.
 *
 * It used to be the completion response's { video, file } pair. The completion
 * response is now the session's state, so the video is fetched — and `file` is
 * dropped because nothing consumed it.
 */
export interface ResumableUploadResult {
  video: Video;
}

function emit(
  onProgress: ResumableUploadOptions["onProgress"],
  loaded: number,
  total: number,
  phase: "uploading" | "processing" = "uploading",
  bytesPerSecond?: number,
): void {
  if (!onProgress) return;
  const percent = total > 0 ? Math.min(loaded < total ? 99 : 100, Math.round((loaded / total) * 100)) : 0;
  const estimate = bytesPerSecond && bytesPerSecond > 0 && loaded < total
    ? { bytesPerSecond, remainingSeconds: Math.ceil((total - loaded) / bytesPerSecond) }
    : undefined;
  onProgress({ loaded, total, percent, phase, ...estimate });
}

// Only the signing POST uses Vidra authentication. Do not log or store grants.
async function putDirect(
  id: string, n: number, chunk: Blob, signal: AbortSignal, onUploadProgress: (bytes: number) => void,
) {
  const hash = await crypto.subtle.digest("SHA-256", await chunk.arrayBuffer());
  const sha256 = btoa(String.fromCharCode(...new Uint8Array(hash)));
  signal.throwIfAborted();
  const body: components["schemas"]["SignUploadPartRequest"] = { sha256 };
  const { url } = await apiRequest<components["schemas"]["SignUploadPartResponse"]>(
    `/api/v1/uploads/${encodeURIComponent(id)}/parts/${n}/sign`, { method: "POST", body, signal },
  );
  const target = URL.parse(url);
  if (!target || target.username || target.password || target.origin === globalThis.location?.origin ||
      !(target.protocol === "https:" || (target.protocol === "http:" && ["localhost", "127.0.0.1"].includes(target.hostname)))) {
    throw new ApiError({ status: 400, code: "invalid_upload_url", message: "Invalid storage endpoint" });
  }
  const header = "x-amz-checksum-sha256";
  const res = await sendBlob(url, { [header]: sha256 }, chunk, {
    method: "PUT", credentials: "omit", signal, onUploadProgress,
  }).catch(() => null);
  if (!res?.ok) {
    // A storage 403 can be an expired signature. Retry with a fresh grant.
    const status = !res || res.status === 403 || res.status === 408 ? 0 : res.status;
    throw new ApiError({ status, code: "upload_part_failed", message: "Storage did not accept the part",
      retryAfter: res?.headers.get("Retry-After") ?? undefined });
  }
  if (res.headers.get(header) !== sha256) {
    throw new ApiError({ status: 422, code: "upload_checksum_mismatch", message: "Could not verify the uploaded part" });
  }
  return { received_chunks: [n] };
}

// putChunkWithRetry sends one chunk, retrying transient failures with backoff.
async function putChunkWithRetry(
  uploadId: string,
  n: number,
  chunk: Blob,
  opts: ResumableUploadOptions,
  shared: { direct?: boolean; window: UploadWindow; until: number; halt?: ApiError; received: ReadonlySet<number> },
  onUploadProgress?: (loaded: number) => void,
): Promise<Pick<UploadStatusResponse, "received_chunks"> | undefined> {
  const retries = opts.chunkRetries ?? 3;
  const base = opts.retryBaseMs ?? 500;
  let lastErr: unknown;
  for (let attempt = 0; attempt < retries; attempt++) {
    // A 429 applies to this upload, including queued requests.
    while (shared.until > Date.now()) await abortableDelay(shared.until - Date.now(), opts.signal);
    if (opts.signal?.aborted) throw cancelledError();
    // The other response can confirm a PUT whose own reply was lost.
    if (shared.received.has(n)) return;
    try {
      const result = await withUploadWatchdog(opts.signal, async (signal, progress) => {
        // Another file can occupy all tab slots while our session advances.
        if (shared.halt) throw shared.halt;
        if (shared.received.has(n)) return;
        if (shared.until > Date.now()) return null;
        const start = performance.now();
        const path = `/api/v1/uploads/${encodeURIComponent(uploadId)}/chunks/${n}`;
        try {
          const status = shared.direct ? await putDirect(uploadId, n, chunk, signal, progress) : await apiRequest<UploadStatusResponse>(path, {
            method: "PUT", body: chunk, signal, onUploadProgress: progress,
          });
          if (!signal.aborted) shared.window.acknowledge(chunk.size, performance.now() - start);
          return status;
        } catch (err) {
          // Publish the cooldown before releasing the slot to the next waiter.
          if (!signal.aborted && err instanceof ApiError && err.status === 429) {
            try {
              const delay = uploadRetryDelay(err, base * 2 ** attempt);
              shared.until = Math.max(shared.until, Date.now() + delay);
            } catch {
              shared.halt = err;
            }
          }
          throw err;
        }
      }, onUploadProgress);
      if (result !== null) return result;
      attempt--; // Queued during a cooldown. No PUT was sent.
    } catch (err) {
      if (opts.signal?.aborted) throw cancelledError();
      if (isCancelled(err)) throw err;
      if (!isRetriable(err)) throw err;
      shared.window.backOff();
      if (shared.received.has(n)) return;
      lastErr = err;
      if (shared.halt) throw shared.halt;
      if (attempt < retries - 1 && err.status !== 429) await abortableDelay(base * 2 ** attempt, opts.signal);
    }
  }
  // Retries exhausted: surface the last transient failure honestly. The session
  // is left intact (recorded) so re-picking the same file can resume it.
  throw lastErr instanceof ApiError
    ? lastErr
    : new ApiError({ status: 0, code: "network_error", message: "the upload failed after several retries" });
}

// completeWithRetry POSTs the completion, retrying transient failures on the
// same terms a chunk gets. It is now safe to retry for two reasons the old
// synchronous endpoint could not offer: the call is CHEAP (it validates and
// enqueues, nothing more), and it is IDEMPOTENT (a second POST for a session
// already queued/processing returns the current state instead of running the
// pipeline twice). Losing the response to a transient blip used to strand an
// upload that had already transferred every byte.
async function completeWithRetry(
  uploadId: string,
  opts: ResumableUploadOptions,
): Promise<UploadStatusResponse> {
  const retries = opts.chunkRetries ?? 3;
  const base = opts.retryBaseMs ?? 500;
  let lastErr: unknown;
  for (let attempt = 0; attempt < retries; attempt++) {
    if (opts.signal?.aborted) throw cancelledError();
    try {
      return await api.completeUploadSession(uploadId);
    } catch (err) {
      if (isCancelled(err)) throw err;
      if (!isRetriable(err)) throw err;
      lastErr = err;
      if (attempt < retries - 1) await abortableDelay(uploadRetryDelay(err, base * 2 ** attempt), opts.signal);
    }
  }
  throw lastErr instanceof ApiError
    ? lastErr
    : new ApiError({ status: 0, code: "network_error", message: "could not complete the upload" });
}

/**
 * legacyCompletionVideo recognises a PRE-ASYNC backend's completion response.
 *
 * Before the completion queue, POST .../complete ran the whole pipeline inline
 * and answered 201 with { video, file }. This client speaks the new contract, but
 * the frontend and the API deploy separately — and rolling core back to the
 * previous release is meant to be a tag flip. Recognising the old shape means
 * the new frontend keeps working against an old (or rolled-back) core instead of
 * telling every creator their upload vanished, and it makes "frontend first" a
 * safe deploy order.
 *
 * Returns the finalised video when the body is the legacy shape, else null.
 */
function legacyCompletionVideo(body: unknown): Video | null {
  const video = (body as { video?: unknown } | null | undefined)?.video;
  if (video && typeof video === "object" && typeof (video as Video).id === "string") {
    return video as Video;
  }
  return null;
}

/**
 * awaitFinalized polls the session until the server has finished with it.
 *
 * The states it walks are queued → processing → completed | failed. A poll that
 * fails transiently is NOT fatal: the bytes are already stored and the job is
 * already queued, so a network blip mid-poll must not be reported as a failed
 * upload — it just costs another interval. A 4xx (the session vanished, or the
 * caller lost access) is fatal.
 *
 * The interval backs off mildly so a long transcode-heavy queue does not turn
 * into hundreds of requests. A prolonged loss of contact ends polling, while
 * a server-confirmed running job keeps its processing status.
 */
async function awaitFinalized(
  uploadId: string,
  first: UploadStatusResponse,
  opts: ResumableUploadOptions,
): Promise<UploadStatusResponse> {
  const base = opts.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const now = Date.now();
  const deadline = opts.processingTimeoutMs === undefined ? Infinity : now + opts.processingTimeoutMs;
  let lastConfirmedAt = now;
  let status = first;
  let wait = base;
  let consecutivePollErrors = 0;

  while (status.state === "queued" || status.state === "processing") {
    if (opts.signal?.aborted) throw cancelledError();
    if (Date.now() > deadline || (consecutivePollErrors > 0 && Date.now() - lastConfirmedAt > DEFAULT_PROCESSING_TIMEOUT_MS)) {
      throw new ApiError({
        status: 0,
        code: UPLOAD_PROCESSING_TIMEOUT_CODE,
        message:
          "the upload is taking longer than expected to process — it may still finish; check Your videos in a few minutes",
      });
    }
    await abortableDelay(wait, opts.signal);
    try {
      status = await api.getUploadSession(uploadId, opts.signal);
      lastConfirmedAt = Date.now();
      consecutivePollErrors = 0;
    } catch (err) {
      if (isCancelled(err)) throw err;
      // A 4xx means the session is genuinely gone/inaccessible; anything else is
      // transient and the job is still queued server-side.
      if (err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 429) throw err;
      consecutivePollErrors += 1;
      logger.warn("upload status poll failed", {
        upload_id: uploadId,
        consecutive_errors: consecutivePollErrors,
      });
    }
    wait = Math.min(Math.round(wait * 1.5) || base, MAX_POLL_INTERVAL_MS);
  }

  if (status.state === "failed") {
    throw new ApiError({
      status: 0,
      code: UPLOAD_FAILED_CODE,
      message:
        status.failure_reason.trim() !== ""
          ? status.failure_reason
          : "the upload could not be processed",
    });
  }
  if (status.state !== "completed") {
    // "active" (never accepted) or "cancelled" (dropped underneath us).
    throw new ApiError({
      status: 0,
      code: UPLOAD_FAILED_CODE,
      message: "the upload is no longer available",
    });
  }
  return status;
}

/**
 * resumableUpload runs the full chunked upload for `file` against video
 * `videoId` and resolves with the finalised video. It opens a session (or
 * resumes the one in `opts.resume`), PUTs the missing chunks with retry,
 * completes (202), then polls the session until the server has finished
 * assembling and processing the file and reads the video back.
 *
 * On success the remembered session is forgotten. A server-side failure rejects
 * with UPLOAD_FAILED_CODE carrying the server's own reason; a cancellation
 * (aborted signal) rejects with the cancellation ApiError and leaves cleanup to
 * the caller. Note that a resolved video may still be state "failed" — the
 * session completing means the pipeline RAN, not that the probe liked the file,
 * exactly as before.
 */
export async function resumableUpload(
  videoId: string,
  file: File,
  opts: ResumableUploadOptions = {},
): Promise<ResumableUploadResult> {
  if (opts.signal?.aborted) throw cancelledError();

  let uploadId: string;
  let direct = opts.resume?.direct_upload;
  let chunkSize: number;
  let totalChunks: number;
  let received: Set<number>;
  let bytesReceived: number;

  if (opts.resume) {
    uploadId = opts.resume.upload_id;
    chunkSize = opts.resume.chunk_size;
    totalChunks = opts.resume.total_chunks;
    received = new Set(opts.resume.received_chunks);
    bytesReceived = opts.resume.bytes_received;
  } else {
    // The opaque fingerprint lets the server answer "am I already uploading this
    // exact file?" for cross-refresh / cross-device resume (GET /me/uploads).
    const fileFingerprint = opts.fingerprint ?? (await computeFileFingerprint(file));
    if (opts.signal?.aborted) throw cancelledError();
    const open = opts.mode === "replace" ? api.createReplaceSession : api.createUploadSession;
    const session = await open(videoId, {
      size: file.size,
      filename: file.name,
      file_fingerprint: fileFingerprint,
      direct_upload: typeof XMLHttpRequest !== "undefined" && !!globalThis.crypto?.subtle,
    });
    direct = session.direct_upload;
    uploadId = session.upload_id;
    chunkSize = session.chunk_size;
    totalChunks = session.total_chunks;
    received = new Set();
    bytesReceived = 0;
    if (opts.mode !== "replace") {
      rememberUploadSession({
        uploadId,
        videoId,
        filename: file.name,
        size: file.size,
        fileFingerprint,
        expiresAt: session.expires_at,
      });
    }
  }

  opts.onSessionOpened?.(uploadId);

  // Show the starting point immediately (0 for a fresh upload, the resumed
  // byte count for a resume) so the bar is accurate before the first chunk.
  emit(opts.onProgress, bytesReceived, file.size);

  const group = new AbortController();
  const cancel = () => group.abort();
  opts.signal?.addEventListener("abort", cancel, { once: true });
  const workerOpts = { ...opts, signal: group.signal };
  const shared = { direct, until: 0, received, window: new UploadWindow() };
  const pending = new Map<number, number>();
  // Sample once per second, not per browser event. Keep five intervals so
  // ordinary acknowledgement gaps are smoothed and a stall clears the ETA.
  const samples = [{ time: performance.now(), loaded: bytesReceived }];
  let rate = 0;
  function report(sample = false) {
    if (group.signal.aborted) return;
    let loaded = bytesReceived;
    for (const bytes of pending.values()) loaded += bytes;
    if (sample) {
      const time = performance.now();
      const first = samples[0];
      const elapsed = time - first.time;
      rate = elapsed > 0 ? (loaded - first.loaded) * 1000 / elapsed : 0;
      samples.push({ time, loaded });
      if (samples.length > 5) samples.shift();
    }
    // Sending the last byte to the network isn't a storage acknowledgement.
    const shown = bytesReceived < file.size ? Math.min(loaded, file.size - 1) : file.size;
    emit(opts.onProgress, shown, file.size, "uploading", loaded < file.size ? rate : undefined);
  }
  const timer = opts.onProgress ? setInterval(() => report(true), 1000) : undefined;
  try {
    await shared.window.run(totalChunks, received, async n => {
      if (group.signal.aborted || opts.signal?.aborted) throw cancelledError();
      const start = n * chunkSize;
      const chunk = file.slice(start, start + chunkSize);
      const progress = (bytes: number) => {
        // Keep each index's high-water mark across network and auth retries.
        if (group.signal.aborted || received.has(n) || bytes <= (pending.get(n) ?? 0)) return;
        pending.set(n, bytes);
      };
      const status = await putChunkWithRetry(
        uploadId, n, chunk, workerOpts, shared, opts.onProgress ? progress : undefined,
      );
      if (group.signal.aborted) throw cancelledError();
      if (!status) return;
      // Snapshots may arrive out of order. Merge indices rather than letting
      // an older bytes_received rewind progress or double count a retry.
      for (const index of status.received_chunks) {
        if (received.has(index)) continue;
        received.add(index);
        pending.delete(index);
        bytesReceived += Math.min(chunkSize, file.size - index * chunkSize);
      }
      report();
    });
  } finally {
    clearInterval(timer);
    // Reject with the original failure. A cancellation error here would make
    // Studio delete the session the user needs in order to resume.
    group.abort();
    opts.signal?.removeEventListener("abort", cancel);
  }

  if (opts.signal?.aborted) throw cancelledError();

  await opts.beforeComplete?.();
  if (opts.signal?.aborted) throw cancelledError();

  // Every byte is on the server — the bar reads 100% from here, and the phase
  // becomes "processing" so the UI stops implying bytes are still moving.
  emit(opts.onProgress, file.size, file.size);
  emit(opts.onProgress, file.size, file.size, "processing");

  const accepted = await completeWithRetry(uploadId, opts);
  // A pre-async backend finalised inline and answered with the video itself.
  const legacy = legacyCompletionVideo(accepted);
  if (legacy) {
    forgetUploadSession(uploadId);
    return { video: legacy };
  }
  const finished = await awaitFinalized(uploadId, accepted, opts);
  // Only now is the session finished with: forgetting it earlier would drop the
  // resume record while the server could still fail the finalize.
  forgetUploadSession(uploadId);
  // The session says the pipeline ran; the VIDEO says what it decided.
  const video = await api.getVideo(finished.video_id, undefined, opts.signal);
  return { video };
}
