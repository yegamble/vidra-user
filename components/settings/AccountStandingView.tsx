"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { useFormat, useT } from "@/components/I18nProvider";
import { PageHeader } from "@/components/PageHeader";
import { SignInGate } from "@/components/SignInGate";
import { ShieldIcon } from "@/components/icons";
import { SettingsBackLink } from "@/components/settings/SettingsBackLink";
import { Badge, type BadgeVariant } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorState } from "@/components/ui/ErrorState";
import { Spinner } from "@/components/ui/Spinner";
import { Textarea } from "@/components/ui/Textarea";
import { ApiError, api, errorMessage } from "@/lib/api";
import type { MySanction } from "@/lib/api";
import type { PlainMessageKey } from "@/lib/i18n";
import { useSettledSession } from "@/lib/use-settled-session";

// Mirrors core (admin.MaxAppealMessageLen).
const MAX_APPEAL = 2000;

type AppealStatus = NonNullable<MySanction["appeal"]>["status"];

const KIND: Record<MySanction["kind"], PlainMessageKey> = {
  warning: "settings.standing.kind.warning",
  suspension: "settings.standing.kind.suspension",
  ban: "settings.standing.kind.ban",
};

export const APPEAL_STATUS: Record<AppealStatus, { label: PlainMessageKey; variant: BadgeVariant }> = {
  open: { label: "settings.standing.appeal.open", variant: "warning" },
  accepted: { label: "settings.standing.appeal.accepted", variant: "success" },
  declined: { label: "settings.standing.appeal.declined", variant: "strong" },
  closed: { label: "settings.standing.appeal.closed", variant: "strong" },
};

export function AccountStandingHeader() {
  const t = useT();
  return (
    <PageHeader
      above={<SettingsBackLink />}
      title={t("settings.nav.standing.title")}
      description={t("settings.standing.intro")}
    />
  );
}

/** AccountStandingView — what staff did to the reader's account, and their appeals. */
export function AccountStandingView() {
  const t = useT();
  const viewer = useSettledSession();
  if (viewer.settled && !viewer.authed) {
    return <SignInGate title={t("settings.standing.signIn")}>{t("settings.standing.signInWhy")}</SignInGate>;
  }
  if (!viewer.settled) return <Spinner label={t("settings.standing.loading")} />;
  return <Standing key={viewer.viewerKey} />;
}

function Standing() {
  const t = useT();
  const [rows, setRows] = useState<MySanction[] | null>(null);
  const [failed, setFailed] = useState(false);

  // Resolves once the new list is in place, so an entry can stay busy until then.
  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await api.listMySanctions(signal);
      if (signal?.aborted) return;
      setRows(res.sanctions);
      setFailed(false);
    } catch {
      if (!signal?.aborted) setFailed(true);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.resolve().then(() => load(controller.signal));
    return () => controller.abort();
  }, [load]);

  // A refresh that fails after a save keeps what is on screen.
  if (failed && rows === null) return <ErrorState message={t("settings.standing.error")} onRetry={() => void load()} />;
  if (rows === null) return <Spinner label={t("settings.standing.loading")} />;
  if (rows.length === 0) {
    return (
      <EmptyState
        icon={<ShieldIcon size={22} />}
        title={t("settings.standing.empty")}
        message={t("settings.standing.emptyMessage")}
      />
    );
  }
  return (
    <ul className="flex flex-col gap-3">
      {rows.map((s) => (
        <li key={s.id}>
          <SanctionEntry sanction={s} onAppeal={(message) => api.appealMySanction(s.id, message)} onChanged={load} />
        </li>
      ))}
    </ul>
  );
}

