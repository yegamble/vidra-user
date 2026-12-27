import { requestId } from "./request-id";
import { absoluteApiBaseUrl } from "@/lib/config";
import { logger } from "@/lib/logger";
import { activeTraceFields, injectTraceContext } from "@/lib/observability/trace";

import { captureAuthSession, getAccessToken, notifySessionExpired } from "./auth-store";
import type {
  ApiErrorEnvelope,
  AuthResponse,
  FieldError,
  MailSendFailureReason,
  RefreshRequest,
} from "./types";

/**
 * ApiError is thrown for any non-2xx response. It carries the backend's stable
 * error `code`, the HTTP `status`, the correlating `request_id`, and field-level
 * validation problems (on 422). Callers branch on `code`/`status`.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId?: string;
  readonly retryAfter?: string;
  readonly fields?: FieldError[];
  /**
   * The video a `password_required` 401 refers to. Core sends it ONLY on that
   * code, and it is what lets an unlock prompt reached by short code find the
   * uuid that POST /videos/{id}/unlock is keyed on.
   */
  readonly videoId?: string;
  /**
   * How an outbound mail send failed. Core sends it ONLY on `mail_test_failed`
   * (502). Parsed here rather than at the one call site because the envelope is
   * consumed through this class everywhere else too — a component reaching into
   * a raw response body would be the second parser of the same field.
   */
  readonly mailReason?: MailSendFailureReason;
  /** The SMTP port that failed, alongside `mailReason`. Absent for API providers. */
  readonly mailPort?: number;
  /** When a suspension ends and why, sent ONLY on `account_suspended` (403). */
  readonly suspendedUntil?: string;
  readonly suspensionReason?: string;
  /** Why staff banned the account, sent ONLY on `account_banned` (403). */
  readonly banReason?: string;
  /** Opens /appeal for that one action; on those two codes, when it is offered. */
  readonly appealToken?: string;

  constructor(args: {
    status: number;
    code: string;
    message: string;
    requestId?: string;
    retryAfter?: string;
    fields?: FieldError[];
    videoId?: string;
    mailReason?: MailSendFailureReason;
    mailPort?: number;
    suspendedUntil?: string;
    suspensionReason?: string;
    banReason?: string;
    appealToken?: string;
  }) {
    super(args.message);
    this.name = "ApiError";
    this.status = args.status;
    this.code = args.code;
    this.requestId = args.requestId;
    this.retryAfter = args.retryAfter;
    this.fields = args.fields;
    this.videoId = args.videoId;
    this.mailReason = args.mailReason;
    this.mailPort = args.mailPort;
    this.suspendedUntil = args.suspendedUntil;
    this.suspensionReason = args.suspensionReason;
    this.banReason = args.banReason;
    this.appealToken = args.appealToken;
  }
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  /** Bytes sent for this Blob attempt, starting at zero on each replay. */
  onUploadProgress?: (loaded: number) => void;
  /** Bearer token for authenticated calls. Never logged. */
  token?: string;
  signal?: AbortSignal;
  /**
   * Cookie policy for the request. ONLY the auth endpoints that manage the
   * httpOnly `vidra_refresh` cookie (register/login/refresh/logout) pass
   * "include"; every other call stays cookie-free so credentials are never
   * sent where they are not needed.
   */
  credentials?: RequestCredentials;
  /**
   * Set false to opt out of the automatic silent-refresh-and-retry on 401.
   * Used by the session-management endpoints themselves (login/register/
   * refresh/logout), where a 401 is a real answer, never a stale access token.
   */
  retryOn401?: boolean;
  /**
   * Extra request headers merged in AFTER the built-in accept / content-type /
   * authorization / correlation headers (so those can never be overwritten) but
   * BEFORE trace-context injection. Used by the search/recommendation/event
   * calls to attach the anonymous X-Vidra-Session identifier; keep values ASCII
   * and PII-free — they are sent verbatim.
   */
  headers?: Record<string, string>;
  /**
   * Use fetch keepalive so the request survives a page unload/visibility change
   * (the search-event flush uses this, sendBeacon-style). keepalive bodies are
   * capped at ~64KB by the platform, which the ≤20-event batches never approach.
   */
  keepalive?: boolean;
}

const REFRESH_PATH = "/api/v1/auth/refresh";

function buildUrl(path: string, query?: RequestOptions["query"]): string {
  const url = new URL(absoluteApiBaseUrl() + path);
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) {
        url.searchParams.set(key, String(value));
      }
    }
  }
  return url.toString();
}

/**
 * apiErrorFromBody maps a backend error envelope (raw response text) + HTTP
 * status to an ApiError. Shared by the fetch client (below) and the XHR upload
 * path (upload.ts) so both transports surface identical errors.
 */
