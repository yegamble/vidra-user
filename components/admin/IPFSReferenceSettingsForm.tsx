"use client";

import { useEffect, useId, useState, type FormEvent } from "react";
import { useT } from "@/components/I18nProvider";
import { Button, Card, Checkbox, ErrorState, Input, Spinner } from "@/components/ui";
import { ApiError, api, fieldErrors, type InstanceSettingsResponse } from "@/lib/api";
import type { PlainMessageKey } from "@/lib/i18n";
import { refreshInstanceFeatures } from "@/lib/instance-features";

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
const KEYS = [...numeric.map(({ key }) => key), DEFAULT_KEY];
type Stored = Record<string, number | boolean>;
type Loaded = { value: Stored; defaults: Stored };

function pick(response: InstanceSettingsResponse): Loaded | null {
  const value: Stored = {};
  const defaults: Stored = {};
  for (const s of response.settings) {
    if (!KEYS.includes(s.key)) continue;
    if (typeof s.value === "number" || typeof s.value === "boolean") value[s.key] = s.value;
    if (typeof s.default === "number" || typeof s.default === "boolean") defaults[s.key] = s.default;
  }
  const complete = numeric.every(({ key }) => typeof value[key] === "number") && typeof value[DEFAULT_KEY] === "boolean";
  return complete ? { value, defaults } : null;
}

// Display value: at most three decimals, so 1.5 GiB reads "1.5", not 1.4999….
const display = (bytes: number, unit: number) => String(Math.round((bytes / unit) * 1000) / 1000);

