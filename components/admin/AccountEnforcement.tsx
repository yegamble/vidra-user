"use client";

import { useEffect, useId, useState } from "react";

import { useFormat, useT } from "@/components/I18nProvider";
import { APPEAL_STATUS } from "@/components/settings/AccountStandingView";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { Spinner } from "@/components/ui/Spinner";
import { Textarea } from "@/components/ui/Textarea";
import { api, errorMessage } from "@/lib/api";
import type { AccountSanction, AdminUser, CreateAccountSanctionRequest } from "@/lib/api";
import type { PlainMessageKey } from "@/lib/i18n";

type Kind = AccountSanction["kind"];

// Mirrors core (admin.MaxBanReasonLen, MaxSanctionNoteLen, Min/MaxSuspension).
const MAX_REASON = 500;
const MAX_NOTE = 2000;
const HOUR = 3600;
const DAY = 24 * HOUR;
const MAX_DAYS = 365;

const PRESETS: readonly { seconds: number; key: PlainMessageKey }[] = [
  { seconds: HOUR, key: "admin.enforce.for.1h" },
  { seconds: DAY, key: "admin.enforce.for.24h" },
  { seconds: 3 * DAY, key: "admin.enforce.for.3d" },
  { seconds: 7 * DAY, key: "admin.enforce.for.7d" },
  { seconds: 30 * DAY, key: "admin.enforce.for.30d" },
];

const KIND_LABEL: Record<Kind, PlainMessageKey> = {
  note: "admin.enforce.kind.note",
  warning: "admin.enforce.kind.warning",
  suspension: "admin.enforce.kind.suspension",
  ban: "admin.enforce.kind.ban",
};

export type AccountStatus = "deleted" | "banned" | "suspended" | "deactivated" | "active";

/** The one word staff see for an account; the strongest state wins. */
export function accountStatus(user: Pick<AdminUser, "deleted_at" | "banned_at" | "is_active" | "suspended_until">): AccountStatus {
  if (user.deleted_at) return "deleted";
  if (user.banned_at && !user.is_active) return "banned";
  if (user.suspended_until) return "suspended";
  return user.is_active ? "active" : "deactivated";
}

/**
 * EnforcementActions — warn, suspend, ban, or undo whichever is in force. The
 * undo is one button, because only one state can be in force at a time.
 */
export function EnforcementActions({
  user,
  allowed,
  viewerIsAdmin,
  saving,
  onReactivate,
  onUpdated,
}: {
  user: AdminUser;
  allowed: boolean;
  viewerIsAdmin: boolean;
  saving: boolean;
  onReactivate: () => void;
  onUpdated: (user: AdminUser) => void;
}) {
  const t = useT();
  const [dialog, setDialog] = useState<Exclude<Kind, "note"> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const status = accountStatus(user);
  const name = user.username;
  const disabled = !allowed || saving || busy;
  // Core sanctions an administrator only after they are demoted.
  const isAdmin = user.role === "admin";

  async function endSuspension() {
    setBusy(true);
    setError(null);
    try {
      await api.liftAccountSuspension(user.id);
      onUpdated({ ...user, is_active: true, suspended_until: null });
    } catch (err) {
      setError(errorMessage(err, t("admin.users.updateError")));
    } finally {
      setBusy(false);
    }
  }

  const action = (kind: Exclude<Kind, "note">, label: PlainMessageKey, danger = false) => (
    <Button
      variant={danger ? "danger-outline" : "tonal"}
      size="sm"
      aria-label={`${t(label)} ${name}`}
      disabled={disabled || isAdmin}
      onClick={() => setDialog(kind)}
    >
      {t(label)}
    </Button>
  );

  return (
    <>
      {status === "active" || status === "suspended" ? action("warning", "admin.enforce.warn") : null}
      {status === "active" ? action("suspension", "admin.enforce.suspend") : null}
      {status === "suspended" ? (
        <>
          {action("suspension", "admin.enforce.changeSuspension")}
          <Button
            variant="tonal"
            size="sm"
            aria-label={`${t("admin.enforce.endSuspension")} ${name}`}
            disabled={disabled}
            onClick={() => void endSuspension()}
          >
            {t("admin.enforce.endSuspension")}
          </Button>
        </>
      ) : null}
      {/* A moderator may lift a ban but not reopen an account its owner closed, so
          core does not let them ban one either. */}
      {status !== "banned" && (status !== "deactivated" || viewerIsAdmin)
        ? action("ban", "admin.enforce.ban", true)
        : null}
      {status === "banned" || (status === "deactivated" && viewerIsAdmin) ? (
        <Button
          variant="tonal"
          size="sm"
          aria-label={
            status === "banned"
              ? `${t("admin.enforce.unban")} ${name}`
              : t("admin.users.reactivateAria", { name })
          }
          disabled={disabled}
          onClick={onReactivate}
        >
          {t(status === "banned" ? "admin.enforce.unban" : "admin.users.reactivate")}
        </Button>
      ) : null}
      {isAdmin && allowed ? (
        <p className="basis-full text-xs text-fg-muted">{t("admin.enforce.demoteFirst")}</p>
      ) : null}
      {error ? (
        <p role="alert" className="basis-full text-sm text-danger">
          {error}
        </p>
      ) : null}
      {dialog ? (
        <SanctionDialog user={user} kind={dialog} onClose={() => setDialog(null)} onDone={onUpdated} />
      ) : null}
    </>
  );
}