/** SanctionEntry — one action and its appeal; also the whole of the signed-out appeal page. */
export function SanctionEntry({
  sanction: s,
  onAppeal,
  onChanged,
}: {
  sanction: MySanction;
  onAppeal: (message: string) => Promise<void>;
  onChanged: () => Promise<void>;
}) {
  const t = useT();
  const { formatDateTime } = useFormat();
  const [writing, setWriting] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  // Sent, even if the refresh that would show the appeal failed.
  const [sent, setSent] = useState(false);
  const card = useRef<HTMLElement>(null);

  // The button that was pressed goes away, so put focus somewhere that stays.
  const focus = (selector: "h2" | "textarea") => card.current?.querySelector<HTMLElement>(selector)?.focus();
  useEffect(() => {
    if (writing) focus("textarea");
  }, [writing]);

  function close() {
    setWriting(false);
    focus("h2");
  }

  async function run(action: () => Promise<void>, done: string) {
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      await action();
      setSaved(done);
      await onChanged();
      close();
    } catch (err) {
      setError(
        errorMessage(err, t("settings.standing.saveError"), {
          "409": t("settings.standing.settled"),
          "429": t("settings.standing.tooMany"),
        }),
      );
      // Already appealed from another tab, or no longer in force: show what is true now.
      if (err instanceof ApiError && err.status === 409) {
        await onChanged();
        close();
      }
    } finally {
      setBusy(false);
    }
  }

  const state = s.in_force
    ? s.ends_at
      ? t("settings.standing.until", { when: formatDateTime(s.ends_at) })
      : t("settings.standing.inForce")
    : t("settings.standing.over");
  const canAppeal = s.in_force && !s.appeal && !sent;
  const unread = s.kind === "warning" && s.in_force && !s.acknowledged_at;

  return (
    <article ref={card} className="rounded-2xl bg-surface p-4 shadow-soft">
      <h2 tabIndex={-1} className="focus-ring rounded text-[15px] font-semibold text-fg">{t(KIND[s.kind])}</h2>
      <p className="text-[13px] text-fg-muted">
        {formatDateTime(s.created_at)}
        <span aria-hidden> · </span>
        {state}
      </p>
      {s.reason ? <p className="mt-2 text-sm break-words whitespace-pre-line text-fg">{s.reason}</p> : null}

      {s.appeal ? (
        <div className="mt-3 rounded-xl bg-surface-muted p-3 text-sm">
          <p className="flex flex-wrap items-center gap-2 font-semibold text-fg">
            {t("settings.standing.yourAppeal")}
            <Badge variant={APPEAL_STATUS[s.appeal.status].variant} status>
              {t(APPEAL_STATUS[s.appeal.status].label)}
            </Badge>
          </p>
          <p className="mt-1 break-words whitespace-pre-line text-fg-muted">{s.appeal.message}</p>
          {s.appeal.reply ? (
            <>
              <p className="mt-2 font-semibold text-fg">{t("settings.standing.answer")}</p>
              <p className="mt-1 break-words whitespace-pre-line text-fg">{s.appeal.reply}</p>
            </>
          ) : null}
        </div>
      ) : null}

      {writing ? (
        <form
          className="mt-3 flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (message.trim() && !busy) void run(() => onAppeal(message.trim()).then(() => setSent(true)), t("settings.standing.appealSent"));
          }}
        >
          <Textarea
            label={t("settings.standing.appealLabel")}
            hint={t("settings.standing.appealHint")}
            rows={5}
            maxLength={MAX_APPEAL}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
          />
          <div className="flex gap-2">
            <Button type="submit" disabled={busy || !message.trim()}>
              {t("settings.standing.appealSend")}
            </Button>
            <Button type="button" variant="secondary" disabled={busy} onClick={close}>
              {t("common.cancel")}
            </Button>
          </div>
        </form>
      ) : unread || canAppeal ? (
        <div className="mt-3 flex flex-wrap gap-2">
          {unread ? (
            <Button size="sm" disabled={busy} onClick={() => void run(() => api.acknowledgeMyWarning(s.id), t("settings.standing.acknowledged"))}>
              {t("settings.standing.acknowledge")}
            </Button>
          ) : null}
          {canAppeal ? (
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => setWriting(true)}>
              {t("settings.standing.appealAction")}
            </Button>
          ) : null}
        </div>
      ) : null}
      <p role="status" className={saved ? "mt-2 text-sm text-fg-muted" : "sr-only"}>
        {saved}
      </p>
      {error ? (
        <p role="alert" className="mt-2 text-sm text-danger">
          {error}
        </p>
      ) : null}
    </article>
  );
}
