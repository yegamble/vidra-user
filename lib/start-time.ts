// YouTube's duration form: an optional h, m and s component in that order,
// each at most once, at least one present ("90s", "1m30s", "1h2m3s", "2h").
// Anchored so ordering + duplicate rules fall out of the match itself.
const HMS_RE = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i;

// Watch links carry the precise preview position. A deliberate seek to zero
// must also win over a previous resume point. Keep the embed contract limited
// to positive whole seconds. Both surfaces still accept YouTube h/m/s links.
export function parseStartTime(search: string, surface: "watch" | "embed" = "watch"): number | null {
  const raw = new URLSearchParams(search).get("t");
  if (raw === null) return null;
  const value = raw.trim();
  if (value === "") return null;

  if (surface === "watch" && /^\d+(?:\.\d+)?$/.test(value)) {
    const seconds = Number(value);
    return Number.isFinite(seconds) ? seconds : null;
  }

  let t: number;
  if (/^\d+$/.test(value)) {
    t = Number(value);
  } else {
    const m = HMS_RE.exec(value);
    // The regex also matches "", i.e. no component at all — reject that.
    if (!m || (m[1] === undefined && m[2] === undefined && m[3] === undefined)) {
      return null;
    }
    t = Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
  }

  if (!Number.isInteger(t) || t <= 0) return null;
  return t;
}
