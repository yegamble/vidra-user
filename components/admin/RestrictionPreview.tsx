"use client";

import Link from "next/link";
import { useState } from "react";

import { useFormat, useT } from "@/components/I18nProvider";
import { PageHeader } from "@/components/PageHeader";
import { RoleGate } from "@/components/RoleGate";
import { ShieldIcon } from "@/components/icons";
import { Badge, type BadgeVariant } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorState } from "@/components/ui/ErrorState";
import { LinkButton } from "@/components/ui/LinkButton";
import { Spinner } from "@/components/ui/Spinner";
import { api, errorMessage } from "@/lib/api";
import type { RestrictionPreview as Preview } from "@/lib/api";
import type { PlainMessageKey } from "@/lib/i18n";
import { useApiResource } from "@/lib/use-api-resource";

type Previewed = Preview["accounts"][number];
type Tier = Previewed["tier"];
type Spammer = Preview["severe_spam_accounts"][number];

const TIERS: { tier: Tier; variant: BadgeVariant; label: PlainMessageKey; would: PlainMessageKey; rule: PlainMessageKey }[] = [
  { tier: "very_strong", variant: "danger", label: "admin.auto.tier.very_strong", would: "admin.auto.would.very_strong", rule: "admin.auto.rule.very_strong" },
  { tier: "moderate", variant: "warning", label: "admin.auto.tier.moderate", would: "admin.auto.would.review", rule: "admin.auto.rule.moderate" },
  { tier: "weak", variant: "strong", label: "admin.auto.tier.weak", would: "admin.auto.would.review", rule: "admin.auto.rule.weak" },
];

const SHARED = {
  device: "admin.auto.shared.device",
  address: "admin.auto.shared.address",
  network: "admin.auto.shared.network",
} as const satisfies Record<Previewed["shared"][number], PlainMessageKey>;

export function RestrictionPreviewHeader() {
  const t = useT();
  return <PageHeader title={t("admin.auto.title")} description={t("admin.auto.intro")} />;
}

/**
 * RestrictionPreview — whom automatic restrictions would affect, and why, before
 * anything applies them. Every load is written to the audit log, so nothing here
 * refetches on its own.
 */
export function RestrictionPreview() {
  return (
    <RoleGate minRole="moderator" action="see automatic checks" returnTo="/moderation/automatic">
      <Loader />
    </RoleGate>
  );
}

function Loader() {
  const t = useT();
  const res = useApiResource<Preview>((signal) => api.previewRestrictions(signal), []);
  if (res.status === "loading") {
    return (
      <div className="flex justify-center py-24">
        <Spinner label={t("admin.auto.loading")} />
      </div>
    );
  }
  if (res.status === "error" || !res.data) {
    return <ErrorState message={t("admin.auto.loadError")} onRetry={res.retry} />;
  }
  return <Result data={res.data} onData={res.setData} />;
}

function Result({ data, onData }: { data: Preview; onData: (next: Preview) => void }) {
  const t = useT();
  const { formatDateTime } = useFormat();
  const [refresh, setRefresh] = useState<{ busy: boolean; said: string; error: string | null }>({ busy: false, said: "", error: null });

  // The page stays up meanwhile, so the button just pressed keeps focus.
  async function checkAgain() {
    if (refresh.busy) return;
    setRefresh({ busy: true, said: t("admin.auto.loading"), error: null });
    try {
      onData(await api.previewRestrictions());
      setRefresh({ busy: false, said: t("admin.auto.refreshed", { when: formatDateTime(new Date().toISOString()) }), error: null });
    } catch (err) {
      setRefresh({ busy: false, said: "", error: errorMessage(err, t("admin.auto.loadError")) });
    }
  }

  const count: Record<Tier, number> = {
    very_strong: data.very_strong_count,
    moderate: data.moderate_count,
    weak: data.weak_count,
  };
  const total = count.very_strong + count.moderate + count.weak;
  // Missing from a core older than this page.
  const spammers = data.severe_spam_accounts ?? [];
  const spamCount = data.severe_spam_count ?? 0;
  const unknown = data.penalised_count - data.comparable_count;

  return (
    <>
      <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Tile variant="danger" label="admin.auto.spam.label" count={spamCount} would="admin.auto.spam.would" rule="admin.auto.spam.rule" />
        {TIERS.map((x) => (
          <Tile key={x.tier} variant={x.variant} label={x.label} count={count[x.tier]} would={x.would} rule={x.rule} />
        ))}
      </dl>
      <div className="my-4 flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 basis-72 flex-col gap-1 px-1 text-[12.5px] leading-relaxed text-fg-muted">
          <p>{t("admin.auto.compared", { count: data.comparable_count })}</p>
          {unknown > 0 ? <p>{t("admin.auto.unknown", { count: unknown })}</p> : null}
          {data.waiting_count > 0 ? <p>{t("admin.auto.waiting", { count: data.waiting_count })}</p> : null}
          {data.lapsed_count > 0 ? <p>{t("admin.auto.lapsed", { count: data.lapsed_count })}</p> : null}
          <p>{t("admin.auto.staff")}</p>
        </div>
        <div className="flex flex-col items-end gap-1">
          <Button size="sm" variant="secondary" aria-disabled={refresh.busy} onClick={() => void checkAgain()}>
            {t("admin.auto.refresh")}
          </Button>
          <p role="status" className="text-[12.5px] text-fg-muted">
            {refresh.said}
          </p>
          {refresh.error ? (
            <p role="alert" className="text-sm text-danger">
              {refresh.error}
            </p>
          ) : null}
        </div>
      </div>
      {spammers.length > 0 ? (
        <ul aria-label={t("admin.auto.spam.list")} className="mb-3 flex flex-col gap-3">
          {spammers.map((a) => (
            <li key={a.id}>
              <SpamRow account={a} />
            </li>
          ))}
        </ul>
      ) : null}
      {spamCount > spammers.length ? (
        <p className="mb-3 px-1 text-[12.5px] text-fg-muted">
          {t("admin.auto.spam.truncated", { shown: spammers.length, total: spamCount })}
        </p>
      ) : null}
      {total + spamCount === 0 ? (
        <EmptyState icon={<ShieldIcon size={24} />} title={t("admin.auto.empty")} message={t("admin.auto.emptyMessage")} />
      ) : null}
      {data.accounts.length > 0 ? (
        <ul aria-label={t("admin.auto.matches")} className="flex flex-col gap-3">
          {data.accounts.map((a) => (
            <li key={a.id}>
              <Row account={a} />
            </li>
          ))}
        </ul>
      ) : null}
      {total > data.accounts.length ? (
        <p className="mt-3 px-1 text-[12.5px] text-fg-muted">
          {t("admin.investigate.truncated", { shown: data.accounts.length, total })}
        </p>
      ) : null}
    </>
  );
}

