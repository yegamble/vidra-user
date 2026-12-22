import { storageKey } from "@/lib/storage-keys";

// A brief hover is not watch history. Keep its precise playhead in this tab
// along with the server position it advanced from, including backwards seeks.
type Entry = { viewer: string; id: string; time: number; server: number | null; pending?: number };
const key = storageKey("recent-playheads");
let memory: Entry[] | undefined;

function positions(): Entry[] {
  let entries = memory;
  if (!entries) {
    try { entries = JSON.parse(window.sessionStorage.getItem(key) ?? "[]"); }
    catch { return []; }
  }
  return Array.isArray(entries)
    ? entries.filter((e) => Number.isFinite(e?.time) && e.time >= 0)
    : [];
}

function store(entries: Entry[]) {
  try {
    if (entries.length) window.sessionStorage.setItem(key, JSON.stringify(entries));
    else window.sessionStorage.removeItem(key);
    memory = undefined;
  } catch {
    memory = entries;
  }
}

export function forgetPositions(id?: string) {
  store(id ? positions().filter((entry) => entry.id !== id) : []);
}

export function retainViewer(viewer?: string) {
  store(positions().filter((entry) => entry.viewer === viewer));
}

export function rememberPosition(viewer: string, id: string, time: number, server: number | null, pending?: number) {
  if (!Number.isFinite(time) || time < 0) return;
  const mine = positions().filter((entry) => entry.viewer === viewer);
  // An explicit timestamp can start playback without a progress lookup.
  // Use our own submission to recognize a later update from another player.
  server ??= mine.find((entry) => entry.id === id)?.server ?? pending ?? null;
  store([{ viewer, id, time, server, pending }, ...mine.filter((e) => e.id !== id).slice(0, 19)]);
}

export function tabPosition(viewer: string | undefined, id: string, server?: number | null) {
  if (!viewer) return null;
  const entry = positions().find((p) => p.viewer === viewer && p.id === id);
  if (!entry) return null;
  // A new server value (even a rewind or a cleared entry) beats stale local
  // progress. A write of our own whole-second position keeps the fraction.
  if (server != null && entry.server != null && server !== entry.server && server !== entry.pending && server !== Math.floor(entry.time)) {
    forgetPositions(id);
    return null;
  }
  return entry.time;
}