function SanctionDialog({
  user,
  kind,
  onClose,
  onDone,
}: {
  user: AdminUser;
  kind: Exclude<Kind, "note">;
  onClose: () => void;
  onDone: (user: AdminUser) => void;
}) {
  const t = useT();
  const { formatDateTime } = useFormat();
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [preset, setPreset] = useState(String(DAY));
  const [customDays, setCustomDays] = useState("14");
  // A new suspension replaces the old one, so start from what is hidden now:
  // an unticked box would quietly put the content back up.
  const [hide, setHide] = useState(accountStatus(user) === "suspended" && !user.is_active);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const username = user.username;
  const suspending = kind === "suspension";
  const custom = preset === "custom";
  const days = Number(customDays);
  const daysValid = Number.isInteger(days) && days >= 1 && days <= MAX_DAYS;
  const seconds = custom ? days * DAY : Number(preset);
  const ready = reason.trim() !== "" && (!suspending || !custom || daysValid) && !busy;
  const changing = suspending && accountStatus(user) === "suspended";
  const verb = t(
    kind === "ban" ? "admin.enforce.ban" : changing ? "admin.enforce.changeSuspension" : suspending ? "admin.enforce.suspend" : "admin.enforce.warn",
  );

  async function submit() {
    if (!ready) return;
    setBusy(true);
    setError(null);
    const stated = reason.trim();
    const body: CreateAccountSanctionRequest = { kind, reason: stated };
    if (note.trim()) body.internal_note = note.trim();
    if (suspending) {
      body.duration_seconds = seconds;
      body.hide_content = hide;
    }
    try {
      await api.createAccountSanction(user.id, body);
    } catch (err) {
      setError(errorMessage(err, t("admin.users.updateError")));
      setBusy(false);
      return;
    }
    const now = Date.now();
    if (kind === "ban") {
      onDone({ ...user, is_active: false, suspended_until: null, ban_reason: stated, banned_at: new Date(now).toISOString() });
    } else if (suspending) {
      onDone({ ...user, is_active: !hide, suspended_until: new Date(now + seconds * 1000).toISOString() });
    } else {
      // Unchanged account, new object: the history below reloads on it.
      onDone({ ...user });
    }
    onClose();
  }

  return (
    <Modal
      title={changing ? `${verb}: ${username}` : `${verb} ${username}`}
      onClose={() => {
        // A failure after closing would go unseen.
        if (!busy) onClose();
      }}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <p className="text-[13px] leading-relaxed text-fg-muted">
          {kind === "ban"
            ? t("admin.enforce.body.ban", { username })
            : suspending
              ? changing && user.suspended_until
                ? t("admin.enforce.body.change", { when: formatDateTime(user.suspended_until) })
                : t("admin.enforce.body.suspension", { username })
              : t("admin.enforce.body.warning", { username })}
        </p>
        {suspending ? (
          <>
            <Select label={t("admin.enforce.duration")} value={preset} onChange={(e) => setPreset(e.target.value)}>
              {PRESETS.map((p) => (
                <option key={p.seconds} value={p.seconds}>
                  {t(p.key)}
                </option>
              ))}
              <option value="custom">{t("admin.enforce.for.custom")}</option>
            </Select>
            {custom ? (
              <Input
                type="number"
                inputMode="numeric"
                min={1}
                max={MAX_DAYS}
                label={t("admin.enforce.days")}
                value={customDays}
                error={daysValid ? undefined : t("admin.enforce.daysInvalid")}
                onChange={(e) => setCustomDays(e.target.value)}
              />
            ) : null}
            <Checkbox label={t("admin.enforce.hide")} checked={hide} onChange={(e) => setHide(e.target.checked)} />
          </>
        ) : null}
        <Textarea
          label={t("admin.enforce.reason")}
          rows={3}
          maxLength={MAX_REASON}
          hint={t("admin.enforce.reasonHint")}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        <Textarea
          label={t("admin.enforce.note")}
          rows={2}
          maxLength={MAX_NOTE}
          hint={t("admin.enforce.noteHint")}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
        <div className="flex items-center gap-2">
          <Button type="submit" variant={kind === "warning" ? "primary" : "danger"} disabled={!ready}>
            {busy ? t("admin.enforce.busy") : changing ? verb : `${verb} ${username}`}
          </Button>
          <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>
            {t("common.cancel")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** EnforcementHistory — everything staff did to the account, plus private notes. */
export function EnforcementHistory({
  user,
}: {
  user: Pick<AdminUser, "id" | "username" | "banned_at" | "is_active" | "suspended_until"> & { deleted_at?: string | null };
}) {
  const t = useT();
  const { formatDateTime } = useFormat();
  const headingId = useId();
  const [rows, setRows] = useState<AccountSanction[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [send, setSend] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [version, setVersion] = useState(0);

  // `user` is replaced after every action, which is what refreshes the list.
  useEffect(() => {
    const controller = new AbortController();
    api
      .listAccountSanctions(user.id, controller.signal)
      .then((res) => {
        setRows(res.sanctions);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(err, t("admin.enforce.historyError")));
      });
    return () => controller.abort();
  }, [user, version, t]);

  async function addNote() {
    setSaving(true);
    setNoteError(null);
    try {
      await api.createAccountSanction(user.id, { kind: "note", internal_note: note.trim(), ...(send ? { send_to_user: true } : {}) });
      setNote("");
      setSend(false);
      setVersion((v) => v + 1);
    } catch (err) {
      setNoteError(errorMessage(err, t("admin.users.updateError")));
    } finally {
      setSaving(false);
    }
  }

  const outcome = (s: AccountSanction) => {
    if (s.lifted_at) {
      const when = formatDateTime(s.lifted_at);
      return s.lifted_by ? t("admin.enforce.liftedBy", { name: s.lifted_by, when }) : t("admin.enforce.ended", { when });
    }
    return s.ends_at ? t("admin.enforce.until", { when: formatDateTime(s.ends_at) }) : null;
  };

  return (
    <section aria-labelledby={headingId} className="rounded-2xl bg-surface-muted p-4">
      <h3 id={headingId} className="text-[13.5px] font-semibold text-fg">
        {t("admin.enforce.history")}
      </h3>
      {error ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
          <Button variant="secondary" size="sm" onClick={() => setVersion((v) => v + 1)}>
            {t("common.retry")}
          </Button>
        </div>
      ) : rows === null ? (
        <Spinner />
      ) : rows.length === 0 ? (
        <p className="mt-2 text-[13px] text-fg-muted">{t("admin.enforce.historyEmpty")}</p>
      ) : (
        <ul className="mt-2 divide-y divide-border-subtle">
          {rows.map((s) => (
            <li key={s.id} className="py-2.5 text-[13px] leading-relaxed text-fg-muted">
              <p>
                <span className="font-semibold text-fg">{t(KIND_LABEL[s.kind])}</span>
                <span aria-hidden> · </span>
                {formatDateTime(s.created_at)}
                <span aria-hidden> · </span>
                {s.created_by ?? t("admin.enforce.formerStaff")}
              </p>
              {outcome(s) ? <p>{outcome(s)}</p> : null}
              {s.hide_content ? <p>{t("admin.enforce.contentHidden")}</p> : null}
              {s.acknowledged_at ? <p>{t("admin.enforce.read", { when: formatDateTime(s.acknowledged_at) })}</p> : null}
              {s.reason ? <p className="break-words text-fg">{s.reason}</p> : null}
              {s.internal_note ? (
                <p className="break-words whitespace-pre-line">
                  <span className="font-semibold">{t(s.sent_at ? "admin.enforce.sentToUser" : "admin.enforce.staffOnly")}</span> {s.internal_note}
                </p>
              ) : null}
              {s.appeal ? (
                <div className="mt-1.5 border-l-2 border-border pl-3">
                  <p>
                    <span className="font-semibold text-fg">{t("admin.appeals.one")}</span>
                    <span aria-hidden> · </span>
                    {t(APPEAL_STATUS[s.appeal.status].label)}
                    <span aria-hidden> · </span>
                    {formatDateTime(s.appeal.created_at)}
                  </p>
                  <p className="break-words whitespace-pre-line text-fg">{s.appeal.message}</p>
                  {s.appeal.decided_at ? (
                    <p className="break-words whitespace-pre-line">
                      <span className="font-semibold">
                        {t("admin.appeals.decidedBy", { name: s.appeal.decided_by ?? t("admin.enforce.formerStaff") })}
                      </span>{" "}
                      {s.appeal.reply}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <form
        className="mt-3 flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (note.trim() && !saving) void addNote();
        }}
      >
        <Textarea
          label={t("admin.enforce.addNote")}
          rows={2}
          maxLength={MAX_NOTE}
          hint={t(!send ? "admin.enforce.noteHint" : accountStatus({ ...user, deleted_at: user.deleted_at ?? null }) === "active" ? "admin.enforce.noteSentHint" : "admin.enforce.noteSentLater")}
          value={note}
          error={noteError ?? undefined}
          onChange={(e) => setNote(e.target.value)}
        />
        <Checkbox label={t("admin.enforce.sendNote", { username: user.username })} checked={send} onChange={(e) => setSend(e.target.checked)} />
        <Button type="submit" variant="secondary" size="sm" className="self-start" disabled={saving || !note.trim()}>
          {t(send ? "admin.enforce.saveAndSend" : "admin.enforce.saveNote")}
        </Button>
      </form>
    </section>
  );
}
