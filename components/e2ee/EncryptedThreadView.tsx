"use client";

import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { HistoryRecovery } from "@/components/e2ee/HistoryRecovery";
import { DeviceSetup } from "@/components/e2ee/DeviceSetup";
import { useT } from "@/components/I18nProvider";
import { useFinePointer } from "@/components/messaging/Composer";
import { LockIcon } from "@/components/icons";
import { EmptyState } from "@/components/ui/EmptyState";
import { ApiError, errorMessage } from "@/lib/api";
import type { EncryptedMessage } from "@/lib/api";
import {
  type DeviceFingerprint,
  type LocalDevice,
  getEngine,
} from "@/lib/e2ee/engine";
import {
  type DisappearingOption,
  DISAPPEARING_OPTIONS,
  expiresInSeconds,
  formatSafetyNumber,
} from "@/lib/e2ee/envelope";
import { discardEncryptedDraft, draftSnapshot, prepareEncryptedDraft, stashEncryptedDraft, subscribeDrafts } from "@/lib/e2ee/drafts";
import { onHistoryImported } from "@/lib/e2ee/history-events";
import { onEncryptedSend, sendEncrypted } from "@/lib/e2ee/send";
import { relativeTime } from "@/lib/format";
import { logger } from "@/lib/logger";
import { shouldSendOnEnter } from "@/lib/messaging/composer-keys";

const MAX_MESSAGE_LEN = 5000;

// A message as shown in the thread. `text` is null when this device could not
// decrypt the envelope (a graceful per-message undecryptable state, never a crash).
interface ShownMessage {
  key: string;
  mine: boolean;
  text: string | null;
  historyNotice?: boolean;
  transferred?: boolean;
  overlap?: boolean;
  localSend?: boolean;
  created_at: string;
  expires_at?: string;
}

type DeviceState = "needs-setup" | LocalDevice;

