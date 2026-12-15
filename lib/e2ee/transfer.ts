import { api, ApiError } from "@/lib/api";
import { collectHistory } from "./collect-history";
import { getEngine } from "./engine";
import { captureE2EESession } from "./session";
import { historyVerifier, openHistory, sealHistory } from "./transfer-crypto";

async function beginTransfer(signal: AbortSignal) {
  const { userId, assertCurrent } = captureE2EESession();
  const check = () => { signal.throwIfAborted(); assertCurrent(); };
  check();
  const engine = await getEngine();
  check();
  const device = await engine.ensureDevice().catch((error) => {
    if (error instanceof ApiError && error.status === 422) throw new Error("device-limit");
    throw error;
  });
  check();

  // A reset in another tab can replace this browser's device mid-transfer.
  async function verifyDevice() {
    check();
    const current = await engine.ensureDevice();
    check();
    if (current.device_id !== device.device_id || current.fingerprint !== device.fingerprint) {
      throw new Error("Encryption device changed");
    }
  }
  return { userId, engine, device, check, verifyDevice };
}

export async function createTransfer(signal: AbortSignal) {
  const { userId, engine, device, check, verifyDevice } = await beginTransfer(signal);
  check();
  const { rows, skipped } = await collectHistory(engine, device.device_id, signal, device.registeredAt);
  check();
  if (!rows.length) throw new Error("empty");
  const { code, verifier, ciphertext } = await sealHistory(rows, userId, device.device_id);
  await verifyDevice();
  check();
  // Only the verifier and encrypted payload leave the source browser.
  await api.createHistoryTransfer({ device_id: device.device_id, verifier, ciphertext }, signal);
  check();
  return { code, skipped, count: rows.length };
}

export async function importTransfer(code: string, signal: AbortSignal): Promise<number> {
  const { userId, engine, device, check, verifyDevice } = await beginTransfer(signal);
  const verifier = await historyVerifier(code);
  check();
  const { source_device_id, ciphertext } = await api.claimHistoryTransfer({ device_id: device.device_id, verifier }, signal);
  check();
  if (source_device_id === device.device_id) throw new Error("Use a different device");
  const rows = await openHistory(code, ciphertext, userId, source_device_id);
  await verifyDevice();
  check();
  const count = await engine.importHistory(device.device_id, rows);
  check();
  return count;
}