function Tile({ variant, label, count, would, rule }: {
  variant: BadgeVariant;
  label: PlainMessageKey;
  count: number;
  would: PlainMessageKey;
  rule: PlainMessageKey;
}) {
  const t = useT();
  return (
    <div className="rounded-2xl bg-surface-muted p-4">
      <dt>
        <Badge variant={variant}>{t(label)}</Badge>
      </dt>
      <dd className="mt-2 text-2xl font-semibold text-fg tabular-nums">{count}</dd>
      <dd className="mt-1 text-[13px] font-semibold text-fg">{t(would)}</dd>
      <dd className="mt-1 text-[12.5px] leading-relaxed text-fg-muted">{t(rule)}</dd>
    </div>
  );
}

function AccountHeading({ account: a, variant, label }: { account: Previewed | Spammer; variant: BadgeVariant; label: PlainMessageKey }) {
  const t = useT();
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <Link
        href={`/admin/users?q=${encodeURIComponent(a.username)}`}
        className="focus-ring rounded font-semibold tracking-tight break-all text-fg hover:underline"
      >
        @{a.username}
      </Link>
      {a.display_name && a.display_name !== a.username ? (
        <span className="text-[13px] break-words text-fg-muted">{a.display_name}</span>
      ) : null}
      <Badge variant={variant}>{t(label)}</Badge>
    </div>
  );
}

function InvestigateLink({ account: a }: { account: Previewed | Spammer }) {
  const t = useT();
  return (
    <LinkButton
      href={`/moderation/investigate/${a.id}`}
      prefetch={false}
      variant="secondary"
      size="sm"
      className="mt-3"
      aria-label={`${t("admin.investigate.open")}: ${a.username}`}
    >
      {t("admin.investigate.open")}
    </LinkButton>
  );
}

function SpamRow({ account: a }: { account: Spammer }) {
  const t = useT();
  const { formatDateTime } = useFormat();
  return (
    <article className="rounded-2xl bg-surface-muted p-4">
      <AccountHeading account={a} variant="danger" label="admin.auto.spam.label" />
      <p className="mt-2 text-[13px] text-fg">{t("admin.auto.spam.reporters", { count: a.reporter_count })}</p>
      <ul className="mt-1 list-disc pl-5 text-[13px] leading-relaxed text-fg-muted">
        <li>{t("admin.auto.spam.reports", { count: a.report_count, when: formatDateTime(a.last_reported_at) })}</li>
        <li>{t("admin.auto.spam.opened", { when: formatDateTime(a.created_at) })}</li>
      </ul>
      <p className="mt-2 text-[13px] text-fg-muted">{t("admin.auto.spam.would")}</p>
      <InvestigateLink account={a} />
    </article>
  );
}

function Row({ account: a }: { account: Previewed }) {
  const t = useT();
  const { formatDateTime } = useFormat();
  const tier = TIERS.find((x) => x.tier === a.tier) ?? TIERS[2];
  const vars = { name: a.match.username, when: formatDateTime(a.match.since) };

  const why = [
    a.confirmed ? t("admin.auto.confirmed") : null,
    ...a.shared.map((kind) => t(SHARED[kind])),
    t(a.opened_after ? "admin.auto.openedAfter" : "admin.auto.openedBefore", { when: formatDateTime(a.created_at) }),
    a.match.first_penalised_at === a.match.since
      ? null
      : t("admin.auto.firstPenalised", { name: a.match.username, when: formatDateTime(a.match.first_penalised_at) }),
    a.reporter_count > 0 ? t("admin.auto.reporters", { count: a.reporter_count }) : null,
    a.dislike_count > 0 ? t("admin.auto.dislikes", { count: a.dislike_count }) : null,
    a.warned_at ? t("admin.auto.warned", { when: formatDateTime(a.warned_at) }) : null,
  ].filter((line) => line !== null);

  return (
    <article className="rounded-2xl bg-surface-muted p-4">
      <AccountHeading account={a} variant={tier.variant} label={tier.label} />
      <p className="mt-2 text-[13px] break-words text-fg">
        {t(a.match.penalty === "ban" ? "admin.auto.matchBanned" : "admin.auto.matchSuspended", vars)}
        {a.match_count > 1 ? ` ${t("admin.auto.matchMore", { count: a.match_count - 1 })}` : null}
      </p>
      <ul className="mt-1 list-disc pl-5 text-[13px] leading-relaxed text-fg-muted">
        {why.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <p className="mt-2 text-[13px] text-fg-muted">
        {t(tier.would)}
        {a.lapses_at ? ` ${t("admin.auto.lapses", { when: formatDateTime(a.lapses_at) })}` : null}
      </p>
      <InvestigateLink account={a} />
    </article>
  );
}