// EncryptedThreadView renders an end-to-end-encrypted 1:1 thread: a lock header
// with honest §1 limitation copy, the decrypted messages (undecryptable ones
// flagged, not hidden), a composer that fans out per recipient device with a
// disappearing-message timer, and a safety-number panel for out-of-band
// verification. It requires a device set up on THIS browser first.
//
// The live list combines two sources, because the wire only carries
// half of it: envelopes addressed to this device (inbound, plus anything our
// other devices sent us) and this device's own outbox. The fan-out never
// addresses an envelope to the sending device and the backend returns only
// self-addressed envelopes. The outbox keeps sent messages available locally
// even when an account has no encrypted backup.
export function EncryptedThreadView({
  conversationId,
  envelopes,
  recipientId,
  myUserId,
  onAtBottomChange,
  hasEarlier = false,
  loadingEarlier = false,
  earlierError = null,
  onLoadEarlier,
}: {
  conversationId: string;
  envelopes: EncryptedMessage[];
  recipientId?: string;
  myUserId: string;
  /** Reports whether the reader is at the newest message (read-watermark gate). */
  onAtBottomChange?: (atBottom: boolean) => void;
  /** Older history exists beyond the loaded window (the parent owns the cursor). */
  hasEarlier?: boolean;
  loadingEarlier?: boolean;
  earlierError?: string | null;
  onLoadEarlier?: () => void;
}) {
  const t = useT();
  const [device, setDevice] = useState<DeviceState>("needs-setup");
  const [messages, setMessages] = useState<ShownMessage[]>([]);
  const [history, setHistory] = useState<"loading" | "ready" | "outbox-error" | "error">("loading");
  useEffect(() => {
    const nextExpiry = Math.min(...messages.flatMap((message) => message.expires_at ? [new Date(message.expires_at).getTime()] : []).filter(Number.isFinite));
    if (!Number.isFinite(nextExpiry)) return;
    const timer = setTimeout(() => {
      setMessages(previous => previous.filter(message => !message.expires_at || new Date(message.expires_at).getTime() > Date.now()));
    }, Math.min(2_147_483_647, Math.max(0, nextExpiry - Date.now()) + 1));
    return () => clearTimeout(timer);
  }, [messages]);
  // Recovered from the outbox: who we last sent to in this thread.
  const [lastSentRecipientId, setLastSentRecipientId] = useState<string | undefined>(undefined);

  // The peer to fan out to: the ?to hint, else inferred from an inbound envelope,
  // else whoever we last sent to here — a sender who has only ever SENT has no
  // inbound envelope to infer from, and must not be left with a dead composer.
  const effectiveRecipientId =
    recipientId ??
    envelopes.find((e) => e.sender_user_id !== myUserId)?.sender_user_id ??
    lastSentRecipientId;

  // The id of the device set up on THIS browser, once it is known.
  const localDeviceId = typeof device === "object" ? device.device_id : null;
  const registeredAt = typeof device === "object" ? device.registeredAt : undefined;

  const decryptAll = useCallback(
    async (list: EncryptedMessage[], signal: AbortSignal) => {
      const engine = await getEngine();
      const now = Date.now();
      // API returns newest-first; render oldest→newest.
      const ordered = [...list].reverse();
      const shown: ShownMessage[] = [];
      const otherDevices: EncryptedMessage[] = [];
      for (const env of ordered) {
        if (signal.aborted) return;
        if (env.expires_at !== undefined && new Date(env.expires_at).getTime() <= now) continue;
        // The list endpoint answers for the ACCOUNT, not for this browser: it
        // returns every envelope addressed to ANY of the caller's devices (core
        // joins the recipient device on user_id and takes no device parameter).
        // A send fans out one envelope per device, so on a two-device account
        // every message arrives here twice — once encrypted for this device and
        // once for the other one, which this device can never open. Rendering
        // the second copy as "can't be decrypted" would duplicate every message
        // in the thread AND drown the one case that placeholder exists for: an
        // envelope addressed HERE that will not open. Keep only what was
        // addressed to this device. A missing id means an older core that does
        // not report addressing — keep the envelope rather than hide a message.
        if (
          localDeviceId !== null &&
          env.recipient_device_id !== undefined &&
          env.recipient_device_id !== "" &&
          env.recipient_device_id !== localDeviceId
        ) {
          if (env.sender_user_id !== myUserId) otherDevices.push(env);
          continue;
        }
        let text: string | null;
        try {
          text = await engine.decryptEnvelope(env);
        } catch (err) {
          // Expected for history this device joined too late to read — but it is
          // also the ONLY trace a real ratchet fault leaves, so name the envelope
          // instead of swallowing it silently. Debug level: the benign case is
          // routine. The UI still renders the undecryptable placeholder.
          logger.debug("e2ee: envelope did not decrypt on this device", {
            envelope_id: env.id,
            sender_device_id: env.sender_device_id,
            error: errorMessage(err, "decrypt failed"),
          });
          text = null;
        }
        shown.push({
          key: env.id,
          mine: env.sender_user_id === myUserId,
          text,
          created_at: env.created_at,
          expires_at: env.expires_at,
        });
      }
      // One notice for the whole gap. The wire has no shared message id across
      // devices. When we also have a local copy, only history predating this
      // registration is known to be missing. Never count fan-out as messages.
      const hasInbound = shown.some((message) => !message.mine);
      const transferred = await engine.transferredMessages(conversationId).catch(() => []);
      const importedIds = new Set(transferred.map((row) => row.id));
      // Sibling devices have different ids for the same send. Once this
      // thread has been synced, keep the hint only for uncovered history.
      const before = transferred.some(row => !row.mine)
        ? await engine.historyBefore().catch(() => null) : null;
      const missing = otherDevices.filter((env) => {
        if (importedIds.has(env.id)) return false;
        const time = Date.parse(env.created_at);
        if (before && registeredAt && !env.expires_at &&
            time >= Date.parse(before) && time < Date.parse(registeredAt)) return false;
        return (!hasInbound && !hasEarlier) || (registeredAt && time < Date.parse(registeredAt));
      });
      if (missing.length) {
        const lastExpiry = Math.max(...missing.map((env) =>
          env.expires_at ? Date.parse(env.expires_at) : Infinity,
        ));
        shown.push({
          key: "other-devices",
          historyNotice: true,
          mine: false,
          text: null,
          created_at: missing[0].created_at,
          expires_at: Number.isFinite(lastExpiry) ? new Date(lastExpiry).toISOString() : undefined,
        });
      }
      // Our own sends, which the envelope list cannot return (see the header). This
      // cannot double-render: this device gets no self-addressed envelope, and
      // our OTHER devices — which do receive a real envelope for it — have an
      // empty outbox for anything sent from here.
      //
      // The outbox holds the WHOLE conversation, but only a window of envelopes
      // is loaded. Bound it to the window, or a message we sent long ago would
      // float at the top of the thread, detached, above history that has not
      // been paged in yet. With all history loaded there is no boundary to
      // respect, so everything belongs.
      const oldestLoaded = list.length > 0 ? list[list.length - 1].created_at : undefined;
      const windowStart =
        hasEarlier && oldestLoaded !== undefined ? new Date(oldestLoaded).getTime() : null;
      // A local storage error must not hide a successfully decrypted inbox.
      const outbox = await engine.ownMessages(conversationId).catch(() => null);
      const own = (outbox ?? []).filter(
        (rec) => windowStart === null || new Date(rec.created_at).getTime() >= windowStart,
      );
      for (const rec of own) {
        shown.push({
          key: rec.id,
          mine: true,
          localSend: true,
          text: rec.text,
          created_at: rec.created_at,
          expires_at: rec.expires_at,
        });
      }
      // Each device gets a distinct envelope id for the same send. History
      // before registration cannot be duplicated by a native delivery. Keep
      // overlapping copies accessible without mixing them into the live list.
      const local = new Set(shown.filter((row) => row.text !== null).map((row) => row.mine));
      const visible = new Map(shown.map(message => [message.key, message]));
      for (const row of transferred) {
        const native = visible.get(row.id);
        if (native) {
          // Keep readable local copies and replace a failed decryption in its original position.
          if (native.text === null && !native.historyNotice && !native.expires_at && native.mine === row.mine) {
            native.text = row.text;
            native.transferred = true;
          }
          continue;
        }
        const time = Date.parse(row.created_at);
        if (windowStart !== null && time < windowStart) continue;
        const predates = registeredAt && time < Date.parse(registeredAt);
        shown.push({
          ...row, key: "transfer-" + row.id, transferred: true,
          overlap: !predates && (hasEarlier || local.has(row.mine)),
        });
      }
      return { shown, outboxLoaded: outbox !== null, lastPeer: own.at(-1)?.recipient_user_id };
    },
    [conversationId, myUserId, hasEarlier, localDeviceId, registeredAt],
  );

  // A background import changes IndexedDB without changing the server's envelopes.
  const [historyVersion, setHistoryVersion] = useState(0);
  useEffect(() => onHistoryImported(myUserId, () => setHistoryVersion(v => v + 1)), [myUserId]);

  // Decrypt once the device is ready, and again whenever the parent's poll brings
  // a DIFFERENT set of envelopes. Keyed on the ids rather than the array identity
  // (which churns every poll); re-decrypting a seen envelope is a cache read.
  const envelopeIds = envelopes.map((e) => e.id).join(",");
  useEffect(() => {
    if (device === "needs-setup") return;
    const controller = new AbortController();
    void decryptAll(envelopes, controller.signal).then((result) => {
      // An older empty snapshot must not erase a poll's first incoming bubble.
      if (controller.signal.aborted || !result) return;
      // An unreadable outbox is not evidence that earlier sends disappeared.
      // Only keep local rows. Other devices' copies are already in the poll.
      const now = Date.now();
      setMessages((previous) => {
        const retained = result.outboxLoaded ? [] : previous.filter((row) =>
          row.localSend && (!row.expires_at || Date.parse(row.expires_at) > now),
        );
        return [...result.shown, ...retained].sort((a, b) => {
          const t = Date.parse(a.created_at) - Date.parse(b.created_at);
          if (t !== 0) return t;
          return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
        });
      });
      setHistory(result.outboxLoaded ? "ready" : "outbox-error");
      if (result.lastPeer !== undefined) setLastSentRecipientId(result.lastPeer);
    }).catch(() => {
      if (!controller.signal.aborted) setHistory("error");
    });
    return () => controller.abort();
    // `envelopes` is tracked by envelopeIds — see above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [device, envelopeIds, decryptAll, historyVersion]);

  const onSetupReady = useCallback((d: LocalDevice) => {
    // Setting the device re-runs the decrypt effect above.
    setDevice(d);
  }, []);

  const onSent = useCallback((id: string, text: string, expiresAt?: string) => {
    setMessages((prev) =>
      // The composer persists the message BEFORE it renders it, so a decryptAll
      // racing the send (a poll landing in that window) can already have picked it
      // up from the outbox. Appending unconditionally would duplicate the React
      // key until the next decrypt — upsert instead.
      prev.some((m) => m.key === id)
        ? prev
        : [
            ...prev,
            {
              key: id,
              mine: true,
              localSend: true,
              text,
              created_at: new Date().toISOString(),
              expires_at: expiresAt,
            },
          ],
    );
  }, []);

  // A dialog send can target the thread already on screen. No new envelope
  // comes back to the sending device and same-route navigation needn't remount.
  useEffect(() => onEncryptedSend(myUserId, conversationId, onSent), [myUserId, conversationId, onSent]);

  // Wait for local decryption. An empty new chat is eligible, but an expired
  // page or an unreadable gap must never be mistaken for a clean start.
  const offerBackup = !!myUserId && history === "ready" && (
    messages.length === 0 ? !hasEarlier && envelopes.length === 0
      : messages.some(row => !row.expires_at) && !messages.some(row => row.text === null && !row.expires_at)
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
      <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col justify-end gap-4">
      <LockHeader recipientId={effectiveRecipientId} />

      {device === "needs-setup" ? (
        <DeviceSetup onReady={onSetupReady} />
      ) : (
        <>
          {history === "loading" && !messages.length ? (
            <p role="status" className="py-8 text-center text-sm text-fg-muted">{t("settings.secure.loadingHistory")}</p>
          ) : null}
          {history === "outbox-error" || history === "error" ? (
            <p role="alert" className="text-center text-sm text-danger">
              {t(history === "outbox-error" ? "settings.secure.sentHistoryError" : "settings.secure.historyError")}
            </p>
          ) : null}
          {history === "ready" || messages.length > 0 || (history !== "loading" && hasEarlier) ? (
            <MessageList
              recoveryKey={myUserId + ":" + conversationId}
              messages={messages}
              onAtBottomChange={onAtBottomChange}
              hasEarlier={hasEarlier}
              loadingEarlier={loadingEarlier}
              earlierError={earlierError}
              onLoadEarlier={onLoadEarlier}
            />
          ) : null}
        </>
      )}
      </div>
      </div>
      {device !== "needs-setup" ? (
        <div className="shrink-0 border-t border-border-subtle bg-surface p-4">
          <div className="mx-auto w-full max-w-3xl">
            {offerBackup && <HistoryRecovery key={myUserId + ":" + conversationId} offerFor={myUserId} />}
            <Composer
              key={"composer:" + myUserId + ":" + conversationId}
              conversationId={conversationId}
              recipientId={effectiveRecipientId}
              myUserId={myUserId}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}

function LockHeader({ recipientId }: { recipientId?: string }) {
  const t = useT();
  const [showSafety, setShowSafety] = useState(false);
  // The sticky ThreadHeader now carries the "End-to-end encrypted" status line
  // (design §3.7), so this in-body card leads with a plain-language restatement
  // instead of repeating that exact label — it stays the detailed trust explainer
  // (what E2EE does and doesn't protect) plus the safety-numbers affordance.
  return (
    <div className="flex flex-col gap-2 rounded-2xl border border-border-subtle bg-surface-muted/50 p-4">
      <div className="flex items-center gap-2 text-fg">
        <LockIcon size={16} />
        <span className="text-sm font-semibold">Only you two can read this</span>
      </div>
      <p className="text-xs text-fg-muted">
        Only you and the people in this conversation can read these messages. The server still sees
        who you talk to and when.
      </p>
      <div className="flex flex-wrap gap-x-2">
        <Link href="/settings/devices" className="focus-ring inline-flex min-h-11 items-center px-2 text-sm font-semibold text-accent hover:underline">
          {t("settings.backup.manage")}
        </Link>
        <button
          type="button"
          onClick={() => setShowSafety((v) => !v)}
          aria-expanded={showSafety}
          className="focus-ring min-h-11 rounded-xl px-2 text-sm font-semibold text-accent transition-opacity hover:opacity-80"
        >
          {showSafety ? "Hide safety numbers" : "View safety numbers"}
        </button>
      </div>
      {showSafety ? <SafetyNumbers recipientId={recipientId} /> : null}
    </div>
  );
}

function SafetyNumbers({ recipientId }: { recipientId?: string }) {
  const [mine, setMine] = useState<DeviceFingerprint | null>(null);
  const [peers, setPeers] = useState<DeviceFingerprint[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const engine = await getEngine();
        const local = await engine.localFingerprint();
        const remote = recipientId ? await engine.peerFingerprints(recipientId) : [];
        if (!active) return;
        setMine(local);
        setPeers(remote);
        setStatus("ready");
      } catch {
        if (active) setStatus("error");
      }
    })();
    return () => {
      active = false;
    };
  }, [recipientId]);

  if (status === "loading") {
    return <p className="text-xs text-fg-muted">Loading safety numbers…</p>;
  }
  if (status === "error") {
    return <p className="text-xs text-danger">Could not load safety numbers.</p>;
  }

  return (
    <div className="flex flex-col gap-3 text-xs">
      <p className="text-fg-muted">
        Compare these numbers with the other person over a channel you trust (in person, a call). If
        they match, no one is intercepting. The server could substitute keys for anyone you never
        verify.
      </p>
      {mine ? <FingerprintRow label={`This device (${mine.device_name})`} fp={mine} /> : null}
      {peers.length === 0 ? (
        <p className="text-fg-muted">The other person has no devices yet.</p>
      ) : (
        peers.map((p) => <FingerprintRow key={p.device_id} label={p.device_name} fp={p} />)
      )}
    </div>
  );
}

function FingerprintRow({ label, fp }: { label: string; fp: DeviceFingerprint }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="font-medium text-fg">{label}</span>
      <code className="break-all font-mono text-[11px] text-fg-muted">
        {formatSafetyNumber(fp.fingerprint)}
      </code>
    </div>
  );
}

