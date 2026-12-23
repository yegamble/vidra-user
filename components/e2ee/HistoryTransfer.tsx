"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { useT } from "@/components/I18nProvider";
import { Button, Input, Spinner } from "@/components/ui";

type Props = {
  createTransfer: (signal: AbortSignal) => Promise<{ code: string; count: number; skipped: number }>;
  importTransfer: (code: string, signal: AbortSignal) => Promise<number>;
};

type Result =
  | { kind: "code"; transfer: Awaited<ReturnType<Props["createTransfer"]>> }
  | { kind: "imported"; count: number }
  | { kind: "expired" }
  | { kind: "error"; message: string };

export function HistoryTransfer({ createTransfer, importTransfer }: Props) {
  const t = useT();
  const active = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [input, setInput] = useState("");
  const [result, setResult] = useState<Result | null>(null);

  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    if (result?.kind !== "code") return;
    const timer = setTimeout(() => setResult({ kind: "expired" }), 10 * 60_000);
    return () => clearTimeout(timer);
  }, [result]);

  async function run(action: "create" | "import") {
    const code = input.trim();
    if (active.current || (action === "import" && !code)) return;
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    setBusy(true);
    setResult(null);
    setInput("");
    try {
      const next: Result = action === "create"
        ? { kind: "code", transfer: await createTransfer(signal) }
        : { kind: "imported", count: await importTransfer(code, signal) };
      if (!signal.aborted) setResult(next);
    } catch (error) {
      if (signal.aborted) return;
      const message = error instanceof Error && error.message === "device-limit" ? t("settings.secure.deviceLimit")
        : action === "import" ? t("settings.transfer.importFailed")
        : error instanceof RangeError ? t("settings.transfer.tooLarge")
        : error instanceof Error && error.message === "empty" ? t("settings.transfer.empty")
        : t("settings.transfer.createFailed");
      setResult({ kind: "error", message });
    } finally {
      active.current = null;
      if (!signal.aborted) setBusy(false);
    }
  }

  return (
    <section className="mb-4 flex min-w-0 flex-col gap-3 rounded-2xl border border-border-subtle bg-surface p-4">
      <h2 className="text-base font-semibold">{t("settings.transfer.title")}</h2>
      <p className="text-sm text-fg-muted">{t("settings.transfer.help")}</p>
      <Button variant="secondary" className="self-start" disabled={busy || !!input.trim()} onClick={() => void run("create")}>
        {t("settings.transfer.create")}
      </Button>
      {result?.kind === "code" ? (
        <div className="flex flex-col gap-2 rounded-xl bg-surface-muted p-3 text-sm">
          <p role="status">{t("settings.transfer.ready", { count: result.transfer.count })}</p>
          {result.transfer.skipped > 0 ? <p>{t("settings.transfer.partial")}</p> : null}
          <code aria-label={t("settings.transfer.code")} className="select-all break-all font-mono text-base" dir="ltr">
            {result.transfer.code}
          </code>
          <Button variant="ghost" className="self-start" onClick={() => setResult(null)}>{t("common.dismiss")}</Button>
        </div>
      ) : null}
      {busy ? <Spinner label={t("common.loading")} /> : null}
      {result?.kind === "expired" ? <p role="status">{t("settings.transfer.expired")}</p> : null}
      <form className="flex flex-col gap-3 border-t border-border-subtle pt-3" autoComplete="off"
        onSubmit={(event) => { event.preventDefault(); void run("import"); }}>
        <Input label={t("settings.transfer.input")} type="password" maxLength={64} autoComplete="off" spellCheck={false}
          value={input} disabled={busy} onChange={(event) => setInput(event.target.value)} />
        <Button type="submit" className="self-start" disabled={busy || !input.trim()}>{t("settings.transfer.import")}</Button>
      </form>
      {result?.kind === "imported" ? (
        <p role="status">
          {t("settings.transfer.success", { count: result.count })}{" "}
          <Link href="/messages" className="focus-ring font-semibold text-accent hover:underline">{t("nav.messages")}</Link>
        </p>
      ) : null}
      {result?.kind === "error" ? <p role="alert" className="text-sm text-danger">{result.message}</p> : null}
    </section>
  );
}
