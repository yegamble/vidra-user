"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { useFormat, useT } from "@/components/I18nProvider";
import { PageHeader } from "@/components/PageHeader";
import { RoleGate } from "@/components/RoleGate";
import { ListBoundary } from "@/components/admin/ListBoundary";
import { PagedListShell } from "@/components/admin/PagedListShell";
import { ShieldIcon } from "@/components/icons";
import { APPEAL_STATUS } from "@/components/settings/AccountStandingView";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { FilterChipGroup } from "@/components/ui/FilterChips";
import { Textarea } from "@/components/ui/Textarea";
import { ApiError, api, errorMessage } from "@/lib/api";
import type { AppealListResponse, DecideAppealRequest } from "@/lib/api";
import type { PlainMessageKey } from "@/lib/i18n";
import { usePagedList } from "@/lib/use-paged-list";

type QueuedAppeal = AppealListResponse["appeals"][number];
type Filter = "waiting" | "all";

// Mirrors core (admin.MaxAppealReplyLen).
const MAX_REPLY = 1000;

const KIND: Record<QueuedAppeal["kind"], PlainMessageKey> = {
  warning: "admin.enforce.kind.warning",
  suspension: "admin.enforce.kind.suspension",
  ban: "admin.enforce.kind.ban",
};

export function AppealsQueueHeader() {
  const t = useT();
  return <PageHeader title={t("admin.appeals.title")} description={t("admin.appeals.intro")} />;
}

/** AppealsQueueView — answers people who appealed a warning, suspension or ban. */
export function AppealsQueueView() {
  return (
    <RoleGate minRole="moderator" action="review appeals">
      <ListBoundary label="appeals">
        <Queue />
      </ListBoundary>
    </RoleGate>
  );
}

function Queue() {
  const t = useT();
  const list = usePagedList<QueuedAppeal>({
    filterKeys: ["status"],
    load: (query, signal) =>
      api
        .listAppeals(
          { status: query.filters.status === "all" ? "all" : "waiting", limit: query.limit, offset: query.offset },
          signal,
        )
        .then((res) => ({ items: res.appeals, total: res.total, limit: res.limit, offset: res.offset })),
  });
  const status: Filter = list.filters.status === "all" ? "all" : "waiting";
  const [outcome, setOutcome] = useState<{ text: string } | null>(null);
  const outcomeRef = useRef<HTMLParagraphElement>(null);

  // The answered row and its buttons go away, so focus moves to what happened.
  useEffect(() => {
    if (outcome) outcomeRef.current?.focus();
  }, [outcome]);

  // Held here because a reload unmounts the rows: a reply half written for one
  // appeal must survive answering another. One decision at a time, for the same
  // reason: its error belongs to a row that has to still be there.
  const [replies, setReplies] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  // Always ask the server again: answered appeals leave the waiting list, which
  // shifts every later page.
  function settled(text: string) {
    setOutcome({ text });
    list.reload();
  }

  // Answering the last appeal on a page leaves earlier pages to go back to.
  const { status: loadStatus, items, total, offset, limit, setOffset } = list;
  useEffect(() => {
    if (loadStatus === "ready" && items.length === 0 && total > 0 && offset > 0) {
      setOffset(Math.max(0, offset - limit));
    }
  }, [loadStatus, items, total, offset, limit, setOffset]);

  return (
    <>
      <p
        ref={outcomeRef}
        tabIndex={-1}
        role="status"
        className={outcome ? "focus-ring mb-3 rounded-xl bg-surface-muted px-3.5 py-2 text-sm text-fg" : "sr-only"}
      >
        {outcome?.text}
      </p>
      <PagedListShell
        list={list}
        noun="appeal"
        toolbar={
          <FilterChipGroup<Filter>
            label={t("admin.appeals.filterLabel")}
            options={[
              { value: "waiting", label: t("admin.appeals.filter.waiting") },
              { value: "all", label: t("admin.appeals.filter.all") },
            ]}
            value={status}
            onChange={(next) => {
              setOutcome(null);
              list.setFilter("status", next === "all" ? "all" : "");
            }}
          />
        }
        errorMessage={t("admin.appeals.loadError")}
        emptyIcon={<ShieldIcon size={24} />}
        emptyTitle={t(status === "all" ? "admin.appeals.empty.all" : "admin.appeals.empty.waiting")}
        emptyMessage={t("admin.appeals.empty.message")}
      >
        <ul className="flex flex-col gap-3">
          {list.items.map((a) => (
            <li key={a.id}>
              <AppealRow
                appeal={a}
                reply={replies[a.id] ?? ""}
                onReply={(text) => setReplies((prev) => ({ ...prev, [a.id]: text }))}
                busy={busy}
                onBusy={setBusy}
                onSettled={settled}
              />
            </li>
          ))}
        </ul>
      </PagedListShell>
    </>
  );
}