// Within this many px of the bottom → keep sticking to it (matches the plaintext
// timeline's STICK_THRESHOLD).
const STICK_THRESHOLD = 120;

// The lock header and messages share a scroller above the composer. Adjust
// that pane independently of the surrounding page and its banners.
function scrollParentOf(el: HTMLElement | null): HTMLElement | null {
  for (let node = el?.parentElement ?? null; node; node = node.parentElement) {
    const overflowY = getComputedStyle(node).overflowY;
    if (overflowY === "auto" || overflowY === "scroll") return node;
  }
  return null;
}

function MessageList({
  recoveryKey,
  messages,
  onAtBottomChange,
  hasEarlier = false,
  loadingEarlier = false,
  earlierError = null,
  onLoadEarlier,
}: {
  recoveryKey: string;
  messages: ShownMessage[];
  onAtBottomChange?: (atBottom: boolean) => void;
  hasEarlier?: boolean;
  loadingEarlier?: boolean;
  earlierError?: string | null;
  onLoadEarlier?: () => void;
}) {
  const t = useT();
  const bottomRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLElement | null>(null);
  const stickRef = useRef(true);
  const initializedRef = useRef(false);
  const prevLenRef = useRef(0);
  const prevFirstKeyRef = useRef("");
  const prevLastKeyRef = useRef("");
  // Distance from the bottom captured when the reader asks for older history, so
  // the prepended page can be anchored to where they were.
  const anchorRef = useRef<number | null>(null);
  const hasMessages = messages.length > 0;
  const overlap = messages.filter((message) => message.overlap);

  // Track whether the reader is near the bottom. Inbound messages arrive on a 10s
  // poll, so auto-scrolling unconditionally would yank anyone who has scrolled up
  // to read history — the same rule MessageTimeline applies to plaintext. Re-runs
  // when the list stops being empty, which is when the sentinel (and so the
  // scroll container) first exists.
  useEffect(() => {
    if (!hasMessages) return;
    const el = scrollParentOf(bottomRef.current);
    scrollerRef.current = el;
    if (!el) return;
    const onScroll = () => {
      const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_THRESHOLD;
      stickRef.current = atBottom;
      onAtBottomChange?.(atBottom);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    // A late banner can shrink the pane without changing the message list.
    // Follow the newest row only while the reader is still at the bottom.
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
      if (stickRef.current && anchorRef.current === null) el.scrollTop = el.scrollHeight;
    });
    observer?.observe(el);
    return () => {
      observer?.disconnect();
      el.removeEventListener("scroll", onScroll);
    };
  }, [hasMessages, onAtBottomChange]);

  function requestEarlier() {
    const el = scrollerRef.current;
    anchorRef.current = el ? el.scrollHeight - el.scrollTop : null;
    onLoadEarlier?.();
  }

  useLayoutEffect(() => {
    const len = messages.length;
    const grew = len > prevLenRef.current;
    const firstKey = len > 0 ? messages[0].key : "";
    const lastKey = len > 0 ? messages[len - 1].key : "";
    const prevFirst = prevFirstKeyRef.current;
    const prevLast = prevLastKeyRef.current;
    prevLenRef.current = len;
    prevFirstKeyRef.current = firstKey;
    prevLastKeyRef.current = lastKey;

    if (!initializedRef.current) {
      // Open pinned to the newest message.
      if (len === 0) return;
      initializedRef.current = true;
      anchorRef.current = null;
      onAtBottomChange?.(true);
      bottomRef.current?.scrollIntoView({ block: "end" });
      return;
    }

    // A message the reader just SENT brings them back to the bottom; anything
    // else only does so while they are already near it. It must have GROWN: a
    // list that merely shrank — the newest message disappearing on its timer —
    // can leave one of ours last without anything having been sent.
    const sentByReader = grew && lastKey !== prevLast && messages[len - 1].mine;
    const anchor = anchorRef.current;

    if (grew && firstKey !== prevFirst && anchor !== null) {
      // A page of older history landed ABOVE the reader. Hold their place:
      // without this the viewport keeps its scrollTop and the content they were
      // reading jumps away.
      anchorRef.current = null;
      const el = scrollerRef.current;
      if (el) el.scrollTop = el.scrollHeight - anchor;
      // A poll (or a send) can land in the SAME React batch as that page.
      // Staying put is right for everything except the reader's own message.
      if (!sentByReader) return;
    } else if (anchor !== null && !loadingEarlier) {
      // The request it was captured for has settled without prepending anything
      // (an empty page, or a failure). Drop it so a stale measurement can never
      // shift some later, unrelated update.
      anchorRef.current = null;
    }

    if (!stickRef.current && !sentByReader) return;
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [messages, onAtBottomChange, loadingEarlier]);

  const earlierControl = hasEarlier ? (
    <div className="flex flex-col items-center gap-1.5">
      {earlierError ? (
        <p role="alert" className="text-xs text-danger">
          {earlierError}
        </p>
      ) : null}
      <button
        type="button"
        disabled={loadingEarlier}
        onClick={requestEarlier}
        className="focus-ring min-h-11 rounded-full border border-border px-4 py-1.5 text-xs font-semibold text-fg transition-colors hover:bg-surface-muted disabled:opacity-60"
      >
        {loadingEarlier ? "Loading earlier messages…" : "Show earlier messages"}
      </button>
    </div>
  ) : null;

  if (messages.length === 0) {
    // The loaded window can be empty while history still exists behind it — a
    // disappearing-message thread whose whole recent page has expired. The pager
    // has to render here too, or that history is unreachable precisely where it
    // is most likely to be wanted.
    return (
      <>
        {earlierControl}
        <p className="py-8 text-center text-sm text-fg-muted">
          {hasEarlier
            ? "Nothing in this part of the conversation is still available."
            : "No messages yet. Encrypted messages you send will appear here."}
        </p>
      </>
    );
  }

  return (
    <>
      {earlierControl}
      {overlap.length ? (
        <details className="rounded-xl border border-border p-3 text-sm text-fg">
          <summary className="cursor-pointer font-semibold">{t("settings.secure.overlap")}</summary>
          {overlap.map((row) => (
            <div key={row.key} className={"mt-2 " + (row.mine ? "text-right" : "text-left")}>
              <time className="text-xs text-fg-muted" dateTime={row.created_at}>{new Date(row.created_at).toLocaleString()}</time>
              <p className="whitespace-pre-wrap break-words">{row.text}</p>
            </div>
          ))}
        </details>
      ) : null}
      <ul className="flex flex-col gap-2.5">
      {messages.filter((message) => !message.overlap).map((m) => m.historyNotice ? (
        <li key={m.key} className="mx-auto max-w-md py-3 text-center text-sm text-fg-muted">
          <p role="status">{t("settings.secure.otherDeviceHistory")}</p>
          <Link href="/settings/devices" className="focus-ring mt-2 inline-block font-semibold text-accent hover:underline">
            {t("settings.transfer.title")}
          </Link>
        </li>
      ) : (
        <li key={m.key} className={"flex " + (m.mine ? "justify-end" : "justify-start")}>
          <div
            className={
              "max-w-[78%] rounded-[18px] px-3.5 py-2.5 text-[14.5px] leading-normal " +
              (m.text === null
                ? "border border-dashed border-border bg-transparent text-fg-muted"
                : m.mine
                  ? "rounded-br-md bg-accent text-accent-fg"
                  : "rounded-bl-md bg-surface-muted text-fg")
            }
          >
            {m.text === null ? (
              <p className="flex items-center gap-1 italic">
                <LockIcon size={12} />
                Message can&rsquo;t be decrypted on this device
              </p>
            ) : (
              <p className="whitespace-pre-wrap break-words">{m.text}</p>
            )}
            <span
              className={
                "mt-1 block text-right text-[10px] " +
                (m.mine && m.text !== null ? "text-accent-fg/70" : "text-fg-muted")
              }
            >
              {m.transferred ? t("settings.secure.transferred") + " · " : ""}
              {relativeTime(m.created_at)}
              {m.expires_at ? " · disappears" : ""}
            </span>
          </div>
        </li>
      ))}
      </ul>
      {messages.some(row => row.text === null && !row.expires_at) && <HistoryRecovery key={recoveryKey} inline />}
      <div ref={bottomRef} />
    </>
  );
}