export function apiErrorFromBody(status: number, text: string, retryAfter?: string): ApiError {
  let code = "http_error";
  let message = `request failed with status ${status}`;
  let requestId: string | undefined;
  let fields: FieldError[] | undefined;
  let videoId: string | undefined;
  let mailReason: MailSendFailureReason | undefined;
  let mailPort: number | undefined;
  let suspendedUntil: string | undefined;
  let suspensionReason: string | undefined;
  let banReason: string | undefined;
  let appealToken: string | undefined;
  try {
    const body = JSON.parse(text) as Partial<ApiErrorEnvelope>;
    if (body.error) {
      code = body.error.code || code;
      message = body.error.message || message;
      requestId = body.error.request_id;
      fields = body.error.fields;
      videoId = body.error.video_id;
      mailReason = body.error.reason;
      mailPort = body.error.port;
      suspendedUntil = body.error.suspended_until;
      suspensionReason = body.error.suspension_reason;
      banReason = body.error.ban_reason;
      appealToken = body.error.appeal_token;
    }
  } catch {
    // Non-JSON or empty body — keep the generic message.
  }
  return new ApiError({
    status,
    retryAfter,
    code,
    message,
    requestId,
    fields,
    videoId,
    mailReason,
    mailPort,
    suspendedUntil,
    suspensionReason,
    banReason,
    appealToken,
  });
}

async function toApiError(res: Response): Promise<ApiError> {
  let text = "";
  try {
    text = await res.text();
  } catch {
    // An unreadable body — keep the generic message.
  }
  return apiErrorFromBody(res.status, text, res.headers.get("Retry-After") ?? undefined);
}

// Fetch has no upload events. Adapt XHR to the same response parser and
// auth retry path so observing a chunk doesn't change error handling.
export async function sendBlob(
  url: string, headers: Record<string, string>, body: Blob, opts: RequestOptions,
): Promise<Response> {
  const xhr = new XMLHttpRequest();
  xhr.upload.onprogress = (e) => opts.onUploadProgress?.(e.loaded);
  xhr.open(opts.method ?? "GET", url);
  xhr.withCredentials = opts.credentials === "include";
  for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
  const abort = () => xhr.abort();
  try {
    await new Promise<void>((resolve, reject) => {
      xhr.onload = () => resolve();
      xhr.onabort = xhr.onerror = xhr.ontimeout = () => reject(new Error("Upload interrupted"));
      opts.onUploadProgress?.(0);
      opts.signal?.throwIfAborted();
      opts.signal?.addEventListener("abort", abort, { once: true });
      xhr.send(body);
    });
  } finally {
    opts.signal?.removeEventListener("abort", abort);
  }
  const responseHeaders = new Headers();
  for (const name of ["Retry-After", "x-amz-checksum-sha256"]) {
    const value = xhr.getResponseHeader(name);
    if (value) responseHeaders.set(name, value);
  }
  return new Response(xhr.responseText || null, { status: xhr.status, headers: responseHeaders });
}

// doRequest performs one HTTP round trip (no retry logic) with the given
// bearer token (null = anonymous). See apiRequest for the public wrapper.
async function doRequest<T>(
  path: string,
  opts: RequestOptions,
  token: string | null,
): Promise<T> {
  const method = opts.method ?? "GET";
  const url = buildUrl(path, opts.query);
  const correlationId = requestId();

  const headers: Record<string, string> = {
    accept: "application/json",
    "x-correlation-id": correlationId,
  };
  let body: BodyInit | undefined;
  if (typeof FormData !== "undefined" && opts.body instanceof FormData) {
    body = opts.body; // The browser supplies the multipart boundary.
  } else if (typeof Blob !== "undefined" && opts.body instanceof Blob) {
    body = opts.body; // A file slice can be streamed again after token renewal.
    headers["content-type"] = "application/octet-stream";
  } else if (opts.body !== undefined) {
    body = JSON.stringify(opts.body);
    headers["content-type"] = "application/json";
  }
  if (token) {
    headers.authorization = `Bearer ${token}`;
  }
  // Caller-supplied headers (e.g. X-Vidra-Session): merged after the built-in
  // headers so they cannot clobber accept/content-type/authorization/
  // correlation, but before trace injection.
  if (opts.headers) {
    for (const [key, value] of Object.entries(opts.headers)) {
      const lower = key.toLowerCase();
      if (
        lower === "accept" ||
        lower === "content-type" ||
        lower === "authorization" ||
        lower === "x-correlation-id"
      ) {
        continue;
      }
      headers[key] = value;
    }
  }
  // Inject the W3C `traceparent` for the active span so this call and its
  // vidra-core handling share one trace (no-op when OTel is off — the X-
  // Correlation-ID above is then the sole correlation carrier). Runs after our
  // own headers so it only adds trace-context keys, never overwrites them.
  injectTraceContext(headers);

  let res: Response;
  try {
    const init: RequestInit = {
      method,
      headers,
      body,
      signal: opts.signal,
      ...(opts.credentials ? { credentials: opts.credentials } : {}),
      ...(opts.keepalive ? { keepalive: true } : {}),
    };
    res = opts.onUploadProgress && typeof XMLHttpRequest !== "undefined" &&
      body instanceof Blob && opts.credentials !== "omit" && !opts.keepalive
      ? await sendBlob(url, headers, body, opts)
      : await fetch(url, init);
  } catch (cause) {
    logger.error("api request network error", {
      method,
      path,
      correlation_id: correlationId,
      ...activeTraceFields(),
      error: cause instanceof Error ? cause.message : String(cause),
    });
    throw new ApiError({
      status: 0,
      code: "network_error",
      message: "could not reach the server",
    });
  }

  if (!res.ok) {
    const err = await toApiError(res);
    logger.warn("api request failed", {
      method,
      path,
      status: err.status,
      error_code: err.code,
      correlation_id: correlationId,
      ...activeTraceFields(),
      request_id: err.requestId,
    });
    throw err;
  }

  // 204 No Content never carries a body. A 202 Accepted may (register →
  // {status:"pending"} when the instance requires approval) or may not (the
  // enumeration-safe password-reset request) — parse the body when present.
  if (res.status === 204) {
    return undefined as T;
  }
  if (res.status === 202) {
    const text = await res.text();
    if (!text) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      return undefined as T;
    }
  }
  return (await res.json()) as T;
}

