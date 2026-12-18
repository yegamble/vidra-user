import { ApiError } from "./client";
import { UPLOAD_CANCELLED_CODE } from "./upload";

const MAX_PUTS = 4;
const STALL_MS = 60_000;

// Grow by one after a full window of fast, acknowledged chunks. Count the
// storage round trip too. On congestion let outstanding PUTs drain naturally.
export class UploadWindow {
  private limit = 2;
  private fast = 0;

  backOff() {
    this.limit = Math.max(1, Math.floor(this.limit / 2));
    this.fast = 0;
  }

  acknowledge(bytes: number, ms: number) {
    if (bytes < 512 * 1024) return; // A short tail mostly measures round-trip latency.
    const rate = bytes * 1000 / Math.max(1, ms);
    if (rate < 256 * 1024) this.backOff();
    else if (rate < 1024 ** 2) this.fast = 0;
    else if (++this.fast >= this.limit) {
      this.limit = Math.min(MAX_PUTS, this.limit + 1);
      this.fast = 0;
    }
  }

  run(count: number, received: ReadonlySet<number>, put: (index: number) => Promise<void>): Promise<void> {
    let next = 0, active = 0, stopped = false;
    return new Promise((resolve, reject) => {
      const pump = () => {
        while (!stopped && active < this.limit && next < count) {
          if (received.has(next)) { next++; continue; }
          active++;
          put(next++).then(
            () => { active--; pump(); },
            error => { stopped = true; reject(error); },
          );
        }
        if (active === 0) resolve();
      };
      pump();
    });
  }
}

// A tab shares four slots across files. Release before retry backoff so
// one rate-limited file cannot block another. Hand the slot to the oldest waiter.
let active = 0;
const waiting = new Set<() => void>();

export async function withUploadWatchdog<T>(
  parent: AbortSignal | undefined,
  send: (signal: AbortSignal, progress: (loaded: number) => void) => Promise<T>,
  onProgress?: (loaded: number) => void,
): Promise<T> {
  const idle = new AbortController();
  const signal = parent ? AbortSignal.any([parent, idle.signal]) : idle.signal;
  const cancelled = () => new ApiError({ status: 0, code: UPLOAD_CANCELLED_CODE, message: "upload cancelled" });
  if (signal.aborted) throw cancelled();
  if (active < MAX_PUTS) active++;
  else await new Promise<void>((resolve, reject) => {
    const abort = () => { waiting.delete(start); reject(cancelled()); };
    const start = () => { signal.removeEventListener("abort", abort); resolve(); };
    waiting.add(start);
    signal.addEventListener("abort", abort, { once: true });
  });

  let timer: ReturnType<typeof setTimeout>;
  let last = 0;
  let closed = false;
  let abort: (() => void) | undefined;
  const reset = () => setTimeout(() => idle.abort(), STALL_MS);
  const progress = (loaded: number) => {
    if (closed || signal.aborted) return;
    if (loaded > last) {
      clearTimeout(timer);
      timer = reset();
    }
    last = loaded;
    onProgress?.(loaded);
  };
  timer = reset();
  try {
    if (signal.aborted) throw cancelled();
    // Reject even if the transport is waiting for a shared auth refresh.
    return await new Promise<T>((resolve, reject) => {
      abort = () => reject(parent?.aborted ? cancelled() : new ApiError({
        status: 0, code: "upload_stalled", message: "upload stopped making progress",
      }));
      signal.addEventListener("abort", abort, { once: true });
      send(signal, progress).then(resolve, reject);
    });
  } finally {
    closed = true;
    if (abort) signal.removeEventListener("abort", abort);
    clearTimeout(timer);
    const first = waiting.values().next().value;
    if (first) { waiting.delete(first); first(); }
    else active--;
  }
}
