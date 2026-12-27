"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { useT } from "@/components/I18nProvider";
import { SanctionEntry } from "@/components/settings/AccountStandingView";
import { Alert } from "@/components/ui/Alert";
import { ErrorState } from "@/components/ui/ErrorState";
import { Spinner } from "@/components/ui/Spinner";
import { ApiError, authApi } from "@/lib/api";
import type { MySanction } from "@/lib/api";

/**
 * AppealForm — read and appeal one suspension or ban without signing in. The
 * token in the link, from the notice or a refused sign-in, is the only proof.
 */
export function AppealForm({ token }: { token: string }) {
  const t = useT();
  const [sanction, setSanction] = useState<MySanction | null>(null);
  const [problem, setProblem] = useState<"link" | "load" | null>(token ? null : "link");

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!token) return;
      try {
        const found = await authApi.lookupAppeal(token, signal);
        if (signal?.aborted) return;
        setSanction(found);
        setProblem(null);
      } catch (err) {
        if (!signal?.aborted) setProblem(err instanceof ApiError && err.status === 400 ? "link" : "load");
      }
    },
    [token],
  );

  useEffect(() => {
    const controller = new AbortController();
    void Promise.resolve().then(() => load(controller.signal));
    return () => controller.abort();
  }, [load]);

  // A refresh that fails after sending keeps what is on screen.
  if (sanction) {
    return (
      <div className="flex flex-col gap-4">
        <SanctionEntry
          sanction={sanction}
          onAppeal={(message) => authApi.appealWithToken(token, message)}
          onChanged={() => load()}
        />
        {sanction.in_force ? <p className="text-center text-sm text-fg-muted">{t("auth.appeal.comeBack")}</p> : <SignInLink />}
      </div>
    );
  }
  if (problem === "load") return <ErrorState message={t("auth.appeal.error")} onRetry={() => void load()} />;
  if (problem === "link") {
    return (
      <div className="flex flex-col gap-4">
        <Alert>{t("auth.appeal.badLink")}</Alert>
        <SignInLink />
      </div>
    );
  }
  return <Spinner label={t("auth.appeal.loading")} />;
}

function SignInLink() {
  const t = useT();
  return (
    <p className="text-center text-sm">
      <Link
        href="/login"
        className="focus-ring rounded-sm font-semibold text-accent-text transition-opacity hover:opacity-80"
      >
        {t("auth.signIn")}
      </Link>
    </p>
  );
}
