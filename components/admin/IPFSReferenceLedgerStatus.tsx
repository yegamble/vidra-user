"use client";

import { useEffect, useState } from "react";
import { useLocale, useT } from "@/components/I18nProvider";
import { Badge, Button, Card, ErrorState, Spinner } from "@/components/ui";
import { api, type SystemStatus } from "@/lib/api";
import type { PlainMessageKey } from "@/lib/i18n";
import { binaryBytes, LEDGER_PIN_STATES, readLedger, type BinaryUnit, type LedgerPinState } from "@/lib/ipfs-reference-ledger";

// The verified-IPFS ledger as GET /admin/system reports it: verdict, ledger
// entries by state, today's bytes per consumer, hold-back, and the degraded
// reason as a sentence. Present only when the server runs
// IPFS_VERIFIED_PLAYBACK; absence reads as "off", never as a page of zeros.
const PIN_LABEL: Record<LedgerPinState, PlainMessageKey> = {
  enrolling: "admin.ipfsLedger.pins.enrolling", pinned: "admin.ipfsLedger.pins.pinned",
  withdrawing: "admin.ipfsLedger.pins.withdrawing", withdrawn: "admin.ipfsLedger.pins.withdrawn",
  failed_retryable: "admin.ipfsLedger.pins.failedRetryable", failed_permanent: "admin.ipfsLedger.pins.failedPermanent",
};
const REASON: Record<string, PlainMessageKey> = {
  enroller_missing: "admin.ipfsLedger.reason.enrollerMissing", enroller_stale: "admin.ipfsLedger.reason.enrollerStale",
  enroller_unverified: "admin.ipfsLedger.reason.enrollerUnverified", failed_retryable: "admin.ipfsLedger.reason.failedRetryable",
  failed_permanent: "admin.ipfsLedger.reason.failedPermanent", daily_cap_reached: "admin.ipfsLedger.reason.dailyCapReached",
};
const VERDICT: Record<string, { label: PlainMessageKey; variant: "success" | "warning" | "danger" }> = {
  ok: { label: "admin.ipfsLedger.verdict.ok", variant: "success" },
  degraded: { label: "admin.ipfsLedger.verdict.degraded", variant: "warning" },
  down: { label: "admin.ipfsLedger.verdict.down", variant: "danger" },
};
const UNIT: Record<BinaryUnit, PlainMessageKey> = {
  B: "admin.ipfsLedger.unit.b", KiB: "admin.ipfsLedger.unit.kib", MiB: "admin.ipfsLedger.unit.mib",
  GiB: "admin.ipfsLedger.unit.gib", TiB: "admin.ipfsLedger.unit.tib",
};

