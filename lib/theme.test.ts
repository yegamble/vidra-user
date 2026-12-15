// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

// lib/theme.ts applies a stored preference at module load in exactly one case:
// the page load on which lib/storage-keys.ts moved it off the name an earlier
// release wrote. The inline bootstrap had already run by then and seen nothing,
// so without this the visitor keeps the wrong scheme until the next full load.
// Each case re-imports the module, because that is when the check happens.

async function loadThemeStore() {
  vi.resetModules();
  await import("./theme");
  const { storageKey } = await import("./storage-keys");
  return storageKey("theme");
}

beforeEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.theme;
});

describe("theme store after the storage-key migration", () => {
  it("applies a pinned theme that was still under the legacy name", async () => {
    localStorage.setItem("vidra.theme", "dark");
    const key = await loadThemeStore();
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(localStorage.getItem(key)).toBe("dark");
    expect(localStorage.getItem("vidra.theme")).toBeNull();
  });

  it("removes the instance default the bootstrap painted over a migrated 'system' choice", async () => {
    localStorage.setItem("vidra.theme", "system");
    document.documentElement.dataset.theme = "dark"; // what the bootstrap did, seeing no choice
    await loadThemeStore();
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });

  it("leaves the bootstrap's result alone when nothing was migrated", async () => {
    document.documentElement.dataset.theme = "dark"; // instance default, visitor never chose
    await loadThemeStore();
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("does not treat a migrated unrecognised value as a choice", async () => {
    localStorage.setItem("vidra.theme", "purple");
    document.documentElement.dataset.theme = "dark";
    await loadThemeStore();
    expect(document.documentElement.dataset.theme).toBe("dark");
  });
});
