import type { LocalDevice } from "./engine";
import { createHistoryExchange } from "./history-exchange";
import { runSyncLoop } from "./sync-loop";

export function startHistorySync(userId: string, device: LocalDevice, onImported: () => void) {
  return runSyncLoop(userId, device.device_id, signal =>
    createHistoryExchange(userId, device, signal, onImported),
  );
}