// PartialDeliveryNotice reports a send that reached only some of the devices in
// this conversation — a device whose one-time keys are exhausted and that we
// have no session with cannot be encrypted for, and will never receive the
// message. The count spans every device the fan-out targets: the recipient's AND
// the sender's own other devices, which is why the copy does not say "theirs".
// The send itself succeeded, so the tone is a warning, not a failure, and it is
// dismissible: the reader has been told, and the next send replaces it.
function PartialDeliveryNotice({
  reached,
  total,
  onDismiss,
}: {
  reached: number;
  total: number;
  onDismiss: () => void;
}) {
  const missed = total - reached;
  return (
    <div
      role="status"
      className="flex items-start justify-between gap-3 rounded-xl bg-warning/15 px-3.5 py-2.5 text-sm text-warning"
    >
      <p>
        Encrypted for {reached} of {total} devices in this conversation.{" "}
        {missed === 1 ? "One device has" : `${missed} devices have`} no unused keys left, so{" "}
        {missed === 1 ? "it won’t" : "they won’t"} receive this message.
      </p>
      <button
        type="button"
        onClick={onDismiss}
        className="focus-ring shrink-0 rounded font-semibold underline transition-opacity hover:opacity-80"
      >
        Dismiss
      </button>
    </div>
  );
}

