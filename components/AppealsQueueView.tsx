"use client";

import Link from "next/link";
import { useState } from "react";

import { useT } from "@/components/I18nProvider";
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
import { api, errorMessage } from "@/lib/api";
import type { AppealListResponse, DecideAppealRequest } from "@/lib/api";
import { formatDateTime, relativeTime } from "@/lib/format";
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
  const { patch } = list;

  return (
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
          onChange={(next) => list.setFilter("status", next === "all" ? "all" : "")}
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
            {/* An answered row stays, showing its outcome, until the next load. */}
            <AppealRow
              appeal={a}
              onDecided={(decided) => patch((rows) => rows.map((r) => (r.id === decided.id ? decided : r)))}
            />
          </li>
        ))}
      </ul>
    </PagedListShell>
  );
}

function AppealRow({ appeal: a, onDecided }: { appeal: QueuedAppeal; onDecided: (a: QueuedAppeal) => void }) {
  const t = useT();
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function decide(decision: DecideAppealRequest["decision"]) {
    setBusy(true);
    setError(null);
    const text = reply.trim();
    try {
      await api.decideAppeal(a.id, text ? { decision, reply: text } : { decision });
      onDecided({ ...a, status: decision === "accept" ? "accepted" : "declined", reply: text, decided_at: new Date().toISOString() });
    } catch (err) {
      setError(errorMessage(err, t("admin.appeals.decideError")));
    } finally {
      setBusy(false);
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
            onChange={(e) => setReply(e.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              aria-label={t("admin.appeals.acceptAria", { name: a.username })}
              disabled={busy}
              onClick={() => void decide("accept")}
            >
              {t(a.kind === "ban" ? "admin.appeals.acceptBan" : a.kind === "suspension" ? "admin.appeals.acceptSuspension" : "admin.appeals.acceptWarning")}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              aria-label={t("admin.appeals.declineAria", { name: a.username })}
              disabled={busy}
              onClick={() => void decide("decline")}
            >
              {t("admin.appeals.decline")}
            </Button>
          </div>
        </div>
      ) : a.reply ? (
        <p className="mt-2 text-[13px] break-words text-fg-muted">
          <span className="font-semibold">{t("admin.appeals.answered")}</span> {a.reply}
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
