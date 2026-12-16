"use client";
import { useEffect } from "react";
import { useSession } from "./AuthProvider";
import { startHistorySync } from "@/lib/e2ee/auto-sync";
import { notifyHistoryImported } from "@/lib/e2ee/history-events";
import { prepareDevice } from "@/lib/e2ee/prepare";
import { useInstanceFeatures } from "@/lib/instance-features";

export function SecureMessagingBootstrap() {
  const { status, user } = useSession();
  const userId = user?.id;
  const features = useInstanceFeatures();
  // Older instances retain thread-level setup; only an explicit disclosure
  // enables background registration while browsing other parts of the app.
  const enabled = features?.messaging !== false && features?.messaging_e2ee === true;
  useEffect(() => {
    if (status !== "authed" || !userId || !enabled) return;
    let active = true;
    let sync: { id: string; stop: () => void } | undefined;
    let busy = false;
    let lastAttempt = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const prepare = async (force = false) => {
      if (!active || busy || document.visibilityState === "hidden") return;
      if (!force && Date.now() - lastAttempt < 30_000) return;
      clearTimeout(retry);
      busy = true;
      lastAttempt = Date.now();
      try {
        const device = await prepareDevice();
        if (!active || sync?.id === device.device_id) return;
        sync?.stop();
        sync = {
          id: device.device_id,
          stop: startHistorySync(userId, device, () => {
            if (active) notifyHistoryImported(userId);
          }),
        };
      } catch (error) {
        // Thread entry exposes recovery UI. A removed device must stop syncing.
        if (active && error instanceof Error && error.name === "DeviceRemovedError") {
          sync?.stop();
          sync = undefined;
        }
        // Setup can recover in the same tab without a focus or online event.
        if (active && !sync) retry = setTimeout(() => void prepare(true), 30_000);
      } finally {
        busy = false;
      }
    };
    const focus = () => { void prepare(); };
    const online = () => { void prepare(true); };
    void prepare();
    document.addEventListener("visibilitychange", focus);
    window.addEventListener("focus", focus);
    window.addEventListener("online", online);
    return () => {
      active = false;
      clearTimeout(retry);
      sync?.stop();
      document.removeEventListener("visibilitychange", focus);
      window.removeEventListener("focus", focus);
      window.removeEventListener("online", online);
    };
  }, [status, userId, enabled]);
  return null;
}
