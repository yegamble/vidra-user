// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { migrateLegacyStorageKeys, storageKey, storageKeyForNewSetting, storageKeyMigrated } from "./storage-keys";

// The names this suite seeds are the ones browsers already hold from releases
// before the rename. They are spelled out here, and nowhere in the modules that
// own a key, because the point of the seam is that a key's owner never names
// the software.

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("storageKey", () => {
  it("names a brand-new preference without migrating unrelated settings during render", () => {
    localStorage.setItem("vidra.restricted-mode", "on");
    expect(storageKeyForNewSetting("message-backup-dismissed.a")).toBe("app.message-backup-dismissed.a");
    expect(localStorage.getItem("vidra.restricted-mode")).toBe("on");
    expect(localStorage.length).toBe(1);
  });

  it("namespaces a key without naming the software", () => {
    expect(storageKey("theme")).toBe("app.theme");
    expect(storageKey("player.volume")).toBe("app.player.volume");
    expect(storageKey("theme").toLowerCase()).not.toContain("vidra");
  });
});

describe("migrateLegacyStorageKeys", () => {
  it("moves a dotted legacy key to its new name and removes the old one", () => {
    localStorage.setItem("vidra.theme", "dark");
    migrateLegacyStorageKeys();
    expect(localStorage.getItem(storageKey("theme"))).toBe("dark");
    expect(localStorage.getItem("vidra.theme")).toBeNull();
  });

  it("moves the colon-separated legacy keys onto the one separator", () => {
    localStorage.setItem("vidra:home-shelves-count", "2");
    localStorage.setItem("vidra:hls-bandwidth-estimate:v1", '{"bps":1}');
    migrateLegacyStorageKeys();
    expect(localStorage.getItem(storageKey("home-shelves-count"))).toBe("2");
    expect(localStorage.getItem(storageKey("hls-bandwidth-estimate:v1"))).toBe('{"bps":1}');
    expect(localStorage.getItem("vidra:home-shelves-count")).toBeNull();
    expect(localStorage.getItem("vidra:hls-bandwidth-estimate:v1")).toBeNull();
  });

  it("moves every key of a dynamic family, not only the ones it can list", () => {
    localStorage.setItem("vidra.position.abc", "42");
    localStorage.setItem("vidra.position.def", "77");
    localStorage.setItem("vidra.position-index", '["abc","def"]');
    migrateLegacyStorageKeys();
    expect(localStorage.getItem(storageKey("position.") + "abc")).toBe("42");
    expect(localStorage.getItem(storageKey("position.") + "def")).toBe("77");
    expect(localStorage.getItem(storageKey("position-index"))).toBe('["abc","def"]');
    expect(Object.keys(localStorage).filter((k) => k.startsWith("vidra"))).toEqual([]);
  });

  it("migrates sessionStorage as well as localStorage", () => {
    sessionStorage.setItem("vidra.player.speed", "1.5");
    sessionStorage.setItem("vidra:playlist-played:p1", "[0,2]");
    migrateLegacyStorageKeys();
    expect(sessionStorage.getItem(storageKey("player.speed"))).toBe("1.5");
    expect(sessionStorage.getItem(storageKey("playlist-played:p1"))).toBe("[0,2]");
    expect(sessionStorage.getItem("vidra.player.speed")).toBeNull();
  });

  it("keeps the value already written under the new name and drops the stale legacy one", () => {
    // A tab still running the previous bundle can write the legacy key after
    // this browser has migrated. The new name is what every current reader
    // uses, so it wins; the legacy value must not resurrect an older choice.
    localStorage.setItem("vidra.player.volume", "0.2");
    localStorage.setItem(storageKey("player.volume"), "0.9");
    migrateLegacyStorageKeys();
    expect(localStorage.getItem(storageKey("player.volume"))).toBe("0.9");
    expect(localStorage.getItem("vidra.player.volume")).toBeNull();
  });

  it("leaves keys it does not own alone", () => {
    localStorage.setItem("_ga", "GA1.1");
    localStorage.setItem("vidrax.theme", "dark");
    localStorage.setItem("theme", "light");
    migrateLegacyStorageKeys();
    expect(localStorage.getItem("_ga")).toBe("GA1.1");
    expect(localStorage.getItem("vidrax.theme")).toBe("dark");
    expect(localStorage.getItem("theme")).toBe("light");
    expect(localStorage.length).toBe(3);
  });

  it("puts the legacy value back when the new name cannot be written", () => {
    // Quota: the value is removed before it is rewritten so a large record does
    // not need double the space, which means a refused write must restore it or
    // the preference is simply gone.
    localStorage.setItem("vidra.upload-sessions", '{"s":1}');
    const realSet = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
      if (key === storageKey("upload-sessions")) throw new DOMException("quota", "QuotaExceededError");
      realSet.call(this, key, value);
    });
    migrateLegacyStorageKeys();
    expect(localStorage.getItem("vidra.upload-sessions")).toBe('{"s":1}');
    expect(localStorage.getItem(storageKey("upload-sessions"))).toBeNull();
  });

  it("is a silent no-op when storage throws", () => {
    vi.spyOn(Storage.prototype, "key").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    localStorage.setItem("vidra.theme", "dark");
    expect(() => migrateLegacyStorageKeys()).not.toThrow();
  });

  it("is idempotent", () => {
    localStorage.setItem("vidra.theme", "dark");
    migrateLegacyStorageKeys();
    migrateLegacyStorageKeys();
    expect(localStorage.getItem(storageKey("theme"))).toBe("dark");
    expect(localStorage.length).toBe(1);
  });

  it("reports which keys it moved, so a pre-paint consumer can re-apply", () => {
    localStorage.setItem("vidra.theme", "dark");
    localStorage.setItem(storageKey("sidebar-collapsed"), "1");
    migrateLegacyStorageKeys();
    expect(storageKeyMigrated(storageKey("theme"))).toBe(true);
    expect(storageKeyMigrated(storageKey("sidebar-collapsed"))).toBe(false);
  });
});