// The single in-flight silent refresh. Concurrent 401s (or a 401 racing the
// boot restore) share one rotation — the backend treats reuse of an
// already-rotated refresh token as compromise, so exactly-once matters.
let refreshInFlight: { epoch: number; promise: Promise<AuthResponse | null> } | null = null;

/**
 * restoreSession attempts one silent cookie-mode refresh: POST /auth/refresh
 * with credentials included and NO body token — the httpOnly `vidra_refresh`
 * cookie is the sole carrier. On success the rotated access token is stored
 * in memory (never localStorage) and the AuthResponse returned; on any
 * failure (no cookie, dead cookie, network) it resolves null — signed out,
 * never an error. Used by AuthProvider on boot and by the 401 retry below.
 */
export function restoreSession(): Promise<AuthResponse | null> {
  const session = captureAuthSession();
  if (refreshInFlight?.epoch !== session.epoch) {
    const promise = (async () => {
      try {
        const rotate = async () => {
          if (!session.isCurrent()) return null;
          const body: RefreshRequest = { cookie_mode: true };
          const res = await doRequest<AuthResponse>(
            REFRESH_PATH,
            { method: "POST", body, credentials: "include", signal: session.signal },
            null,
          );
          return session.rotateToken(res.token) ? res : null;
        };
        // The cookie is shared across tabs, unlike refreshInFlight. Wait for
        // another tab's Set-Cookie before sending ours: replaying its previous
        // token causes the backend to revoke the user's sessions.
        const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
        return locks ? await locks.request("vidra-refresh-cookie", rotate) : await rotate();
      } catch {
        return null;
      }
    })();
    const flight = { epoch: session.epoch, promise };
    refreshInFlight = flight;
    void promise.finally(() => { if (refreshInFlight === flight) refreshInFlight = null; });
  }
  return refreshInFlight.promise;
}

/**
 * apiRequest performs a typed JSON call to vidra-core. It attaches an
 * X-Correlation-ID (so frontend and backend logs line up; W3C traceparent is
 * added with the OTel slice), maps the error envelope to ApiError, and returns
 * the parsed body. The Authorization header and token are never logged.
 *
 * Token expiry: when a call made with the STORED access token gets a 401, one
 * silent cookie-mode refresh runs and the request is retried once with the
 * rotated token. A failed refresh — or a second 401 — signs the session out
 * (notifySessionExpired) and rethrows. Calls with an explicit per-call `token`
 * and the session-management endpoints (retryOn401: false) are never retried.
 */
export async function apiRequest<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const session = captureAuthSession();
  const token = opts.token ?? getAccessToken();
  const usedStoredToken = opts.token === undefined && token !== null;
  const boundToSession = usedStoredToken || opts.credentials === "include";
  const accept = (response: T): T => {
    if (boundToSession && !session.isCurrent()) throw new Error("The signed-in account changed.");
    return response;
  };
  try {
    return accept(await doRequest<T>(path, opts, token));
  } catch (err) {
    const retriable =
      err instanceof ApiError &&
      err.status === 401 &&
      usedStoredToken &&
      opts.retryOn401 !== false;
    if (!retriable || !session.isCurrent()) throw err;

    // Another PUT may already have rotated this session while our 401 was in transit.
    const latest = getAccessToken();
    const restored = latest && latest !== token ? { token: latest } : await restoreSession();
    if (!session.isCurrent()) throw err;
    if (!restored) {
      // The refresh cookie is gone/dead too — the session is over.
      notifySessionExpired();
      throw err;
    }
    try {
      return accept(await doRequest<T>(path, opts, restored.token));
    } catch (retryErr) {
      if (retryErr instanceof ApiError && retryErr.status === 401 && session.isCurrent()) {
        // Still unauthorized with a freshly rotated token: sign out for real.
        notifySessionExpired();
      }
      throw retryErr;
    }
  }
}
