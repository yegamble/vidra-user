// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// A page load: fresh modules over the tab's surviving storage. The session is
// restored silently, as AuthProvider does it after a reload.
async function pageLoad(user: string | null) {
  vi.resetModules();
  const session = await import("@/lib/e2ee/session");
  const drafts = await import("./drafts");
  if (user) session.setE2EEUser(user, "restore");
  return { ...session, ...drafts };
}
let page: Awaited<ReturnType<typeof pageLoad>>;
beforeEach(async () => { page = await pageLoad("alice"); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); sessionStorage.clear(); });

it("keeps unsent text per conversation and restores it after a reload, in this tab only", async () => {
  page.stashThreadDraft("c1", "  half a thought\n");
  page.stashThreadDraft("g/2", "for the group");
  expect(page.readThreadDraft("c1")).toBe("  half a thought\n");
  expect(page.readThreadDraft("other")).toBe("");
  expect(localStorage.length).toBe(0);

  page = await pageLoad("alice");
  expect(new Map(page.threadDraftBodies())).toEqual(new Map([["c1", "  half a thought\n"], ["g/2", "for the group"]]));
  // The store can also load after the session was restored.
  vi.resetModules();
  const session = await import("@/lib/e2ee/session");
  session.setE2EEUser("alice", "restore");
  expect((await import("./drafts")).readThreadDraft("g/2")).toBe("for the group");
});

it("tells the conversation list about every edit and forgets sent or cleared text", async () => {
  const seen: ReadonlyMap<string, string>[] = [];
  const stop = page.subscribeThreadDrafts(() => seen.push(page.threadDraftBodies()));
  page.stashThreadDraft("c1", "h");
  page.stashThreadDraft("c1", "hi");
  page.stashThreadDraft("c1", "   ");
  expect(seen.map(m => m.get("c1"))).toEqual(["h", "hi", undefined]);
  expect(new Set(seen).size).toBe(3);
  expect(sessionStorage.length).toBe(0);
  stop();
  page.stashThreadDraft("c1", "unheard");
  expect(seen).toHaveLength(3);
  expect((await pageLoad("alice")).readThreadDraft("c1")).toBe("unheard");
});

it("removes drafts on sign-out and never shows them to another account", async () => {
  page.stashThreadDraft("c1", "alice only");
  expect(sessionStorage.length).toBe(1);
  page.setE2EEUser("bob");
  expect(page.readThreadDraft("c1")).toBe("");
  expect(sessionStorage.length).toBe(0);
  page.stashThreadDraft("c1", "bob only");
  expect(page.readThreadDraft("c1")).toBe("bob only");
  page.setE2EEUser(null);
  expect(page.threadDraftBodies().size).toBe(0);
  expect(sessionStorage.length).toBe(0);
  // Signed out, there is nobody to keep text for.
  page.stashThreadDraft("c1", "nobody");
  expect(page.readThreadDraft("c1")).toBe("");
  // A reload into a different account does not inherit the tab's drafts.
  page = await pageLoad("alice");
  page.stashThreadDraft("c1", "alice again");
  expect((await pageLoad("bob")).readThreadDraft("c1")).toBe("");
  expect(sessionStorage.length).toBe(0);
});

it("never keeps more than the message limit", async () => {
  page.stashThreadDraft("c1", "x".repeat(5001));
  expect(page.readThreadDraft("c1")).toHaveLength(5000);
  expect((await pageLoad("alice")).readThreadDraft("c1")).toHaveLength(5000);
});

it("keeps typing in memory when storage is full or unavailable, without replaying stale text", async () => {
  page.stashThreadDraft("c1", "old");
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
  expect(() => page.stashThreadDraft("c1", "new")).not.toThrow();
  expect(page.readThreadDraft("c1")).toBe("new");
  expect(sessionStorage.length).toBe(0);
  vi.restoreAllMocks();
  expect((await pageLoad("alice")).readThreadDraft("c1")).toBe("");

  vi.stubGlobal("sessionStorage", undefined);
  page = await pageLoad("alice");
  expect(() => page.stashThreadDraft("c1", "no storage")).not.toThrow();
  expect(page.readThreadDraft("c1")).toBe("no storage");
});
