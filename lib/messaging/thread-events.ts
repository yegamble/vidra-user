// In-tab signals between the notification surfaces and an open thread. Neither
// side can see the other: the bell lives in the header, the thread in the page.
//
//  - revisited: a notification for a conversation was followed. When that
//    thread is already on screen the route does not change, so nothing would
//    otherwise tell it to fetch.
//  - read: a thread was marked read on the server, which also reads its message
//    notifications there. The unread badges refetch on this instead of waiting
//    for the next navigation.

type Listener = () => void;
const revisited = new Map<string, Set<Listener>>();
const read = new Set<Listener>();

export function onConversationRevisited(conversationId: string, listener: Listener) {
  const listeners = revisited.get(conversationId) ?? new Set<Listener>();
  revisited.set(conversationId, listeners);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) revisited.delete(conversationId);
  };
}

export function notifyConversationRevisited(conversationId: string) {
  for (const listener of [...(revisited.get(conversationId) ?? [])]) listener();
}

export function onConversationRead(listener: Listener) {
  read.add(listener);
  return () => {
    read.delete(listener);
  };
}

export function notifyConversationRead() {
  for (const listener of [...read]) listener();
}