function Composer({
  conversationId,
  recipientId,
  myUserId,
}: {
  conversationId: string;
  recipientId?: string;
  myUserId: string;
}) {
  const t = useT();
  const finePointer = useFinePointer();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let active = true;
    void prepareEncryptedDraft(conversationId).then(() => { if (active) setReady(true); });
    return () => { active = false; };
  }, [conversationId]);
  const draft = useSyncExternalStore(subscribeDrafts, () => draftSnapshot(conversationId), () => undefined);
  const { body = "", timer = "off" } = draft ?? {};
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set when the last send reached only SOME of the devices it fanned out to
  // (the recipient's plus our own other ones). The send itself succeeded, so this
  // is a notice, not an error — but staying quiet about it would let a sender
  // believe a device that got nothing can read the message.
  const [partial, setPartial] = useState<{ reached: number; total: number } | null>(null);

  if (!ready) return null;
  if (!recipientId) {
    return (
      <EmptyState
        title="Waiting for the other device"
        message="You can send an encrypted message once the other person has set up a device."
      />
    );
  }

  async function submit() {
    const trimmed = body.trim();
    if (busy || trimmed === "") return;
    setBusy(true);
    setError(null);
    setPartial(null);
    try {
      const result = await sendEncrypted(conversationId, recipientId!, myUserId, trimmed, expiresInSeconds(timer));
      if (draftSnapshot(conversationId) === draft) discardEncryptedDraft(conversationId);
      setPartial(result.partial);
    } catch (err) {
      if (err instanceof Error && err.name === "PeerNotReadyError") {
        setError(t("settings.secure.peerWaiting"));
      } else if (err instanceof ApiError && err.status === 403) {
        setError("You can't message this user.");
      } else {
        setError(errorMessage(err, "Could not send your encrypted message."));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {partial ? (
        <PartialDeliveryNotice
          reached={partial.reached}
          total={partial.total}
          onDismiss={() => setPartial(null)}
        />
      ) : null}
      <textarea
        aria-label="Write an encrypted message"
        placeholder="Write an encrypted message…"
        rows={2}
        maxLength={MAX_MESSAGE_LEN}
        value={body}
        onChange={(e) => stashEncryptedDraft(conversationId, e.target.value)}
        onKeyDown={(e) => {
          if (shouldSendOnEnter({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, enterSends: finePointer })) {
            e.preventDefault();
            void submit();
          }
        }}
        className="focus-ring w-full resize-none rounded-2xl border border-border bg-surface px-4 py-3 text-base text-fg placeholder:text-fg-muted"
      />
      {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
      <div className="flex items-center justify-between gap-2">
        <label className="flex items-center gap-2 text-xs text-fg-muted">
          Disappearing
          <select
            aria-label="Disappearing messages timer"
            value={timer}
            onChange={(e) => stashEncryptedDraft(conversationId, body, e.target.value as DisappearingOption)}
            className="focus-ring min-h-11 rounded-xl border border-border bg-surface px-2.5 py-1.5 text-xs text-fg"
          >
            {DISAPPEARING_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
        <button
          type="submit"
          disabled={busy || body.trim() === ""}
          className="focus-ring min-h-11 rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-accent-fg transition-colors hover:bg-accent/90 disabled:opacity-60"
        >
          {busy ? "Sending…" : "Send"}
        </button>
      </div>
      {timer !== "off" ? <p className="text-xs text-fg-muted">{t("settings.secure.expiryHelp")}</p> : null}
    </form>
  );
}