export function IPFSReferenceSettingsForm({ onSaved }: { onSaved?: () => void } = {}) {
  const t = useT();
  const hintId = useId();
  const [saved, setSaved] = useState<Loaded | null>(null);
  // null: not answered yet; "unknown": the instance read failed.
  const [featureOn, setFeatureOn] = useState<boolean | "unknown" | null>(null);
  const [text, setText] = useState<Record<string, string>>({});
  const [isDefault, setIsDefault] = useState(false);
  const [state, setState] = useState<"loading" | "ready" | "absent" | "error">("loading");
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [alert, setAlert] = useState<string | null>(null);
  const [notice, setNotice] = useState("");

  const adopt = (response: InstanceSettingsResponse) => {
    const loaded = pick(response);
    if (!loaded) { setState("absent"); return; }
    setSaved(loaded);
    setText(Object.fromEntries(numeric.map(({ key, unit }) => [key, display(loaded.value[key] as number, unit)])));
    setIsDefault(loaded.value[DEFAULT_KEY] as boolean);
    setState("ready");
  };

  useEffect(() => {
    const controller = new AbortController();
    api.getInstanceSettings(controller.signal).then((r) => { if (!controller.signal.aborted) adopt(r); })
      .catch(() => { if (!controller.signal.aborted) setState("error"); });
    // The boot flag lives on the public instance document, not in settings. A
    // core without ipfs_playback has no verified playback: read that as off.
    api.getInstance(controller.signal).then((i) => { if (!controller.signal.aborted) setFeatureOn(i.ipfs_playback?.reference_enrolment === true); })
      .catch(() => { if (!controller.signal.aborted) setFeatureOn("unknown"); });
    return () => controller.abort();
  }, [reload]);

  // An edit supersedes the last outcome, including an uncertain-save warning.
  const edited = () => { setNotice(""); setAlert(null); };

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
      else if (raw !== display(saved.value[key] as number, unit)) patch[key] = value;
    }
    setErrors(invalid); setNotice("");
    if (Object.keys(invalid).length > 0) { setAlert(t("admin.ipfsReference.invalid")); return; }
    if (isDefault !== saved.value[DEFAULT_KEY]) patch[DEFAULT_KEY] = isDefault;
    setAlert(null);
    if (Object.keys(patch).length === 0) { setNotice(t("admin.ipfsReference.nothingToSave")); return; }
    setBusy(true);
    try {
      adopt(await api.updateInstanceSettings(patch));
      setNotice(t("admin.ipfsReference.saved"));
      // The instance document carries player_ipfs_verified_default as
      // ipfs_playback.verified_default; drop the cached copy.
      refreshInstanceFeatures();
      onSaved?.();
    } catch (err) {
      if (err instanceof ApiError && err.status === 422) {
        const fields = fieldErrors(err) ?? {};
        setErrors(fields);
        const first = Object.values(fields)[0];
        setAlert(first ? t("admin.ipfsReference.refused", { message: first }) : t("admin.ipfsReference.saveError"));
      } else {
        // The outcome is unknown (a timeout may follow a write): show the truth.
        // A write may have landed, so everything a save invalidates is
        // invalidated here too: the cached instance features and the page.
        setAlert(t("admin.ipfsReference.uncertain"));
        setReload((n) => n + 1);
        refreshInstanceFeatures();
        onSaved?.();
      }
    } finally { setBusy(false); }
  };

  if (state === "loading") return <Spinner label={t("admin.ipfsReference.loading")} />;
  if (state === "error") return <ErrorState message={t("admin.ipfsReference.loadError")} onRetry={() => { setState("loading"); setReload((n) => n + 1); }} />;
  const defaultText = (key: string, unit: number) => {
    const d = saved?.defaults[key];
    if (typeof d === "boolean") return t(d ? "admin.ipfsReference.defaultOn" : "admin.ipfsReference.defaultOff");
    return typeof d === "number" ? t("admin.ipfsReference.defaultValue", { value: display(d, unit) }) : "";
  };
  return (
    <Card className="max-w-4xl">
      <form aria-labelledby="ipfs-reference-settings-heading" className="flex flex-col gap-5" onSubmit={(event) => void save(event)} noValidate>
        <div>
          <h2 id="ipfs-reference-settings-heading" className="text-[15px] font-bold tracking-tight text-fg">{t("admin.ipfsReference.title")}</h2>
          <p className="mt-1 text-sm text-fg-muted">{t("admin.ipfsReference.intro")}</p>
          <p className="mt-1 text-sm text-fg-muted">{t("admin.ipfsReference.separate")}</p>
          {featureOn !== null && state === "ready" ? (
            <p className="mt-2 text-sm font-medium text-fg">
              {t(featureOn === "unknown" ? "admin.ipfsReference.featureUnknown" : featureOn ? "admin.ipfsReference.featureOn" : "admin.ipfsReference.featureOff")}
            </p>
          ) : null}
        </div>
        {state === "absent" ? <p className="text-sm text-fg-muted">{t("admin.ipfsReference.absent")}</p> : <>
          <fieldset disabled={busy} className="flex flex-col gap-4">
            <div className="grid gap-4 sm:grid-cols-3">
              {numeric.map(({ key, label, hint, unit, min, max, whole }) => (
                <Input key={key} label={t(label)} hint={`${t(hint)} ${defaultText(key, unit)}`.trim()} error={errors[key]} type="number" inputMode={whole ? "numeric" : "decimal"}
                  step={whole ? 1 : "any"} min={min / unit} max={max === Number.MAX_SAFE_INTEGER ? undefined : max / unit}
                  value={text[key] ?? ""} onChange={(event) => { edited(); setText({ ...text, [key]: event.target.value }); }} />
              ))}
            </div>
            <div className="flex flex-col gap-1">
              <Checkbox label={t("admin.ipfsReference.default.label")} aria-describedby={hintId} checked={isDefault}
                onChange={(event) => { edited(); setIsDefault(event.target.checked); }} />
              <p id={hintId} className="pl-6 text-xs text-fg-muted">{`${t("admin.ipfsReference.default.hint")} ${defaultText(DEFAULT_KEY, 1)}`.trim()}</p>
            </div>
          </fieldset>
          {alert ? <p role="alert" className="text-sm text-danger">{alert}</p> : null}
          <div><Button type="submit" disabled={busy}>{busy ? t("admin.ipfsReference.saving") : t("admin.ipfsReference.save")}</Button></div>
        </>}
        {/* Mounted from the first render so screen readers announce each change. */}
        <p role="status" className="min-h-5 text-sm text-fg-muted">{notice}</p>
      </form>
    </Card>
  );
}