/** `refreshKey` changes when something on the page (a settings save) changed what this card reports. */
export function IPFSReferenceLedgerStatus({ refreshKey = 0 }: { refreshKey?: number }) {
  const t = useT();
  const locale = useLocale();
  // The last answer stays on screen while a refresh is in flight, so the
  // Refresh button keeps focus and the numbers do not blink away.
  const [data, setData] = useState<SystemStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // Busy is derived: the request for the current key has not settled yet.
  const requestKey = `${refreshKey}:${attempt}`;
  const [settled, setSettled] = useState<string | null>(null);
  const busy = settled !== requestKey;
  // When the numbers on screen were read. Only a successful load moves it, so
  // a failed refresh keeps saying how old the status it still shows is.
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    api.getSystemStatus(controller.signal)
      .then((next) => { if (!controller.signal.aborted) { setData(next); setFailed(false); setCheckedAt(new Date()); setSettled(requestKey); } })
      .catch(() => { if (!controller.signal.aborted) { setFailed(true); setSettled(requestKey); } });
    return () => controller.abort();
  }, [requestKey]);
  const refresh = () => setAttempt((n) => n + 1);
  // Not `disabled` while busy: disabling the focused button would drop focus.
  const refreshClick = () => { if (!busy) refresh(); };

  if (!data) {
    if (failed) return <ErrorState message={t("admin.ipfsLedger.loadError")} onRetry={refresh} />;
    return <Spinner label={t("admin.ipfsLedger.loading")} />;
  }
  const component = data.components?.ipfs_reference_ledger;
  const status = component?.status == null ? "" : String(component.status);
  const verdict = VERDICT[status];
  const ledger = readLedger(component?.detail);
  const number = new Intl.NumberFormat(locale);
  const unknown = t("admin.ipfsLedger.unknown");
  // A missing status is ours to name; an unrecognised one is the server's
  // code, shown readably because no translation can be better than the word.
  const badge = verdict ? t(verdict.label) : status ? status.replace(/_/g, " ") : unknown;
  const bytes = (value: number) => { const b = binaryBytes(value, locale); return t("admin.ipfsLedger.bytesValue", { value: b.value, unit: t(UNIT[b.unit]) }); };
  const show = (value: number | null) => (value === null ? unknown : bytes(value));
  const reason = component?.detail?.reason;
  const degradedText = !reason ? t("admin.ipfsLedger.reason.none")
    : REASON[reason] ? t(REASON[reason]) : t("admin.ipfsLedger.reason.unknown", { code: reason });
  const capText = ledger.capped === null || ledger.cap === null ? unknown
    : t("admin.ipfsLedger.capUsage", { used: bytes(ledger.capped), cap: bytes(ledger.cap), percent: number.format(Math.round((ledger.capFraction ?? 0) * 100)) });
  const facts: [string, string][] = [
    [t("admin.ipfsLedger.bytes.enrolment"), show(ledger.enrolment)],
    // The reference node has no swarm today, so this is 0 on every instance;
    // shown only if it ever carries bytes. It stays in the cap arithmetic.
    ...(ledger.swarm === 0 ? [] : [[t("admin.ipfsLedger.bytes.swarm"), show(ledger.swarm)] as [string, string]]),
    [t("admin.ipfsLedger.bytes.capped"), capText],
    [t("admin.ipfsLedger.bytes.gateway"), ledger.gateway === null ? unknown : t("admin.ipfsLedger.uncapped", { bytes: bytes(ledger.gateway) })],
    [t("admin.ipfsLedger.holdback"), ledger.holdbackDays === null ? unknown : t("admin.ipfsLedger.days", { count: ledger.holdbackDays })],
  ];
  return (
    <Card className="flex max-w-4xl flex-col gap-4">
      <section aria-labelledby="ipfs-ledger-heading" aria-busy={busy} className="flex flex-col gap-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="ipfs-ledger-heading" className="text-[15px] font-bold tracking-tight text-fg">{t("admin.ipfsLedger.title")}</h2>
              {component ? <Badge variant={verdict?.variant ?? "neutral"}>{badge}</Badge> : null}
            </div>
            <p className="mt-1 text-sm text-fg-muted">{t(component ? "admin.ipfsLedger.intro" : "admin.ipfsLedger.off")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {checkedAt ? <p className="text-xs tabular-nums text-fg-muted">
              {t("admin.ipfsLedger.checkedAt", { time: new Intl.DateTimeFormat(locale, { timeStyle: "medium" }).format(checkedAt) })}
            </p> : null}
            <Button variant="secondary" size="sm" onClick={refreshClick} aria-disabled={busy || undefined} className={busy ? "opacity-60" : undefined}>
              {t(busy ? "admin.ipfsLedger.refreshing" : "admin.ipfsLedger.refresh")}
            </Button>
          </div>
        </div>
        {failed ? <p role="alert" className="text-sm text-danger">{t("admin.ipfsLedger.refreshError")}</p> : null}
        {status === "down" ? <p role="alert" className="text-sm text-danger">{t("admin.ipfsLedger.down")}</p> : null}
        {/* Degraded is a standing condition, not an interruption: a status, not an alert. */}
        {status === "degraded" ? <p role="status" className="text-sm text-warning">{degradedText}</p> : null}
        {component && status !== "down" ? <>
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {LEDGER_PIN_STATES.map((state) => (
              <div key={state} className="rounded-xl bg-surface-muted px-3 py-2.5">
                <dt className="text-[11px] font-semibold uppercase tracking-[0.04em] text-fg-muted">{t(PIN_LABEL[state])}</dt>
                <dd className="mt-0.5 text-lg font-bold tabular-nums text-fg">{ledger.pins[state] === null ? unknown : number.format(ledger.pins[state])}</dd>
              </div>
            ))}
          </dl>
          {ledger.capFraction !== null && ledger.cap !== null && ledger.capped !== null ? (
            <div role="meter" aria-label={t("admin.ipfsLedger.meter")} aria-valuemin={0} aria-valuemax={ledger.cap}
              aria-valuenow={Math.min(ledger.capped, ledger.cap)} aria-valuetext={capText} className="h-2 overflow-hidden rounded-full bg-surface-muted">
              <div className={ledger.capFraction >= 1 ? "h-full bg-danger" : "h-full bg-accent"} style={{ width: `${ledger.capFraction * 100}%` }} />
            </div>
          ) : null}
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            {facts.map(([label, value]) => <div key={label}><dt className="text-fg-muted">{label}</dt><dd className="break-words tabular-nums text-fg">{value}</dd></div>)}
          </dl>
          <p className="text-xs text-fg-muted">{t("admin.ipfsLedger.note")}</p>
        </> : null}
      </section>
    </Card>
  );
}
