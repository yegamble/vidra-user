"use client";

import Link from "next/link";
import { useId, useState } from "react";

import { useFormat, useT } from "@/components/I18nProvider";
import { PageHeader } from "@/components/PageHeader";
import { RoleGate } from "@/components/RoleGate";
import { accountStatus, EnforcementHistory } from "@/components/admin/AccountEnforcement";
import { OwnerPill, RolePill } from "@/components/admin/AdminControls";
import { useSession } from "@/components/auth/AuthProvider";
import { Badge, type BadgeVariant } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorState } from "@/components/ui/ErrorState";
import { LinkButton } from "@/components/ui/LinkButton";
import { Spinner } from "@/components/ui/Spinner";
import { ApiError, api, errorMessage } from "@/lib/api";
import type { AccountInvestigation as Investigation } from "@/lib/api";
import type { PlainMessageKey } from "@/lib/i18n";
import { reasonLabel } from "@/lib/report-reasons";
import { useApiResource } from "@/lib/use-api-resource";

type Linked = Investigation["linked"][number];
type Account = Investigation["account"];
type Review = Linked["review"];
type Verdict = NonNullable<Review>["verdict"];

const STRENGTH: Record<NonNullable<Linked["strength"]>, { label: PlainMessageKey; variant: BadgeVariant }> = {
  strong: { label: "admin.investigate.strength.strong", variant: "danger" },
  moderate: { label: "admin.investigate.strength.moderate", variant: "warning" },
  weak: { label: "admin.investigate.strength.weak", variant: "strong" },
};

const SHARED = {
  device: "admin.investigate.shared.device",
  address: "admin.investigate.shared.address",
  network: "admin.investigate.shared.network",
} as const satisfies Record<Linked["evidence"][number]["kind"], string>;

// Core stops counting one past this (admin.linkCrowd).
const COUNTED = 50;

type Refusal = "admin.investigate.refused.forbidden" | "admin.investigate.refused.gone";
const REFUSED: Record<number, Refusal | undefined> = {
  403: "admin.investigate.refused.forbidden",
  404: "admin.investigate.refused.gone",
  422: "admin.investigate.refused.gone",
};

const usersHref = (username: string) => `/admin/users?q=${encodeURIComponent(username)}`;
const statusOf = (a: Account) => accountStatus({ ...a, deleted_at: null });

/**
 * AccountInvestigation — the accounts that seem to belong to the same person as
 * this one, why, and what staff decided about each. Every load is written to
 * the audit log, so nothing here refetches on its own.
 */
export function AccountInvestigation({ userId }: { userId: string }) {
  return (
    <RoleGate minRole="moderator" action="investigate accounts" returnTo={`/moderation/investigate/${encodeURIComponent(userId)}`}>
      <Loader key={userId} userId={userId} />
    </RoleGate>
  );
}

function Loader({ userId }: { userId: string }) {
  const t = useT();
  // A refusal is an answer, not a failure: asking again cannot change it, and
  // core records every refused attempt.
  const res = useApiResource<Investigation | Refusal>(
    (signal) =>
      api.investigateAccount(userId, signal).catch((err: unknown) => {
        const refusal = err instanceof ApiError ? REFUSED[err.status] : undefined;
        if (refusal) return refusal;
        throw err;
      }),
    [userId],
  );
  if (res.status === "loading") {
    return (
      <div className="flex justify-center py-24">
        <Spinner label={t("admin.investigate.loading")} />
      </div>
    );
  }
  if (res.status === "error" || !res.data) {
    return (
      <>
        <Header />
        <ErrorState message={t("admin.investigate.loadError")} onRetry={res.retry} />
      </>
    );
  }
  if (typeof res.data === "string") {
    return (
      <>
        <Header />
        <EmptyState title={t(res.data)} />
      </>
    );
  }
  return <Result data={res.data} />;
}

function Header({ name }: { name?: string }) {
  const t = useT();
  return (
    <PageHeader
      className="break-words"
      above={
        <Link
          href={name ? usersHref(name) : "/admin/users"}
          className="focus-ring mb-4 inline-flex rounded-[10px] text-[15px] font-medium text-accent-text"
        >
          {t(name ? "admin.investigate.find" : "admin.modNav.users")}
        </Link>
      }
      title={name ? t("admin.investigate.title", { name }) : t("admin.investigate.open")}
      description={t("admin.investigate.intro")}
    />
  );
}

