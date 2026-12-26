"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useT } from "@/components/I18nProvider";
import { Button, Input, Modal, Spinner } from "@/components/ui";
import { createBackup, recoveryAvailable, restoreBackup } from "@/lib/e2ee/recovery";
import { storageKeyForNewSetting } from "@/lib/storage-keys";

type Status = "checking" | "unavailable" | "create" | "restore" | "dismissed";

// Only the optional first-use invitation can be dismissed. An unreadable
// conversation must always check for a backup, even after "Not now".
export function HistoryRecovery({ inline = false, offerFor }: { inline?: boolean; offerFor?: string }) {
  const t = useT();
  const dismissalKey = offerFor && storageKeyForNewSetting("message-backup-dismissed." + offerFor);
  const [status, setStatus] = useState<Status>(() => {
    try {
      if (dismissalKey && localStorage.getItem(dismissalKey) === "1") return "dismissed";
    } catch { /* Storage may be disabled. */ }
    return "checking";
  });
  const [open, setOpen] = useState(false);
  const [passcode, setPasscode] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);

  useEffect(() => {
    if (status !== "checking") return;
    const controller = new AbortController();
    const { signal } = controller;
    recoveryAvailable(signal).then((present) => {
      if (!signal.aborted) setStatus(present ? "restore" : "create");
    }).catch(() => {
      // A failed lookup must never invite someone to replace a backup.
      if (!signal.aborted) setStatus("unavailable");
    });
    return () => controller.abort();
  }, [status]);
  useEffect(() => () => active.current?.abort(), []);

  const setup = status === "create";
  const length = [...passcode].length;
  const mismatch = setup && confirm !== "" && passcode !== confirm;
  const valid = length >= 12 && length <= 128 && !!passcode.trim() && !/[\ud800-\udfff]/u.test(passcode)
    && (!setup || passcode === confirm);

  async function submit() {
    if (!valid || active.current || (setup && inline) || result) return;
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    setBusy(true);
    setPasscode("");
    setConfirm("");
    setError("");
    try {
      const count = await (setup ? createBackup : restoreBackup)(passcode, signal);
      if (signal.aborted) return;
      setResult(!setup && count === 0 ? t("settings.backup.empty")
        : t(setup ? "settings.backup.created" : "settings.backup.restored", { count }));
    } catch (cause) {
      if (signal.aborted) return;
      setError(cause instanceof Error && cause.message === "device-limit" ? t("settings.secure.deviceLimit")
        : cause instanceof Error && cause.message === "Incomplete history" ? t("settings.backup.incomplete")
        : cause instanceof Error && cause.message === "Partial history" ? t("settings.backup.partial")
        : cause instanceof RangeError ? t("settings.transfer.tooLarge")
        : t(setup ? "settings.backup.createFailed" : "settings.backup.restoreFailed"));
    } finally {
      active.current = null;
      if (!signal.aborted) setBusy(false);
    }
  }

  if (inline && setup) return <p className="text-sm text-fg-muted">{t("settings.backup.missing")}</p>;

  if (offerFor && !setup) return null;
  if (dismissalKey && !open) {
    const defer = () => {
      try { localStorage.setItem(dismissalKey, "1"); } catch { /* Still dismiss this prompt. */ }
      setStatus("dismissed");
    };
    return (
      // The sentence is the only thing that says what the two buttons are for, so
      // it shows at every width: stacked above them on a phone, beside them on a
      // wide screen.
      <aside className="mb-2 flex flex-col gap-1 text-sm text-fg lg:flex-row lg:items-center lg:justify-between lg:gap-x-2">
        <p className="text-fg-muted">{t("settings.backup.invite")}</p>
        <div className="flex flex-wrap items-center gap-1 lg:shrink-0">
          <Button variant="tonal" aria-haspopup="dialog" onClick={() => setOpen(true)}>{t("settings.backup.start")}</Button>
          <Button variant="ghost" onClick={defer}>{t("settings.backup.later")}</Button>
        </div>
      </aside>
    );
  }

  const inputProps = { type: "password", autoComplete: "off", maxLength: 256, spellCheck: false, required: true, disabled: busy };
  const content = (
    <div className="flex min-w-0 flex-col gap-3 text-sm text-fg">
      {status === "checking" ? <Spinner /> : status === "unavailable" ? <>
        <p role="alert">{t("settings.backup.checkFailed")}</p>
        <Button className="self-start" variant="secondary" onClick={() => setStatus("checking")}>{t("common.retry")}</Button>
      </> : result ? <p role="status">{result}</p> : (
        <form className="flex min-w-0 flex-col gap-3" autoComplete="off"
          onSubmit={(event) => { event.preventDefault(); void submit(); }}>
          <p className="text-fg-muted">{t(setup ? "settings.backup.setup" : "settings.backup.available")}</p>
          <Input {...inputProps} label={t("settings.backup.passcode")} value={passcode}
            hint={t("settings.backup.length")} onChange={e => { setPasscode(e.target.value); setError(""); }} />
          {setup && <Input {...inputProps} label={t("settings.backup.confirm")} value={confirm}
            error={mismatch ? t("settings.backup.mismatch") : undefined} onChange={e => setConfirm(e.target.value)} />}
          <Button type="submit" className="self-start" disabled={!valid || busy}>
            {t(setup ? "settings.backup.create" : "settings.backup.restore")}
          </Button>
          {busy && <Spinner />}
          {error && <p role="alert" className="text-danger">{error}</p>}
        </form>
      )}
    </div>
  );
  if (offerFor) {
    function close() {
      if (busy) return;
      setPasscode("");
      setConfirm("");
      setError("");
      if (result) setStatus("dismissed");
      setOpen(false);
    }
    return createPortal(
      <Modal title={t("settings.backup.title")} onClose={close} hideClose={busy}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        {content}
        {result && <Button className="mt-4" onClick={close}>{t("settings.backup.done")}</Button>}
      </Modal>, document.body,
    );
  }
  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-2xl border border-border-subtle bg-surface p-4 text-sm text-fg">
      <h2 className="text-base font-semibold">{t("settings.backup.title")}</h2>
      {content}
    </section>
  );
}
