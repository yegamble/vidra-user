"use client";

import { useMemo } from "react";
import { useLocale, useT } from "@/components/I18nProvider";
import type { UploadProgress } from "@/lib/api/upload";

export function UploadEstimate({ progress }: { progress: UploadProgress | null }) {
  const t = useT();
  const locale = useLocale();
  const units = useMemo(() => {
    const formatter = (unit: string) =>
      new Intl.NumberFormat(locale, { style: "unit", unit, maximumSignificantDigits: 3 }).format;
    return {
      slow: formatter("kilobit-per-second"),
      fast: formatter("megabit-per-second"),
      minutes: formatter("minute"),
      seconds: formatter("second"),
    };
  }, [locale]);

  if (!progress || progress.phase === "processing" || progress.loaded >= progress.total) return null;
  const { bytesPerSecond, remainingSeconds } = progress;
  if (!bytesPerSecond || !remainingSeconds || bytesPerSecond < 0 || remainingSeconds < 0) return null;
  if (!Number.isFinite(bytesPerSecond) || !Number.isFinite(remainingSeconds)) return null;

  const kbps = bytesPerSecond * 8 / 1000;
  const rate = kbps < 1000 ? units.slow(kbps) : units.fast(kbps / 1000);
  const time = remainingSeconds < 60
    ? units.seconds(Math.ceil(remainingSeconds))
    : units.minutes(Math.round(remainingSeconds / 60));
  return (
    <span className="block text-caption font-normal tabular-nums text-fg-muted">
      {t("studio.upload.estimate", { rate, time })}
    </span>
  );
}