/** Staff and the owner, called out; an ordinary account needs no label. */
function StaffPills({ account }: { account: Account }) {
  return (
    <>
      {account.is_owner ? <OwnerPill /> : null}
      {account.role === "user" ? null : <RolePill role={account.role} />}
    </>
  );
}

function Result({ data }: { data: Investigation }) {
  const t = useT();
  const { formatDateTime } = useFormat();
  const linkedId = useId();
  const devicesId = useId();
  const { account, devices, linked } = data;
  const status = statusOf(account);
  // Anything withheld could be the very match, so "none" must not be claimed.
  const sawAll = data.includes_staff && data.too_common_count === 0;

  return (
    <>
      <Header name={account.username} />
      <p className="mb-4 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px] text-fg-muted">
        <StaffPills account={account} />
        {t(`admin.users.status.${status}`)}
        <span aria-hidden> · </span>
        {t("admin.users.joinedOn", { when: formatDateTime(account.created_at) })}
      </p>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-start">
        <section aria-labelledby={linkedId}>
          <h2 id={linkedId} className="mb-2 text-[15px] font-semibold text-fg">
            {t("admin.investigate.linked")}
          </h2>
          {linked.length === 0 ? (
            <p className="rounded-2xl bg-surface-muted p-4 text-[13px] text-fg-muted">
              {t(
                data.recorded_count === 0
                  ? "admin.investigate.nothingRecorded"
                  : sawAll
                    ? "admin.investigate.noLinks"
                    : "admin.investigate.noLinksShown",
              )}
            </p>
          ) : (
            <ul className="flex flex-col gap-3">
              {linked.map((l) => (
                <li key={l.account.id}>
                  <LinkedRow of={account} link={l} />
                </li>
              ))}
            </ul>
          )}
          <div className="mt-3 flex flex-col gap-1 px-1 text-[12.5px] leading-relaxed text-fg-muted">
            {data.linked_total > linked.length ? (
              <p>{t("admin.investigate.truncated", { shown: linked.length, total: data.linked_total })}</p>
            ) : null}
            {data.too_common_count > 0 ? <p>{t("admin.investigate.tooCommon", { count: data.too_common_count })}</p> : null}
            {data.includes_staff ? null : <p>{t("admin.investigate.staffHidden")}</p>}
          </div>
        </section>
        <div className="flex flex-col gap-4">
          <section aria-labelledby={devicesId} className="rounded-2xl bg-surface-muted p-4">
            <h2 id={devicesId} className="text-[13.5px] font-semibold text-fg">
              {t("admin.investigate.devices")}
            </h2>
            {devices.length === 0 ? (
              <p className="mt-2 text-[13px] text-fg-muted">{t("admin.investigate.noDevices")}</p>
            ) : (
              <ul className="mt-2 divide-y divide-border-subtle">
                {devices.map((d, i) => (
                  <li key={i} className="py-2.5 text-[13px] text-fg-muted">
                    <p className="font-semibold text-fg">{d.label}</p>
                    <p>{t("admin.investigate.deviceSeen", { first: formatDateTime(d.first_seen_at), last: formatDateTime(d.last_seen_at) })}</p>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <UpheldReports data={data} />
          <EnforcementHistory user={account} />
        </div>
      </div>
    </>
  );
}

const REPORTED: Record<Investigation["upheld_reports"][number]["target_type"], PlainMessageKey> = {
  video: "admin.investigate.reported.video",
  comment: "admin.investigate.reported.comment",
  account: "admin.investigate.reported.account",
  message: "admin.investigate.reported.message",
};

type Upheld = Investigation["upheld_reports"][number];

/** What the account was reported for. Core keeps this when the content is deleted. */
function UpheldReports({ data }: { data: Investigation }) {
  const t = useT();
  const headingId = useId();
  const [removed, setRemoved] = useState<string[]>([]);
  const recent = data.recent_reporter_count;
  const reports = data.upheld_reports.filter((r) => !removed.includes(r.report_id));
  const total = data.upheld_report_total - removed.length;
  return (
    <section aria-labelledby={headingId} className="rounded-2xl bg-surface-muted p-4">
      <h2 id={headingId} tabIndex={-1} className="focus-ring rounded text-[13.5px] font-semibold text-fg">
        {t("admin.investigate.reports")}
      </h2>
      <p className="mt-2 text-[13px] text-fg-muted">
        {recent > 0 ? t("admin.investigate.reporters", { count: recent }) : t("admin.investigate.noReporters")}
      </p>
      {total === 0 ? (
        <p className="mt-1 text-[13px] text-fg-muted">{t("admin.investigate.noUpheld")}</p>
      ) : (
        <ul className="mt-2 divide-y divide-border-subtle">
          {reports.map((r) => (
            <li key={r.report_id} className="py-2.5 text-[13px] text-fg-muted">
              <UpheldRow
                report={r}
                onRemoved={() => {
                  setRemoved((ids) => [...ids, r.report_id]);
                  // The button that had focus goes with the row.
                  document.getElementById(headingId)?.focus();
                }}
              />
            </li>
          ))}
        </ul>
      )}
      {total > reports.length ? (
        <p className="mt-2 text-[12.5px] text-fg-muted">{t("admin.investigate.truncated", { shown: reports.length, total })}</p>
      ) : null}
      <p role="status" className="sr-only">
        {removed.length > 0 ? t("admin.investigate.removed") : null}
      </p>
    </section>
  );
}

function UpheldRow({ report: r, onRemoved }: { report: Upheld; onRemoved: () => void }) {
  const t = useT();
  const { formatDateTime } = useFormat();
  const { user: viewer } = useSession();
  const [step, setStep] = useState<"idle" | "confirm" | "removing">("idle");
  const [error, setError] = useState<string | null>(null);
  const questionId = useId();

  const what = [t(REPORTED[r.target_type]), ...r.predefined_reasons.map(reasonLabel)].join(" · ");
  // Each button goes when pressed: hand its focus to the one that replaces it, and
  // to Cancel rather than Confirm, so a held key cannot answer the question.
  const [asked, setAsked] = useState(false);

  async function remove() {
    if (step === "removing") return;
    setStep("removing");
    setError(null);
    try {
      await api.deleteReport(r.report_id);
      onRemoved();
    } catch (err) {
      setError(errorMessage(err, t("admin.investigate.removeError")));
      setStep("idle");
    }
  }

  return (
    <>
      <p className="font-semibold break-words text-fg">
        {what}
      </p>
      <p>{t("admin.investigate.upheldAt", { reported: formatDateTime(r.reported_at), upheld: formatDateTime(r.upheld_at) })}</p>
      {r.report_exists ? (
        <Link href={`/moderation/reports/${r.report_id}`} className="focus-ring rounded font-medium text-accent-text hover:underline">
          {t("admin.investigate.openReport")}
        </Link>
      ) : (
        <p>{t("admin.investigate.contentGone")}</p>
      )}
      {/* A report that still exists is corrected where it was decided. */}
      {!r.report_exists && viewer?.role === "admin" ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {step === "idle" ? (
            <Button
              key="remove"
              autoFocus={asked}
              size="sm"
              variant="secondary"
              aria-label={`${t("admin.investigate.remove")}: ${what}, ${formatDateTime(r.reported_at)}`}
              onClick={() => {
                setAsked(true);
                setStep("confirm");
              }}
            >
              {t("admin.investigate.remove")}
            </Button>
          ) : (
            <>
              <p id={questionId}>{t("admin.investigate.removeConfirm")}</p>
              <Button
                key="cancel"
                autoFocus
                size="sm"
                variant="ghost"
                aria-describedby={questionId}
                aria-disabled={step === "removing"}
                onClick={() => (step === "confirm" ? setStep("idle") : undefined)}
              >
                {t("common.cancel")}
              </Button>
              <Button key="confirm" size="sm" variant="secondary" aria-disabled={step === "removing"} onClick={() => void remove()}>
                {t("admin.queue.confirm")}
              </Button>
            </>
          )}
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="mt-1 text-danger">
          {error}
        </p>
      ) : null}
    </>
  );
}

function LinkedRow({ of, link }: { of: Account; link: Linked }) {
  const t = useT();
  const { formatDateTime } = useFormat();
  const { user: viewer } = useSession();
  const [review, setReview] = useState<Review>(link.review);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const other = link.account;
  const status = statusOf(other);

  async function decide(verdict: Verdict | null) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (verdict) await api.reviewAccountLink(of.id, other.id, verdict);
      else await api.clearAccountLinkReview(of.id, other.id);
      setReview(verdict && { verdict, decided_by: viewer?.username ?? null, decided_at: new Date().toISOString() });
    } catch (err) {
      setError(errorMessage(err, t("admin.investigate.decideError")));
    } finally {
      setBusy(false);
    }
  }

  // account_count is about the least shared item only, so with several of a kind
  // it must not read as being about all of them.
  const spread = (e: Linked["evidence"][number]) =>
    e.account_count > COUNTED
      ? t(e.shared_count > 1 ? "admin.investigate.leastUsedByCrowd" : "admin.investigate.usedByCrowd")
      : e.account_count > 2
      ? t(e.shared_count > 1 ? "admin.investigate.leastUsedBy" : "admin.investigate.usedBy", { count: e.account_count })
      : t(e.shared_count > 1 ? "admin.investigate.leastOnlyThese" : "admin.investigate.onlyThese");

  const choice = (verdict: Verdict, label: PlainMessageKey) => (
    <Button
      size="sm"
      variant={review?.verdict === verdict ? "primary" : "secondary"}
      aria-pressed={review?.verdict === verdict}
      aria-label={`${t(label)}: ${other.username}`}
      // Not `disabled`: that would drop keyboard focus from the button just pressed.
      aria-disabled={busy}
      // Pressing the current decision again withdraws it.
      onClick={() => void decide(review?.verdict === verdict ? null : verdict)}
    >
      {t(label)}
    </Button>
  );

  return (
    <article className="rounded-2xl bg-surface-muted p-4">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Link
          href={usersHref(other.username)}
          className="focus-ring rounded font-semibold tracking-tight break-all text-fg hover:underline"
        >
          @{other.username}
        </Link>
        {other.display_name && other.display_name !== other.username ? (
          <span className="text-[13px] break-words text-fg-muted">{other.display_name}</span>
        ) : null}
        <StaffPills account={other} />
        {link.strength ? (
          <Badge variant={STRENGTH[link.strength].variant}>{t(STRENGTH[link.strength].label)}</Badge>
        ) : null}
        {status === "active" ? null : (
          <Badge variant="danger" status>
            {t(`admin.users.status.${status}`)}
          </Badge>
        )}
      </div>
      <p className="mt-1 text-[13px] text-fg-muted">{t("admin.users.joinedOn", { when: formatDateTime(other.created_at) })}</p>
      {link.evidence.length === 0 ? (
        <p className="mt-2 text-[13px] text-fg-muted">{t("admin.investigate.noEvidence")}</p>
      ) : (
        <ul className="mt-2 flex flex-col gap-2">
          {link.evidence.map((e) => (
            <li key={e.kind} className="text-[13px] leading-relaxed text-fg-muted">
              <p className="text-fg">
                <span className="font-semibold">{t(SHARED[e.kind], { count: e.shared_count })}</span>
                <span aria-hidden> · </span>
                {spread(e)}
              </p>
              <p className="break-words">
                {t("admin.investigate.lastSeen", {
                  name: of.username,
                  when: formatDateTime(e.last_seen_at),
                  other: other.username,
                  otherWhen: formatDateTime(e.other_last_seen_at),
                })}
              </p>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {choice("confirmed", "admin.investigate.confirm")}
        {choice("dismissed", "admin.investigate.dismiss")}
        <LinkButton
          href={`/moderation/investigate/${other.id}`}
          prefetch={false}
          variant="ghost"
          size="sm"
          aria-label={`${t("admin.investigate.open")}: ${other.username}`}
        >
          {t("admin.investigate.open")}
        </LinkButton>
      </div>
      <p role="status" className={review ? "mt-2 text-[12.5px] text-fg-muted" : "sr-only"}>
        {review
          ? t(review.verdict === "confirmed" ? "admin.investigate.confirmedBy" : "admin.investigate.dismissedBy", {
              name: review.decided_by ?? t("admin.enforce.formerStaff"),
              when: formatDateTime(review.decided_at),
            })
          : null}
      </p>
      {error ? (
        <p role="alert" className="mt-2 text-sm text-danger">
          {error}
        </p>
      ) : null}
    </article>
  );
}
