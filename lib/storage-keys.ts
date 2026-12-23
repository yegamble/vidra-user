// Browser-storage naming seam. Every localStorage / sessionStorage key the app
// owns is built here, so no module that owns a key spells a product name: the
// keys of a white-labelled instance are in the HTML of its pages (the pre-paint
// scripts read them inline) and in every script it serves, where a name is one
// search away from the source repository. This module is deliberately free of
// "use client" — the server root layout imports key owners (lib/theme-bootstrap,
// lib/age-gate) and must be able to build a key without a window.
//
// It also carries the one-way migration off the names earlier releases wrote.
// Asking for a previously existing key via storageKey runs it before the
// reader can miss a visitor's saved choice.
//
// What the migration CANNOT cover: the inline pre-paint scripts (theme, home
// shelves, broadcast dismissal) run before any module does, and they read only
// the new name — an inline fallback would put the old name back in the page
// source. So on a browser's first load after the rename those three paint as if
// nothing were stored, and stay that way until the page's scripts have loaded:
// lib/theme.ts then re-applies a migrated theme (storageKeyMigrated below) and
// the other two are corrected by their components on hydration. On a slow
// connection that is a visibly wrong first paint, once per browser.
//
// It is also ONE-WAY. A browser that has loaded this build holds only the new
// names, so rolling the frontend back to a release that reads the old ones
// resets every stored choice to its default. Most of that is cosmetic (theme,
// volume, sidebar); restricted mode is not — it defaults to off, so a rollback
// silently turns the filter off for a device that had it on.

/** The prefix of every key. Deliberately generic. */
const NAMESPACE = "app.";

// The prefixes earlier releases used. They stay only until browsers that last
// visited before the rename are no longer worth carrying; while they are here
// the served scripts still contain the name, so delete LEGACY_PREFIXES, the
// migration and its tests together rather than letting them outlive their use.
const LEGACY_PREFIXES = ["vidra.", "vidra:"];

let migrationRan = false;
const migratedKeys = new Set<string>();

/** Only for settings with no legacy name. Rendering an optional prompt on
 * an older release must not migrate other preferences out from under it. */
export function storageKeyForNewSetting(name: string): string {
  return NAMESPACE + name;
}

/**
 * The storage key for `name`. In a browser the first call migrates the keys
 * earlier releases wrote; on the server it only builds the string.
 */
export function storageKey(name: string): string {
  if (!migrationRan && typeof window !== "undefined") {
    migrationRan = true;
    migrateLegacyStorageKeys();
  }
  return NAMESPACE + name;
}

/**
 * Whether this page load moved a legacy value onto `key`. A consumer whose
 * stored value is applied by an inline pre-paint script uses it to apply the
 * value itself once, because that script ran before the move and saw nothing.
 */
export function storageKeyMigrated(key: string): boolean {
  return migratedKeys.has(key);
}

function storages(): Storage[] {
  const found: Storage[] = [];
  // Each access can throw on its own (blocked site data, private mode).
  try { found.push(window.localStorage); } catch { /* unavailable */ }
  try { found.push(window.sessionStorage); } catch { /* unavailable */ }
  return found;
}

function migrate(storage: Storage): void {
  // Collect first: removing while indexing shifts the indices under the loop.
  const legacy: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key !== null && LEGACY_PREFIXES.some((prefix) => key.startsWith(prefix))) legacy.push(key);
  }
  for (const key of legacy) {
    const prefix = LEGACY_PREFIXES.find((p) => key.startsWith(p)) as string;
    const next = NAMESPACE + key.slice(prefix.length);
    const value = storage.getItem(key);
    // Remove before rewriting, so a large record (upload sessions, the position
    // index) does not need twice its size to move.
    storage.removeItem(key);
    // A value already under the new name is the current one: a tab still on the
    // previous bundle can write the legacy name after this browser migrated,
    // and that must not resurrect an older choice.
    if (value === null || storage.getItem(next) !== null) continue;
    try {
      storage.setItem(next, value);
      migratedKeys.add(next);
    } catch {
      // Refused (quota): put it back so the choice survives to the next load.
      try { storage.setItem(key, value); } catch { /* nothing more to try */ }
    }
  }
}

/** Move every key an earlier release wrote onto its current name. Idempotent. */
export function migrateLegacyStorageKeys(): void {
  if (typeof window === "undefined") return;
  for (const storage of storages()) {
    try {
      migrate(storage);
    } catch {
      // Storage refused mid-way: whatever was not moved is retried next load.
    }
  }
}
