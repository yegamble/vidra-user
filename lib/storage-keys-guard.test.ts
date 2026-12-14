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

// A quoted literal that starts with the software's name and a dot. Storage keys
// were the only identifiers written that way (in-page event names use a colon
// and are not persisted), so this is the storage convention and nothing else.
// `.example` is the reserved test hostname, not a key.
const NAMED_KEY = /["'`]vidra\.(?!example)[a-z]/i;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) return [];
    return [path];
  });
}

describe("storage key naming", () => {
  it("no module spells a storage key after the software", () => {
    const offenders = SOURCE_DIRS.flatMap((dir) => sourceFiles(join(ROOT, dir)))
      .map((path) => relative(ROOT, path))
      // The migration has to name what it migrates away from.
      .filter((path) => path !== join("lib", "storage-keys.ts"))
      .filter((path) => NAMED_KEY.test(readFileSync(join(ROOT, path), "utf8")));
    expect(offenders, "build the key with storageKey() from lib/storage-keys.ts").toEqual([]);
  });
});