function AppealRow({
  appeal: a,
  reply,
  onReply,
  busy,
  onBusy,
  onSettled,
}: {
  appeal: QueuedAppeal;
  reply: string;
  onReply: (text: string) => void;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onSettled: (outcome: string) => void;
}) {
  const t = useT();
  const { formatDateTime, relativeTime } = useFormat();
  const [error, setError] = useState<string | null>(null);

  const acceptLabel = t(
    a.kind === "ban" ? "admin.appeals.acceptBan" : a.kind === "suspension" ? "admin.appeals.acceptSuspension" : "admin.appeals.acceptWarning",
  );

  async function decide(decision: DecideAppealRequest["decision"]) {
    onBusy(true);
    setError(null);
    const text = reply.trim();
    try {
      await api.decideAppeal(a.id, text ? { decision, reply: text } : { decision });
      onSettled(t(decision === "accept" ? "admin.appeals.accepted" : "admin.appeals.declined", { name: a.username }));
    } catch (err) {
      // Someone else answered first, or the action ended.
      if (err instanceof ApiError && err.status === 409) onSettled(t("admin.appeals.alreadySettled"));
      else setError(errorMessage(err, t("admin.appeals.decideError")));
    } finally {
      onBusy(false);
    }
  }

  return (
    <article className="rounded-2xl bg-surface-muted p-4">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Link
          href={`/admin/users?q=${encodeURIComponent(a.username)}`}
          className="focus-ring rounded font-semibold tracking-tight text-fg hover:underline"
        >
          @{a.username}
        </Link>
        <Badge variant={APPEAL_STATUS[a.status].variant} status>
          {t(APPEAL_STATUS[a.status].label)}
        </Badge>
        <span className="text-[13px] text-fg-muted">{relativeTime(a.created_at)}</span>
      </div>
      <p className="mt-1 text-[13px] text-fg-muted">
        {t(KIND[a.kind])}
        <span aria-hidden> · </span>
        {formatDateTime(a.sanctioned_at)}
        <span aria-hidden> · </span>
        {a.sanctioned_by ?? t("admin.enforce.formerStaff")}
        {a.ends_at ? (
          <>
            <span aria-hidden> · </span>
            {t("admin.appeals.ends", { when: formatDateTime(a.ends_at) })}
          </>
        ) : null}
      </p>
      {a.reason ? (
        <p className="mt-1 text-[13px] break-words text-fg-muted">
          <span className="font-semibold">{t("admin.appeals.reason")}</span> {a.reason}
        </p>
      ) : null}
      <blockquote className="mt-2 border-l-2 border-border pl-3 text-sm break-words whitespace-pre-line text-fg">
        {a.message}
      </blockquote>

      {a.status === "open" ? (
        <div className="mt-3 flex flex-col gap-2">
          <Textarea
            label={t("admin.appeals.reply")}
            hint={t("admin.appeals.replyHint")}
            rows={2}
            maxLength={MAX_REPLY}
            value={reply}
            onChange={(e) => onReply(e.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              aria-label={`${acceptLabel}: ${a.username}, ${t(KIND[a.kind])}, ${formatDateTime(a.sanctioned_at)}`}
              disabled={busy}
              onClick={() => void decide("accept")}
            >
              {acceptLabel}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              aria-label={`${t("admin.appeals.decline")}: ${a.username}, ${t(KIND[a.kind])}, ${formatDateTime(a.sanctioned_at)}`}
              disabled={busy}
              onClick={() => void decide("decline")}
            >
              {t("admin.appeals.decline")}
            </Button>
          </div>
        </div>
      ) : a.decided_at ? (
        <p className="mt-2 text-[13px] break-words whitespace-pre-line text-fg-muted">
          <span className="font-semibold">
            {t("admin.appeals.decidedBy", { name: a.decided_by ?? t("admin.enforce.formerStaff") })}
          </span>{" "}
          {a.reply}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="mt-2 text-sm text-danger">
          {error}
        </p>
      ) : null}
    </article>
  );
}
