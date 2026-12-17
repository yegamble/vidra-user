import { afterEach, expect, it, vi } from "vitest";
import { accountDraftPrefix, captureE2EESession, setE2EEUser } from "./session";

afterEach(() => setE2EEUser(null));

it("only restores drafts from the current account and clears them on logout", () => {
  const a = accountDraftPrefix("a") + "c";
  const b = accountDraftPrefix("b") + "c";
  const tab: Record<string, unknown> = { [a]: "one", [b]: "two", other: "unrelated" };
  vi.stubGlobal("sessionStorage", { ...tab, removeItem(k: string) { delete tab[k]; } });
  try {
    setE2EEUser("a", "restore");
    expect(tab).toEqual({ [a]: "one", other: "unrelated" });
    setE2EEUser(null);
    expect(tab).toEqual({ other: "unrelated" });
  } finally { vi.unstubAllGlobals(); }
});

it("invalidates captured work on logout and account changes, while retaining token refreshes", () => {
  expect(() => captureE2EESession()).toThrow();
  setE2EEUser("a");
  const a = captureE2EESession();
  setE2EEUser("a");
  expect(() => a.assertCurrent()).not.toThrow();
  setE2EEUser("b");
  expect(() => a.assertCurrent()).toThrow();
  const b = captureE2EESession();
  setE2EEUser(null);
  setE2EEUser("b");
  expect(() => b.assertCurrent()).toThrow();
});
