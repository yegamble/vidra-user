"use client";

import { useCallback, useEffect, useState } from "react";

import { useSession } from "@/components/auth/AuthProvider";
import { useT } from "@/components/I18nProvider";
import { LockIcon, SmartphoneIcon } from "@/components/icons";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorState } from "@/components/ui/ErrorState";
import { Spinner } from "@/components/ui/Spinner";
import { api, errorMessage } from "@/lib/api";
import type { E2EEDevice } from "@/lib/api";
import { HistoryRecovery } from "./HistoryRecovery";
import { HistoryTransfer } from "./HistoryTransfer";
import { createTransfer, importTransfer } from "@/lib/e2ee/transfer";
import { type DeviceFingerprint, getEngine } from "@/lib/e2ee/engine";
import { DeviceNumberText } from "./DeviceNumberText";
import { relativeTime } from "@/lib/format";
import { SignInGate } from "@/components/SignInGate";

type Status = "loading" | "error" | "ready";

// DevicesView lists the caller's registered E2EE devices and lets them remove
// one. The backend contract has no rename, so devices are list + delete only.
// Deleting a device cascades its stored envelopes (both directions) — honest
// copy makes clear that is irreversible and drops history that device held.
export function DevicesView() {
  const { status, user } = useSession();

  if (status === "anon" || !user) {
    return (
      <SignInGate
        title="Sign in to manage your devices"
        lead="Your session has ended."
        restoringLabel="Loading your account"
      >
        to manage the devices that can read your encrypted messages.
      </SignInGate>
    );
  }

  return <DeviceList key={user.id} />;
}

function DeviceList() {
  const [status, setStatus] = useState<Status>("loading");
  const [devices, setDevices] = useState<E2EEDevice[]>([]);
  // The device set up on THIS browser, with the keys the browser itself holds.
  const [own, setOwn] = useState<DeviceFingerprint | null>(null);
  const currentId = own?.device_id ?? null;
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    api
      .listMyE2EEDevices(controller.signal)
      .then(async (res) => {
        if (!active) return;
        setDevices(res.devices);
        // Best-effort: highlight the device set up on THIS browser. One call
        // gives both which row that is and the keys its number is shown from.
        try {
          const engine = await getEngine();
          const local = await engine.localFingerprint();
          if (active) setOwn(local);
        } catch {
          // Non-fatal — the list still renders without a "this device" badge.
        }
        if (active) setStatus("ready");
      })
      .catch(() => {
        if (controller.signal.aborted || !active) return;
        setStatus("error");
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [reloadKey]);

  const retry = useCallback(() => {
    setStatus("loading");
    setReloadKey((k) => k + 1);
  }, []);

  const onDeleted = useCallback(
    async (id: string) => {
      setDevices((prev) => prev.filter((d) => d.id !== id));
      if (id === currentId) {
        setOwn(null);
        try {
          const engine = await getEngine();
          await engine.forgetDevice();
        } catch {
          // Non-fatal — the backend row is already gone.
        }
      }
    },
    [currentId],
  );

  if (status === "loading") {
    return (
      <div className="flex justify-center py-16">
        <Spinner label="Loading your devices" />
      </div>
    );
  }
  if (status === "error") {
    return <ErrorState message="Could not load your devices." onRetry={retry} />;
  }
  const recovery = <div className="mb-4"><HistoryRecovery key={currentId} /></div>;
  if (devices.length === 0) {
    return (
      <>
      {recovery}
      <EmptyState
        icon={<SmartphoneIcon size={24} />}
        tint="teal"
        title="No encrypted-messaging devices"
        message="Devices appear here the first time you use encrypted messaging on a browser."
      />
      </>
    );
  }

  return (
    <>
    {recovery}
    <HistoryTransfer key={currentId} createTransfer={createTransfer} importTransfer={importTransfer} />
    <ul className="flex flex-col gap-2">
      {devices.map((device) => (
        <li key={device.id}>
          <DeviceRow
            device={device}
            own={device.id === currentId ? own : null}
            onDeleted={onDeleted}
          />
        </li>
      ))}
    </ul>
    </>
  );
}

function DeviceRow({
  device,
  own,
  onDeleted,
}: {
  device: E2EEDevice;
  /** Set on the row for this browser's own device, else null. */
  own: DeviceFingerprint | null;
  onDeleted: (id: string) => void | Promise<void>;
}) {
  const t = useT();
  const isCurrent = own !== null;
  // The browser's own row is shown from the keys the browser holds, as the
  // thread's encryption panel already does, so both places give one number
  // for it. Every other row, and this one if those keys are not to hand, is
  // shown from the keys the device list gives.
  const held = own?.identity_key && own.fingerprint ? own : null;
  const identityKey = held ? held.identity_key : device.identity_key;
  const signingKey = held ? held.fingerprint : device.signing_key;
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.deleteE2EEDevice(device.id);
      await onDeleted(device.id);
    } catch (err) {
      setError(errorMessage(err, "Could not remove this device."));
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2 rounded-2xl border border-border-subtle bg-surface p-4">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 truncate text-sm font-semibold text-fg">
            <span className="text-success">
              <LockIcon size={14} />
            </span>
            {device.device_name}
            {isCurrent ? (
              <span className="rounded-full bg-surface-muted px-2 py-0.5 text-[10px] font-semibold text-fg-muted">
                This device
              </span>
            ) : null}
          </p>
          <p className="text-xs text-fg-muted">
            Added {relativeTime(device.created_at)}
          </p>
        </div>
        {armed ? (
          <div className="flex shrink-0 gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void remove()}
              className="focus-ring rounded-full bg-danger-solid px-3.5 py-1.5 text-[13px] font-semibold text-danger-fg transition-colors hover:bg-danger-solid/90 disabled:opacity-60"
            >
              {busy ? "Removing…" : "Confirm remove"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setArmed(false)}
              className="focus-ring rounded-full border border-border bg-surface px-3.5 py-1.5 text-[13px] font-semibold text-fg transition-colors hover:bg-surface-muted disabled:opacity-60"
            >
              Cancel
            </button>
          </div>
        ) : (
          <button
            type="button"
            aria-label={`Remove device ${device.device_name}`}
            onClick={() => setArmed(true)}
            className="focus-ring shrink-0 rounded-full border border-danger-border px-3.5 py-1.5 text-[13px] font-semibold text-danger transition-colors hover:bg-danger/10"
          >
            Remove
          </button>
        )}
      </div>
      {armed ? (
        <p className="text-xs text-fg-muted">
          Transfer your history before removing this device. Removing it permanently deletes the
          encrypted messages stored for it on the server, and the messages it sent also disappear
          from the other person&rsquo;s conversation. Encrypted backups and copies on other devices may remain.
        </p>
      ) : null}
      <div className="flex flex-col gap-0.5">
        <span className="text-[11px] font-medium text-fg-muted">
          {t("settings.devices.number")}
        </span>
        <DeviceNumberText identityKey={identityKey} signingKey={signingKey} />
      </div>
      {error ? <p className="text-xs text-danger">{error}</p> : null}
    </div>
  );
}
