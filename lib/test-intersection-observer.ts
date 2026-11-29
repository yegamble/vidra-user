import { act } from "@testing-library/react";
import { vi, type Mock } from "vitest";

/**
 * TEST-ONLY `IntersectionObserver` for jsdom, which has none.
 *
 * It records every observer a component builds, so a test can report the most
 * recent one's target as in view by hand. One difference from the real thing
 * matters: a browser reports a target that is already in view as soon as it is
 * observed, and this never does. What depends on that (a tail that re-arms on a
 * sentinel still in view) is counted in the Chromium suite, e2e/search.spec.ts.
 *
 * ```ts
 * beforeEach(installIntersectionObserver);
 * afterEach(() => vi.unstubAllGlobals());
 * ```
 */
type Instance = { callback: IntersectionObserverCallback; disconnect: Mock<() => void> };

export const observers: Instance[] = [];

class RecordingIntersectionObserver {
  private self: Instance;
  constructor(callback: IntersectionObserverCallback) {
    this.self = { callback, disconnect: vi.fn() };
    observers.push(this.self);
  }
  observe() {}
  unobserve() {}
  disconnect() {
    this.self.disconnect();
  }
}

export function installIntersectionObserver(): void {
  observers.length = 0;
  vi.stubGlobal("IntersectionObserver", RecordingIntersectionObserver);
}

/** Report the most recently armed sentinel as scrolled into view. */
export function scrollSentinelIntoView(): void {
  const io = observers.at(-1);
  if (!io) throw new Error("no IntersectionObserver was constructed");
  act(() => {
    io.callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
  });
}
