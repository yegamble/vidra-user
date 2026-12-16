import { api } from "@/lib/api";
import { captureE2EESession, onE2EESessionChange } from "./session";

interface Exchange {
  request(): Promise<string | undefined>;
  receive(source: string, request: string, ciphertext: string): Promise<void>;
  answer(target: string, request: string): Promise<string | undefined>;
}

// One requester per browser. Competing tabs would replace each other's public
// keys. Never hold the engine lock while waiting for a different device.
export function runSyncLoop(userId: string, id: string, create: (signal: AbortSignal) => Exchange) {
  const session = captureE2EESession();
  if (userId !== session.userId) throw new Error("Account changed");
  const controller = new AbortController();
  const { signal } = controller;
  const check = () => { signal.throwIfAborted(); session.assertCurrent(); };
  const unsubscribe = onE2EESessionChange(stop);
  function stop() {
    unsubscribe();
    controller.abort();
  }

  const run = async () => {
    const exchange = create(signal);
    const start = Date.now();
    while (!signal.aborted) {
      let delay = 30_000;
      try {
        check();
        const request = await exchange.request();
        check();
        const { pending, delivery } = await api.syncHistory({ device_id: id, request }, signal);
        check();
        if (delivery) await exchange.receive(delivery.device_id, delivery.request, delivery.ciphertext);
        for (const peer of pending) {
          check();
          try {
            const ciphertext = await exchange.answer(peer.device_id, peer.request);
            check();
            if (ciphertext) await api.syncHistory({
              device_id: id, target_device_id: peer.device_id, request: peer.request, ciphertext,
            }, signal);
          } catch { /* A stale or invalid peer must not starve other browsers. */ }
        }
        if (Date.now() - start < 120_000) delay = request ? 4_000 : 12_000;
      } catch { /* Retry after connectivity loss or an interrupted exchange. */ }
      if (signal.aborted) break;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(wake, delay);
        function wake() {
          clearTimeout(timer);
          signal.removeEventListener("abort", wake);
          window.removeEventListener("online", wake);
          resolve();
        }
        signal.addEventListener("abort", wake);
        window.addEventListener("online", wake);
      });
    }
  };
  const locks = navigator.locks;
  const task = locks ? locks.request(`vidra-history:${userId}:${id}`, { signal }, run) : run();
  void task.catch(stop);
  return stop;
}
