import { api, type E2EEDevice } from "@/lib/api";
import { collectHistory } from "./collect-history";
import { getEngine, type LocalDevice } from "./engine";
import { captureE2EESession } from "./session";
import { createSyncRequest, openSync, sealSync, verifySyncRequest } from "./sync-crypto";

export function createHistoryExchange(
  userId: string, device: LocalDevice, signal: AbortSignal, onImported: () => void,
) {
  const session = captureE2EESession();
  const check = () => {
    signal.throwIfAborted();
    session.assertCurrent();
    if (session.userId !== userId) throw new Error("Account changed");
  };
  const attempted = new Map<string, { request: string; retryAt: number }>();
  let outstanding: Awaited<ReturnType<typeof createSyncRequest>> | undefined;
  let before: string;
  let caughtUp = false;

  async function directory() {
    check();
    const engine = await getEngine();
    check();
    const current = await engine.currentDevice();
    check();
    if (current?.device_id !== device.device_id || current.fingerprint !== device.fingerprint) {
      throw new Error("Local device changed");
    }
    const { devices } = await api.listMyE2EEDevices(signal);
    check();
    function find(id: string) {
      const row = devices.find(d => d.id === id && d.user_id === userId);
      if (!row) throw new Error("Device no longer available");
      return row;
    }
    const self = find(device.device_id);
    if (self.signing_key !== device.fingerprint) throw new Error("Device identity changed");
    return { engine, current, self, devices, find };
  }

  async function recheck(peer: E2EEDevice) {
    const { find } = await directory();
    const current = find(peer.id);
    if (current.signing_key !== peer.signing_key || current.identity_key !== peer.identity_key) {
      throw new Error("Peer identity changed");
    }
  }

  return {
    async request() {
      check();
      if (caughtUp) return;
      if (outstanding && outstanding.expiresAt > Date.now()) return outstanding.request;
      outstanding = undefined;
      const { engine, current, self, devices } = await directory();
      before = (await engine.historyBefore()) ?? self.created_at;
      check();
      // A device cannot receive fan-out until its first prekeys are published.
      // Include that gap and a small overlap for sends already in flight.
      if (!devices.some(d => d.user_id === userId && Date.parse(d.created_at) < Date.parse(before))) {
        caughtUp = true;
        return;
      }
      const activation = Math.min(Date.now(), current.activatedAt ?? Date.parse(self.created_at));
      const cutoff = before === self.created_at
        ? new Date(Math.max(Date.parse(before), activation + 30_000)).toISOString() : before;
      outstanding = await createSyncRequest(engine, userId, self, cutoff);
      check();
      return outstanding.request;
    },

    async receive(sourceId: string, request: string, ciphertext: string) {
      if (!outstanding || outstanding.request !== request) return;
      const { privateKey } = outstanding;
      outstanding = undefined;
      const { engine, self, find } = await directory();
      const source = find(sourceId);
      if (source.id === self.id || !(Date.parse(source.created_at) < Date.parse(before))) return;
      const rows = await openSync(userId, source, self, request, privateKey, ciphertext);
      await recheck(source);
      check();
      await engine.importHistory(self.id, rows, source.created_at);
      check();
      onImported();
    },

    async answer(targetId: string, request: string) {
      check();
      const prior = attempted.get(targetId);
      if (prior?.request === request && prior.retryAt > Date.now()) return;
      const { engine, self, find } = await directory();
      const target = find(targetId);
      if (attempted.size >= 20) attempted.clear();
      attempted.set(targetId, { request, retryAt: Date.now() + 60_000 });
      if (!(Date.parse(self.created_at) < Date.parse(target.created_at))) return;
      const { key, before: cutoff } = await verifySyncRequest(userId, target, request);
      check();
      if (!(Date.parse(self.created_at) < Date.parse(cutoff))) return;
      const { rows } = await collectHistory(engine, self.id, signal, self.created_at, cutoff);
      check();
      if (!rows.length) {
        attempted.set(targetId, { request, retryAt: Date.now() + 600_000 });
        return; // Let other sources answer. Avoid rescanning for the same request.
      }
      const ciphertext = await sealSync(engine, userId, self, target, request, key, rows);
      await recheck(target);
      check();
      return ciphertext;
    },
  };
}
