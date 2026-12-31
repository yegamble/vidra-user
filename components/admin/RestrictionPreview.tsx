"use client";

import Link from "next/link";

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
import { api } from "@/lib/api";
import type { RestrictionPreview as Preview } from "@/lib/api";
import type { PlainMessageKey } from "@/lib/i18n";
import { useApiResource } from "@/lib/use-api-resource";

type Previewed = Preview["accounts"][number];
type Tier = Previewed["tier"];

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
  return <Result data={res.data} onRefresh={res.retry} />;
}

function Result({ data, onRefresh }: { data: Preview; onRefresh: () => void }) {
  const t = useT();
  const count: Record<Tier, number> = {
    very_strong: data.very_strong_count,
    moderate: data.moderate_count,
    weak: data.weak_count,
  };
  const total = count.very_strong + count.moderate + count.weak;
  const unknown = data.penalised_count - data.comparable_count;

  return (
    <>
      <dl className="grid gap-3 lg:grid-cols-3">
        {TIERS.map((x) => (
          <div key={x.tier} className="rounded-2xl bg-surface-muted p-4">
            <dt>
              <Badge variant={x.variant}>{t(x.label)}</Badge>
            </dt>
            <dd className="mt-2 text-2xl font-semibold text-fg tabular-nums">{count[x.tier]}</dd>
            <dd className="mt-1 text-[13px] font-semibold text-fg">{t(x.would)}</dd>
            <dd className="mt-1 text-[12.5px] leading-relaxed text-fg-muted">{t(x.rule)}</dd>
          </div>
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
        <Button size="sm" variant="secondary" onClick={onRefresh}>
          {t("admin.auto.refresh")}
        </Button>
      </div>
      {data.accounts.length === 0 ? (
        <EmptyState icon={<ShieldIcon size={24} />} title={t("admin.auto.empty")} message={t("admin.auto.emptyMessage")} />
      ) : (
        <ul className="flex flex-col gap-3">
          {data.accounts.map((a) => (
            <li key={a.id}>
              <Row account={a} />
            </li>
          ))}
        </ul>
      )}
      {total > data.accounts.length ? (
        <p className="mt-3 px-1 text-[12.5px] text-fg-muted">
          {t("admin.investigate.truncated", { shown: data.accounts.length, total })}
        </p>
      ) : null}
    </>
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
    a.reporter_count > 0 ? t("admin.auto.reporters", { count: a.reporter_count }) : null,
    a.dislike_count > 0 ? t("admin.auto.dislikes", { count: a.dislike_count }) : null,
    a.warned_at ? t("admin.auto.warned", { when: formatDateTime(a.warned_at) }) : null,
  ].filter((line) => line !== null);

  return (
    <article className="rounded-2xl bg-surface-muted p-4">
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
        <Badge variant={tier.variant}>{t(tier.label)}</Badge>
      </div>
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
    </article>
  );
}
