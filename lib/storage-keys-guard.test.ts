import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// Keeps the next storage key from being named after the software. The seam
// (lib/storage-keys.ts) only helps if every owner uses it, and the habit it
// replaced — a "<software>.<name>" literal beside the code that reads it — is
// the easy thing to type. Unlike lib/storage-keys.test.ts this file OUTLIVES
// the migration: when the legacy prefixes are deleted, drop the one exemption
// below and it holds the whole tree.

const ROOT = join(__dirname, "..");
const SOURCE_DIRS = ["app", "components", "lib"];
// Root-level modules that ship to the browser or run per request.
const SOURCE_FILES = ["proxy.ts", "instrumentation.ts"];

// A quoted literal that starts with the software's name and a dot, including a
// template head (`…${id}`) and a digit. `.example` is the reserved test
// hostname, not a key.
//
// What this CANNOT forbid yet: the colon form. Three of the old keys were
// written "<software>:<name>", but so is every in-page event name, and those
// are still in the tree — a colon rule would fail on all of them. Until they
// are renamed, a colon-style key is caught only by BARE_LITERAL below (when it
// is passed straight to a storage call) and by review.
const NAMED_KEY = /["'`]vidra\.(?!example)[a-z0-9$]/i;

// A string literal handed directly to a storage method, whatever the receiver
// is called (`localStorage.getItem("…")`, `store()?.getItem("…")`). Whatever
// the key is named, it bypasses the seam, so it is neither namespaced nor
// migrated. A literal bound to a constant first is NOT caught here — that is
// NAMED_KEY's job for the dotted name, and review's for anything else.
const BARE_LITERAL = /\??\.\s*(?:getItem|setItem|removeItem)\??\.?\(\s*["'`]/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) return [];
    return [path];
  });
}

function allSources(): string[] {
  return [
    ...SOURCE_DIRS.flatMap((dir) => sourceFiles(join(ROOT, dir))),
    ...SOURCE_FILES.map((file) => join(ROOT, file)),
  ].map((path) => relative(ROOT, path));
}

describe("storage key naming", () => {
  it("no module spells a storage key after the software", () => {
    const offenders = allSources()
      // The migration has to name what it migrates away from.
      .filter((path) => path !== join("lib", "storage-keys.ts"))
      .filter((path) => NAMED_KEY.test(readFileSync(join(ROOT, path), "utf8")));
    expect(offenders, "build the key with storageKey() from lib/storage-keys.ts").toEqual([]);
  });

  it("no module passes a bare literal to a storage call", () => {
    const offenders = allSources().filter((path) => BARE_LITERAL.test(readFileSync(join(ROOT, path), "utf8")));
    expect(offenders, "build the key with storageKey() from lib/storage-keys.ts").toEqual([]);
  });

  it("recognises the ways a named key gets written", () => {
    // The rule is a regular expression; pin what it is relied on to catch so a
    // later edit cannot quietly narrow it.
    for (const source of ['"vidra.new-key"', "'vidra.new-key'", "`vidra.${id}`", '"vidra.2fa"', '"Vidra.theme"']) {
      expect(NAMED_KEY.test(source), source).toBe(true);
    }
    expect(NAMED_KEY.test('"https://vidra.example/watch"')).toBe(false);
    expect(NAMED_KEY.test('"vidra.example"')).toBe(false);
    for (const source of [
      'localStorage.getItem("anything")',
      "sessionStorage.setItem('k', v)",
      "storage.removeItem(`k`)",
      'store()?.getItem("k")',
      'localStorage?.getItem("k")',
      'localStorage.getItem?.("k")',
    ]) {
      expect(BARE_LITERAL.test(source), source).toBe(true);
    }
    expect(BARE_LITERAL.test("localStorage.getItem(THEME_KEY)")).toBe(false);
  });
});
