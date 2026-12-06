"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useT } from "@/components/I18nProvider";
import { Button, Card, Checkbox, ErrorState, Input, Spinner } from "@/components/ui";
import { api, errorMessage, fieldErrors, type InstanceSettingsResponse } from "@/lib/api";
import type { PlainMessageKey } from "@/lib/i18n";

// The verified IPFS playback knobs (vidra-core internal/instancesettings,
// section ipfs_reference). Every byte of verified playback still comes from
// this instance's own node reading its own storage, so no copy here may claim
// offload, savings or delivery "from the network". Bounds mirror the server's
// validators; the server re-checks and its 422 is shown per field.
const GIB = 1024 ** 3;
const MBIT_PER_S = 1_000_000 / 8; // the contract stores bytes per second
const numeric: readonly { key: string; label: PlainMessageKey; hint: PlainMessageKey; unit: number; min: number; max: number; whole: boolean }[] = [
  { key: "ipfs_reference_holdback_days", label: "admin.ipfsReference.holdback.label", hint: "admin.ipfsReference.holdback.hint", unit: 1, min: 0, max: 365, whole: true },
  { key: "ipfs_reference_daily_budget_bytes", label: "admin.ipfsReference.cap.label", hint: "admin.ipfsReference.cap.hint", unit: GIB, min: GIB, max: Number.MAX_SAFE_INTEGER, whole: false },
  { key: "ipfs_reference_gateway_bytes_per_second", label: "admin.ipfsReference.ceiling.label", hint: "admin.ipfsReference.ceiling.hint", unit: MBIT_PER_S, min: 125_000, max: Number.MAX_SAFE_INTEGER, whole: false },
];
const DEFAULT_KEY = "player_ipfs_verified_default";
type Stored = Record<string, number | boolean>;

function pick(response: InstanceSettingsResponse): Stored | null {
  const stored: Stored = {};
  for (const s of response.settings) {
    if (typeof s.value === "number" || typeof s.value === "boolean") stored[s.key] = s.value;
  }
  const complete = numeric.every(({ key }) => typeof stored[key] === "number") && typeof stored[DEFAULT_KEY] === "boolean";
  return complete ? stored : null;
}

// Display value: at most three decimals, so 1.5 GiB reads "1.5", not 1.4999….
const display = (bytes: number, unit: number) => String(Math.round((bytes / unit) * 1000) / 1000);

export function IPFSReferenceSettingsForm() {
  const t = useT();
  const [saved, setSaved] = useState<Stored | null>(null);
  const [text, setText] = useState<Record<string, string>>({});
  const [isDefault, setIsDefault] = useState(false);
  const [state, setState] = useState<"loading" | "ready" | "absent" | "error">("loading");
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [alert, setAlert] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const adopt = (response: InstanceSettingsResponse) => {
    const stored = pick(response);
    if (!stored) { setState("absent"); return; }
    setSaved(stored);
    setText(Object.fromEntries(numeric.map(({ key, unit }) => [key, display(stored[key] as number, unit)])));
    setIsDefault(stored[DEFAULT_KEY] as boolean);
    setState("ready");
  };

  useEffect(() => {
    const controller = new AbortController();
    api.getInstanceSettings(controller.signal).then((r) => { if (!controller.signal.aborted) adopt(r); })
      .catch(() => { if (!controller.signal.aborted) setState("error"); });
    return () => controller.abort();
  }, [reload]);

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!saved || busy) return;
    const patch: Stored = {};
    const invalid: Record<string, string> = {};
    for (const { key, unit, min, max, whole } of numeric) {
      const raw = text[key]?.trim() ?? "";
      const value = Math.round(Number(raw) * unit);
      const ok = raw !== "" && Number.isFinite(Number(raw)) && (!whole || Number.isInteger(Number(raw)))
        && Number.isSafeInteger(value) && value >= min && value <= max;
      if (!ok) invalid[key] = t("admin.ipfsReference.outOfRange");
      // An unchanged display value keeps the stored bytes, so rounding for
      // display never rewrites a value the admin did not touch.
      else if (raw !== display(saved[key] as number, unit)) patch[key] = value;
    }
    setErrors(invalid); setNotice(null);
    if (Object.keys(invalid).length > 0) { setAlert(t("admin.ipfsReference.invalid")); return; }
    if (isDefault !== saved[DEFAULT_KEY]) patch[DEFAULT_KEY] = isDefault;
    if (Object.keys(patch).length === 0) { setAlert(null); setNotice(t("admin.ipfsReference.saved")); return; }
    setBusy(true); setAlert(null);
    try {
      adopt(await api.updateInstanceSettings(patch));
      setNotice(t("admin.ipfsReference.saved"));
    } catch (err) {
      const fields = fieldErrors(err) ?? {};
      setErrors(fields);
      const first = Object.values(fields)[0];
      setAlert(first ? t("admin.ipfsReference.refused", { message: first }) : errorMessage(err, t("admin.ipfsReference.saveError")));
    } finally { setBusy(false); }
  };

  if (state === "loading") return <Spinner label={t("admin.ipfsReference.loading")} />;
  if (state === "error") return <ErrorState message={t("admin.ipfsReference.loadError")} onRetry={() => { setState("loading"); setReload((n) => n + 1); }} />;
  return (
    <Card className="max-w-4xl">
      <form aria-labelledby="ipfs-reference-settings-heading" className="flex flex-col gap-5" onSubmit={(event) => void save(event)} noValidate>
        <div>
          <h2 id="ipfs-reference-settings-heading" className="text-[15px] font-bold tracking-tight text-fg">{t("admin.ipfsReference.title")}</h2>
          <p className="mt-1 text-sm text-fg-muted">{t("admin.ipfsReference.intro")}</p>
        </div>
        {state === "absent" ? <p className="text-sm text-fg-muted">{t("admin.ipfsReference.absent")}</p> : <>
          <fieldset disabled={busy} className="flex flex-col gap-4">
            <div className="grid gap-4 sm:grid-cols-3">
              {numeric.map(({ key, label, hint, unit, min, max, whole }) => (
                <Input key={key} label={t(label)} hint={t(hint)} error={errors[key]} type="number" inputMode={whole ? "numeric" : "decimal"}
                  step={whole ? 1 : "any"} min={min / unit} max={max === Number.MAX_SAFE_INTEGER ? undefined : max / unit}
                  value={text[key] ?? ""} onChange={(event) => setText({ ...text, [key]: event.target.value })} />
              ))}
            </div>
            <div className="flex flex-col gap-1">
              <Checkbox label={t("admin.ipfsReference.default.label")} checked={isDefault} onChange={(event) => setIsDefault(event.target.checked)} />
              <p className="pl-6 text-xs text-fg-muted">{t("admin.ipfsReference.default.hint")}</p>
            </div>
          </fieldset>
          {alert ? <p role="alert" className="text-sm text-danger">{alert}</p> : null}
          {notice ? <p role="status" className="text-sm text-fg-muted">{notice}</p> : null}
          <div><Button type="submit" disabled={busy}>{busy ? t("admin.ipfsReference.saving") : t("admin.ipfsReference.save")}</Button></div>
        </>}
      </form>
    </Card>
  );
}
