"use client";

import Link from "next/link";
import { useEffect, useId, useState } from "react";

import { useT } from "@/components/I18nProvider";
import { LockIcon } from "@/components/icons";
import { type DeviceFingerprint, type PeerFingerprint, getEngine } from "@/lib/e2ee/engine";
import { formatSafetyNumber } from "@/lib/e2ee/envelope";

const TOGGLE =
  "focus-ring inline-flex min-h-11 items-center gap-2 rounded-xl px-2 text-sm font-semibold text-accent transition-opacity hover:opacity-80";

// EncryptionDetails is the encrypted thread's one quiet row. The sticky header
// already says the thread is end-to-end encrypted; everything else about keys
// stays out of the way until someone asks. The text promises only what the
// code backs: the server cannot read stored messages, but it serves this app
// and the device list, so it is trusted not to tamper with either. Device
// numbers sit one level further down and are not fetched until opened.
export function EncryptionDetails({ recipientId }: { recipientId?: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const panelId = useId();
  const advancedId = useId();
  return (
    <div className="flex flex-col items-start">
      <button type="button" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen((v) => !v)} className={TOGGLE}>
        <LockIcon size={16} />
        {t("settings.secure.details.toggle")}
      </button>
      {open ? (
        <div id={panelId} className="flex w-full flex-col gap-2 rounded-2xl border border-border-subtle bg-surface-muted/50 p-4">
          <p className="text-sm font-semibold text-fg">{t("settings.secure.details.heading")}</p>
          <p className="text-xs text-fg-muted">{t("settings.secure.details.body")}</p>
          <div className="flex flex-wrap gap-x-2">
            <Link href="/settings/devices" className={TOGGLE}>
              {t("settings.backup.manage")}
            </Link>
            <button type="button" aria-expanded={advanced} aria-controls={advancedId} onClick={() => setAdvanced((v) => !v)} className={TOGGLE}>
              {t("settings.secure.details.advanced")}
            </button>
          </div>
          {advanced ? (
            <div id={advancedId}>
              <DeviceNumbers recipientId={recipientId} />
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function DeviceNumbers({ recipientId }: { recipientId?: string }) {
  const t = useT();
  const [mine, setMine] = useState<DeviceFingerprint | null>(null);
  const [peers, setPeers] = useState<PeerFingerprint[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const engine = await getEngine();
        const local = await engine.localFingerprint();
        const remote = recipientId ? await engine.peerFingerprints(recipientId) : [];
        if (!active) return;
        setMine(local);
        setPeers(remote);
        setStatus("ready");
      } catch {
        if (active) setStatus("error");
      }
    })();
    return () => {
      active = false;
    };
  }, [recipientId]);

  if (status === "loading") return <p role="status" className="text-xs text-fg-muted">{t("settings.secure.numbers.loading")}</p>;
  if (status === "error") return <p role="alert" className="text-xs text-danger">{t("settings.secure.numbers.error")}</p>;

  return (
    <div className="flex flex-col gap-3 text-xs">
      <p className="text-fg-muted">{t("settings.secure.numbers.help")}</p>
      {mine ? <DeviceNumber label={t("settings.secure.numbers.thisDevice", { name: mine.device_name })} fp={mine} /> : null}
      {peers.length === 0 ? (
        <p className="text-fg-muted">{t("settings.secure.numbers.noPeer")}</p>
      ) : (
        // A device's name is its owner's to see, so the other person's are numbered, oldest first.
        peers.map((p, i) => (
          <DeviceNumber key={p.device_id} label={t("settings.secure.numbers.peerDevice", { number: i + 1 })} fp={p} />
        ))
      )}
    </div>
  );
}

function DeviceNumber({ label, fp }: { label: string; fp: { fingerprint: string } }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="font-medium text-fg">{label}</span>
      <code className="break-all font-mono text-[11px] text-fg-muted">{formatSafetyNumber(fp.fingerprint)}</code>
    </div>
  );
}
