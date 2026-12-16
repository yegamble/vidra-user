type Listener = () => void;
const subscriptions = new Map<string, { channel: BroadcastChannel | null; listeners: Set<Listener> }>();

function openChannel(userId: string) {
  try {
    return new BroadcastChannel(`vidra-e2ee-history:${userId}`);
  } catch {
    return null; // Same-tab refresh still works when storage access is restricted.
  }
}

export function onHistoryImported(userId: string, listener: Listener) {
  let entry = subscriptions.get(userId);
  if (!entry) {
    const listeners = new Set<Listener>();
    const channel = openChannel(userId);
    if (channel) channel.onmessage = () => listeners.forEach(fn => fn());
    entry = { channel, listeners };
    subscriptions.set(userId, entry);
  }
  const { listeners, channel } = entry;
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    channel?.close();
    subscriptions.delete(userId);
  };
}

export function notifyHistoryImported(userId: string) {
  // Reuse the receiving channel to avoid a second notification in this tab.
  // Tabs importing on a different route still need to wake open conversations.
  const entry = subscriptions.get(userId);
  const channel = entry ? entry.channel : openChannel(userId);
  channel?.postMessage(null);
  if (!entry) channel?.close();
  entry?.listeners.forEach(fn => fn());
}
