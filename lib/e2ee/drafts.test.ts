// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setE2EEUser } from "./session";
import { IndexedDBStore } from "./store";

import {
  __resetEncryptedDraftsForTest,
  discardEncryptedDraft,
  draftBodies,
  draftSnapshot,
  prepareEncryptedDraft,
  readEncryptedDraft,
  restoreEncryptedDrafts,
  stashEncryptedDraft,
} from "./drafts";

describe("secure drafts after a reload", () => {
  const body = "  a private draft · 你好\n";
  beforeEach(async () => {
    vi.spyOn(IndexedDBStore.prototype, "draftKey").mockResolvedValue(crypto.getRandomValues(new Uint8Array(32)));
    setE2EEUser("alice");
    await prepareEncryptedDraft("c1");
    stashEncryptedDraft("c1", body, "1h");
  });
  afterEach(() => {
    setE2EEUser(null);
    vi.restoreAllMocks();
    sessionStorage.clear();
  });
  it("recovers exact text and timer without storing plaintext and forgets a sent draft", async () => {
    expect(sessionStorage.length).toBe(1);
    expect(JSON.stringify(sessionStorage)).not.toContain("private draft");
    expect(localStorage.length).toBe(0);
    __resetEncryptedDraftsForTest();
    await prepareEncryptedDraft("c1");
    expect(draftSnapshot("c1")).toEqual({ body, timer: "1h" });
    discardEncryptedDraft("c1");
    __resetEncryptedDraftsForTest();
    await prepareEncryptedDraft("c1");
    expect(readEncryptedDraft("c1")).toBeUndefined();
  });
  it("lists every conversation holding unsent text, including after a reload", async () => {
    await prepareEncryptedDraft("c/2");
    stashEncryptedDraft("c/2", "second");
    stashEncryptedDraft("c3", "", "1h");
    expect([...draftBodies()]).toEqual([["c1", body], ["c/2", "second"]]);
    __resetEncryptedDraftsForTest();
    expect(draftBodies().size).toBe(0);
    await restoreEncryptedDrafts();
    expect(new Map(draftBodies())).toEqual(new Map([["c1", body], ["c/2", "second"]]));
    setE2EEUser(null);
    await restoreEncryptedDrafts();
    expect(draftBodies().size).toBe(0);
  });
  it("rejects a ciphertext copied into another conversation and clears on account change", async () => {
    const sealed = sessionStorage.getItem(sessionStorage.key(0)!)!;
    await prepareEncryptedDraft("c2");
    stashEncryptedDraft("c2", "other");
    const other = Object.keys(sessionStorage).find(k => sessionStorage.getItem(k) !== sealed)!;
    sessionStorage.setItem(other, sealed);
    __resetEncryptedDraftsForTest();
    await prepareEncryptedDraft("c2");
    expect(readEncryptedDraft("c2")).toBeUndefined();
    setE2EEUser("bob");
    expect(sessionStorage.length).toBe(0);
    await prepareEncryptedDraft("c1");
    expect(readEncryptedDraft("c1")).toBeUndefined();
  });
  it("retains edits in memory on quota failure without replaying stale text", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
    stashEncryptedDraft("c1", "new");
    expect(readEncryptedDraft("c1")).toBe("new");
    expect(sessionStorage.length).toBe(0);
    setE2EEUser(null);
    expect(readEncryptedDraft("c1")).toBeUndefined();
  });
  it("keeps only the latest edit, removes cleared text and ignores a late load on logout", async () => {
    stashEncryptedDraft("c1", "last edit");
    __resetEncryptedDraftsForTest();
    await prepareEncryptedDraft("c1");
    expect(draftSnapshot("c1")).toEqual({ body: "last edit", timer: "1h" });
    stashEncryptedDraft("c1", "");
    expect(sessionStorage.length).toBe(0);
    stashEncryptedDraft("c1", body);
    __resetEncryptedDraftsForTest();
    const pending = prepareEncryptedDraft("c1");
    setE2EEUser(null);
    await pending;
    expect(readEncryptedDraft("c1")).toBeUndefined();
    expect(sessionStorage.length).toBe(0);
  });
});

describe("encrypted draft handoff", () => {
  beforeEach(() => __resetEncryptedDraftsForTest());

  it("preserves the exact draft for a one-time read", () => {
    stashEncryptedDraft("c1", "  meet at noon\n");

    expect(readEncryptedDraft("c1")).toBe("  meet at noon\n");
    discardEncryptedDraft("c1");
    expect(readEncryptedDraft("c1")).toBeUndefined();
  });

  it("keeps drafts isolated by conversation", () => {
    stashEncryptedDraft("c1", "first");
    stashEncryptedDraft("c2", "second");

    expect(readEncryptedDraft("c2")).toBe("second");
    expect(readEncryptedDraft("c1")).toBe("first");
  });

  it("clears plaintext handoffs when the signed-in account changes", () => {
    setE2EEUser("a");
    stashEncryptedDraft("c1", "private draft");
    setE2EEUser(null);
    setE2EEUser("b");
    expect(readEncryptedDraft("c1")).toBeUndefined();
    setE2EEUser(null);
  });
});
