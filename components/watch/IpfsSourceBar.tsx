"use client";

import { useT } from "@/components/I18nProvider";
import { RotateCwIcon } from "@/components/icons";
import type { PlainMessageKey } from "@/lib/i18n";
import type { PlaybackDelivery } from "@/lib/use-playback-engine";

// The engine's selected source, including fallback. No invented peer counts.
export type IpfsSource = "server" | "fetching" | "ipfs" | "ipfs-verified" | "error" | "original" | "starting";

const LABEL: Record<IpfsSource, PlainMessageKey> = {
  server: "panels.ipfs.server",
  fetching: "panels.ipfs.fetching",
  ipfs: "panels.ipfs.ipfs",
  "ipfs-verified": "panels.ipfs.ipfs",
  error: "panels.ipfs.error",
  original: "panels.ipfs.original",
  starting: "panels.ipfs.starting",
};

/** The bar's state for what the engine reports: verified progress first, then the source. */
export function ipfsBarState(delivery: PlaybackDelivery): { state: IpfsSource; servedHere?: boolean } {
  const state: IpfsSource = delivery.verified === "failed" ? "error"
    : delivery.verified === "fetching" ? "fetching"
    : delivery.source === "hls" ? "server"
    : delivery.source ?? "starting";
  return { state, servedHere: delivery.servedHere };
}

// Dot colour by state — decorative (the label carries the meaning as text, so
// this is never colour-only). fg-subtle for the neutral server default; the
// status tokens otherwise.
const DOT: Record<IpfsSource, string> = {
  server: "bg-fg-subtle",
  fetching: "bg-warning",
  ipfs: "bg-success",
  "ipfs-verified": "bg-success",
  error: "bg-danger",
  original: "bg-fg-subtle",
  starting: "bg-warning",
};

// The toggle flips between IPFS (proxied or verified) and the server. When
// already on (or fetching) IPFS, it offers to drop back to the server; otherwise it offers IPFS.
function toggleLabel(state: IpfsSource): PlainMessageKey {
  return state === "ipfs" || state === "ipfs-verified" || state === "fetching" ? "panels.ipfs.useServer" : "panels.ipfs.useIpfs";
}

/**
 * IpfsSourceBar — the thin status/source row under the watch player, shown only
 * when the playback session offers an eligible IPFS source.
 * A status dot + peer-free label, a re-fetch control (when IPFS is the active or
 * failed source), and a tonal pill that toggles the playback source. Purely
 * presentational: the playback engine owns selection and reports fallback.
 */
export function IpfsSourceBar({
  state,
  servedHere = false,
  onToggle,
  onRefetch,
}: {
  state: IpfsSource;
  /** The proxied copy comes from this site's origin, not another gateway's. */
  servedHere?: boolean;
  onToggle: () => void;
  onRefetch: () => void;
}) {
  const t = useT();
  const showRefetch = state === "ipfs" || state === "ipfs-verified" || state === "error";
  // A short status on the first line; what it means, when there is something
  // true to say, as secondary text under it (it wraps there, not beside the pill).
  const detail: PlainMessageKey | null = state === "ipfs-verified" ? "panels.ipfs.verifiedDetail"
    : state === "ipfs" && servedHere ? "panels.ipfs.proxiedDetail" : null;
  return (
    <div className="flex items-start gap-2 border-b border-border-subtle py-2.5">
      <span aria-hidden="true" className={`mt-[11px] h-[7px] w-[7px] shrink-0 rounded-full ${DOT[state]}`} />
      <div className="flex min-w-0 flex-col gap-0.5 pt-[6px]">
        <span className="text-[12.5px] text-fg-muted">{t(LABEL[state])}</span>
        {detail ? <span className="text-xs text-fg-subtle">{t(detail)}</span> : null}
      </div>
      {showRefetch ? (
        <button
          type="button"
          aria-label={t("panels.ipfs.refetch")}
          onClick={onRefetch}
          className="focus-ring ml-auto mt-[3px] flex shrink-0 rounded p-1 text-fg-muted transition-colors hover:text-fg"
        >
          <RotateCwIcon size={14} strokeWidth={2} />
        </button>
      ) : null}
      <button
        type="button"
        onClick={onToggle}
        className={`focus-ring shrink-0 rounded-[10px] bg-surface-muted px-3 py-1.5 text-xs font-semibold text-fg transition-colors hover:bg-surface-strong ${
          showRefetch ? "" : "ml-auto"
        }`}
      >
        {t(toggleLabel(state))}
      </button>
    </div>
  );
}
