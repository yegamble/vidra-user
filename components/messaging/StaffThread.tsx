"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

import { useFormat, useT } from "@/components/I18nProvider";
import { SignInGate } from "@/components/SignInGate";
import { ChevronLeftIcon, ShieldIcon } from "@/components/icons";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorState } from "@/components/ui/ErrorState";
import { Spinner } from "@/components/ui/Spinner";
import { api } from "@/lib/api";
import type { StaffMessage } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { useMessagingAvailable } from "@/lib/messaging/availability";
import { notifyConversationRead, onConversationRead, onConversationRevisited, STAFF_THREAD } from "@/lib/messaging/thread-events";
import { useSettledSession } from "@/lib/use-settled-session";

export const STAFF_THREAD_PATH = "/messages/moderators";
const POLL_MS = 30_000;

/**
 * useStaffMessages — what the moderators sent this person, newest first; null
 * until known. It refetches every 30s while visible, on focus, when a thread is
 * marked read and when its notification is followed, so the inbox row and the
 * open thread agree.
 */
export function useStaffMessages() {
  const [messages, setMessages] = useState<StaffMessage[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    api
      .listMyStaffMessages(controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setMessages(res.messages);
        setFailed(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [version]);

  useEffect(() => {
    const interval = setInterval(() => {
      if (document.visibilityState === "visible") reload();
    }, POLL_MS);
    window.addEventListener("focus", reload);
    const offRead = onConversationRead(reload);
    const offRevisited = onConversationRevisited(STAFF_THREAD, reload);
    return () => {
      clearInterval(interval);
      window.removeEventListener("focus", reload);
      offRead();
      offRevisited();
    };
  }, [reload]);

  return { messages, failed, reload };
}

function StaffAvatar({ className }: { className: string }) {
  return (
    <span aria-hidden className={`inline-flex shrink-0 items-center justify-center rounded-full bg-accent/12 text-accent-text ${className}`}>
      <ShieldIcon size={20} />
    </span>
  );
}

/** The inbox row, pinned above the conversations while there is anything in it. */
export function StaffRow({ messages, active }: { messages: StaffMessage[]; active: boolean }) {
  const t = useT();
  const unread = messages.some((m) => !m.read_at);
  return (
    <Link
      href={STAFF_THREAD_PATH}
      aria-current={active ? "page" : undefined}
      className={
        "focus-ring flex items-center gap-3 rounded-xl px-2 py-3 transition-colors " +
        (active ? "bg-accent/12" : "hover:bg-surface-muted")
      }
    >
      <StaffAvatar className="h-11 w-11" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex items-center gap-1.5">
          <span className={`truncate text-subhead ${unread || active ? "font-semibold" : "font-medium"} ${active ? "text-accent-text" : "text-fg"}`}>
            {t("messaging.staff.name")}
          </span>
          <span className="ml-auto shrink-0 text-caption tabular-nums text-fg-muted">{relativeTime(messages[0].sent_at)}</span>
        </span>
        <span className={`mt-0.5 truncate text-footnote ${unread ? "font-semibold text-fg" : "text-fg-muted"}`}>{messages[0].body}</span>
      </span>
      {unread ? <Badge variant="strong">{t("messaging.staff.unread")}</Badge> : null}
    </Link>
  );
}

/** Everything the moderators sent this person, oldest first. Read-only. */
export function StaffThread() {
  const t = useT();
  const { settled, authed, viewerKey } = useSettledSession();
  if (!settled) return <Spinner />;
  if (!authed) {
    return (
      <div className="px-4 py-6">
        <SignInGate title={t("messaging.staff.signIn")}>{t("messaging.staff.signInBody")}</SignInGate>
      </div>
    );
  }
  return <Thread key={viewerKey} />;
}

function Thread() {
  const t = useT();
  const { formatDateTime } = useFormat();
  const messagingAvailable = useMessagingAvailable();
  const { messages, failed, reload } = useStaffMessages();
  const endRef = useRef<HTMLLIElement>(null);
  const newest = messages?.[0];

  // Reading is what opening the thread means. Only up to the newest one shown:
  // a message that arrives meanwhile stays unread. Keyed on the fetched list, so
  // a mark that failed is tried again after the next refetch.
  useEffect(() => {
    const latest = messages?.[0];
    if (!latest || latest.read_at) return;
    api.readMyStaffMessages(latest.id).then(notifyConversationRead, () => {});
  }, [messages]);

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [newest?.id]);

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col">
      <header className="sticky top-0 z-10 flex shrink-0 items-center gap-2.5 border-b border-border-subtle bg-surface/90 px-4 py-2.5 backdrop-blur">
        {messagingAvailable ? (
          <Link
            href="/messages"
            aria-label={t("messaging.staff.back")}
            className="focus-ring -ml-1.5 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg"
          >
            <ChevronLeftIcon size={20} strokeWidth={2.2} />
          </Link>
        ) : null}
        <StaffAvatar className="h-10 w-10" />
        <h1 className="truncate text-headline text-fg">{t("messaging.staff.name")}</h1>
      </header>
      <div role="region" aria-label={t("messaging.staff.name")} tabIndex={0} className="focus-ring min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {messages === null ? (
          failed ? (
            <ErrorState message={t("messaging.staff.loadError")} onRetry={reload} />
          ) : (
            <Spinner />
          )
        ) : messages.length === 0 ? (
          <EmptyState icon={<ShieldIcon size={24} />} title={t("messaging.staff.empty")} />
        ) : (
          <ul className="flex flex-col gap-4">
            {[...messages].reverse().map((m) => (
              <li key={m.id} ref={m.id === newest?.id ? endRef : undefined} className="max-w-[min(36rem,85%)]">
                <p className="whitespace-pre-wrap break-words rounded-2xl bg-surface-muted px-4 py-2.5 text-body text-fg">{m.body}</p>
                <p className="mt-1 px-1 text-caption text-fg-muted">{formatDateTime(m.sent_at)}</p>
              </li>
            ))}
          </ul>
        )}
      </div>
      <p className="shrink-0 border-t border-border-subtle px-4 py-3 text-center text-footnote text-fg-muted">{t("messaging.staff.noReply")}</p>
    </div>
  );
}
