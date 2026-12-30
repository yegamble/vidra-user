"use client";

import Link from "next/link";
import { useId, useState } from "react";

import { useFormat, useT } from "@/components/I18nProvider";
import { PageHeader } from "@/components/PageHeader";
import { RoleGate } from "@/components/RoleGate";
import { accountStatus, EnforcementHistory } from "@/components/admin/AccountEnforcement";
import { useSession } from "@/components/auth/AuthProvider";
import { Badge, type BadgeVariant } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ErrorState } from "@/components/ui/ErrorState";
import { Spinner } from "@/components/ui/Spinner";
import { api, errorMessage } from "@/lib/api";
import type { AccountInvestigation as Investigation } from "@/lib/api";
import type { PlainMessageKey } from "@/lib/i18n";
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
  const res = useApiResource<Investigation>((signal) => api.investigateAccount(userId, signal), [userId]);
  if (res.status === "loading") {
    return (
      <div className="flex justify-center py-24">
        <Spinner label={t("admin.investigate.loading")} />
      </div>
    );
  }
  if (res.status === "error" || !res.data) {
    return <ErrorState message={t("admin.investigate.loadError")} onRetry={res.retry} />;
  }
  return <Result data={res.data} />;
}

function Result({ data }: { data: Investigation }) {
  const t = useT();
  const { formatDateTime } = useFormat();
  const linkedId = useId();
  const devicesId = useId();
  const { account, devices, linked } = data;
  const status = statusOf(account);

  return (
    <>
      <PageHeader
        above={
          <Link
            href={`/admin/users?q=${encodeURIComponent(account.username)}`}
            className="focus-ring mb-4 inline-flex rounded-[10px] text-[15px] font-medium text-accent-text"
          >
            {t("admin.investigate.back")}
          </Link>
        }
        title={t("admin.investigate.title", { name: account.username })}
        description={t("admin.investigate.intro")}
      />
      <p className="mb-4 text-[13px] text-fg-muted">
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
              {t(data.recorded_count === 0 ? "admin.investigate.nothingRecorded" : "admin.investigate.noLinks")}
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
          <EnforcementHistory user={account} />
        </div>
      </div>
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

  const choice = (verdict: Verdict, label: PlainMessageKey) => (
    <Button
      size="sm"
      variant={review?.verdict === verdict ? "primary" : "secondary"}
      aria-pressed={review?.verdict === verdict}
      aria-label={`${t(label)}: ${other.username}`}
      disabled={busy}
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
          href={`/moderation/investigate/${other.id}`}
          // Opening one is a recorded lookup; scrolling past it must not be.
          prefetch={false}
          className="focus-ring rounded font-semibold tracking-tight break-all text-fg hover:underline"
        >
          @{other.username}
        </Link>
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
                {e.account_count > 2 ? t("admin.investigate.usedBy", { count: e.account_count }) : t("admin.investigate.onlyThese")}
              </p>
              <p>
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
