"use client";

import { type ReactNode, useState } from "react";
import { createPortal } from "react-dom";

import { LinkPreviewCard } from "@/components/messaging/LinkPreviewCard";
import { MessageAttachments } from "@/components/messaging/MessageAttachments";
import { ReportButton } from "@/components/ReportButton";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";
import type { TimelineRunMessage } from "@/lib/messaging/grouping";
import { absoluteTime } from "@/lib/messaging/time";

// DeleteAction soft-deletes (tombstones) one of the caller's own messages. The
// server overwrites the body for everyone in the chat and nothing restores it, and on a
// touch screen the control is always visible beside the bubble, so it asks
// first. The dialog is portaled: its ancestors here are hidden until hovered.
function DeleteAction({ id, onDeleted }: { id: string; onDeleted: (id: string) => void }) {
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [failed, setFailed] = useState(false);
  async function del() {
    if (deleting) return;
    setDeleting(true);
    setFailed(false);
    try {
      await api.deleteMessage(id);
      setConfirming(false);
      onDeleted(id);
    } catch {
      setFailed(true);
    } finally {
      setDeleting(false);
    }
  }
  return (
    <>
      <button
        type="button"
        onClick={() => { setFailed(false); setConfirming(true); }}
        aria-label="Delete this message"
        className="focus-ring rounded px-1 text-[11px] font-semibold text-fg-muted transition-colors hover:text-danger"
      >
        Delete
      </button>
      {confirming ? createPortal(
        <Modal title="Delete this message?" onClose={() => { if (!deleting) setConfirming(false); }} hideClose={deleting}>
          <div className="flex flex-col gap-3">
            <p className="text-sm text-fg-muted">
              It will be removed for everyone in this chat. This can&rsquo;t be undone.
            </p>
            {failed ? (
              <p role="alert" className="text-sm text-danger">The message was not deleted. Try again.</p>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button variant="secondary" size="sm" onClick={() => setConfirming(false)} disabled={deleting}>
                Cancel
              </Button>
              <Button variant="danger" size="sm" onClick={() => void del()} disabled={deleting}>
                {deleting ? "Deleting…" : "Delete"}
              </Button>
            </div>
          </div>
        </Modal>,
        document.body,
      ) : null}
    </>
  );
}

// What a thread lets a reader do with, and see on, one of its messages. A flag
// that is off removes the control or the content outright, never just hides it.
export interface BubbleCapabilities {
  /** Delete on the reader's own message. */
  delete: boolean;
  /** Report on the other person's message. */
  report: boolean;
  /** The message's attachments (and so the bubble-less media-only shape). */
  attachments: boolean;
  /** The "Seen" read receipt. */
  seen: boolean;
}
const STANDARD_CAPABILITIES: BubbleCapabilities = { delete: true, report: true, attachments: true, seen: true };
// An end-to-end-encrypted thread offers none of them.
export const ENCRYPTED_CAPABILITIES: BubbleCapabilities = { delete: false, report: false, attachments: false, seen: false };

// MessageBubble renders one message: the bubble (uniform rounded-2xl, tail-less
// iMessage look — own = solid accent, other = surface-muted), its inline
// attachments/link-preview, a hover/focus-revealed action
// (Delete own / Report peer), and — under the LAST own message only — the quiet
// "Seen" / optimistic "Sending…" / "Not sent · Retry" status row. The visible
// bubble carries NO timestamp; the exact time lives in a visually-hidden
// `<time>` + the bubble's `title`, and in the accessible name prefix.
// Both thread kinds render through it: `capabilities` says what this thread
// offers (default: everything, the standard thread), `senderName` replaces the
// name it would work out from the message, and `meta` is a thread's own small
// note under the text, inside the bubble.
export function MessageBubble({
  rm,
  mine,
  capabilities = STANDARD_CAPABILITIES,
  senderName: givenSenderName,
  meta,
  onDeleted,
  onRetry,
  onDiscard,
}: {
  rm: TimelineRunMessage;
  mine: boolean;
  capabilities?: BubbleCapabilities;
  senderName?: string;
  meta?: ReactNode;
  onDeleted: (id: string) => void;
  onRetry: (clientId: string) => void;
  onDiscard: (clientId: string) => void;
}) {
  const { message: m, seen } = rm;
  const senderName = givenSenderName ?? (mine
    ? "You"
    : m.sender_display_name || m.sender_username || "They");
  const abs = absoluteTime(m.created_at);
  const pending = m.sendState === "sending";
  const failed = m.sendState === "failed";
  const attachments = capabilities.attachments ? m.attachments : undefined;
  // A message that is only media (no body) drops the bubble chrome — the masked
  // media is the bubble (spec §4). A tombstone always keeps a bubble.
  const mediaOnly =
    !m.deleted && !m.body && (attachments?.length ?? 0) > 0;

  const bubble = (
    <div
      title={abs}
      className={cn(
        "max-w-full rounded-2xl px-3.5 py-2.5 text-[14.5px] leading-normal",
        mediaOnly ? "overflow-hidden p-0" : mine ? "bg-accent text-accent-fg" : "bg-surface-strong text-fg",
        pending && "opacity-60",
      )}
    >
      {/* Accessible name: "{sender}, {absolute time}: {content}". */}
      <span className="sr-only">{senderName}, </span>
      <time dateTime={m.created_at} className="sr-only">
        {abs}
      </time>
      <span className="sr-only">: </span>
      {m.deleted ? (
        <span className="text-sm italic opacity-70">[deleted]</span>
      ) : (
        <>
          {m.body ? (
            <p className="whitespace-pre-wrap break-words">{m.body}</p>
          ) : null}
          <MessageAttachments attachments={attachments} />
          {m.preview ? <LinkPreviewCard preview={m.preview} /> : null}
        </>
      )}
      {meta ? (
        // Full-strength token: a faded accent-fg falls under AA on the accent fill.
        <span className={cn("mt-1 block text-right text-[11px]", mine && !mediaOnly ? "text-accent-fg" : "text-fg-muted")}>
          {meta}
        </span>
      ) : null}
    </div>
  );

  // The per-message action (Delete/Report) sits beside the bubble, revealed on
  // hover/focus (always shown on coarse pointers, where hover is unavailable).
  const showAction =
    !m.deleted && !pending && !failed && (mine ? capabilities.delete : capabilities.report);

  return (
    <div className={cn("flex max-w-[78%] flex-col", mine ? "items-end" : "items-start")}>
      <div className="group/msg relative">
        {bubble}
        {showAction ? (
          <div
            // Vertically centred with inset-y-0 + flex (NOT a transform: a
            // transformed ancestor would become the containing block for the
            // Report Modal's position:fixed and mis-anchor the dialog).
            className={cn(
              "absolute inset-y-0 flex items-center whitespace-nowrap opacity-0 transition-opacity",
              "group-hover/msg:opacity-100 group-focus-within/msg:opacity-100 [@media(pointer:coarse)]:opacity-100",
              mine ? "right-full mr-1.5" : "left-full ml-1.5",
            )}
          >
            {mine ? (
              <DeleteAction id={m.id} onDeleted={onDeleted} />
            ) : (
              <ReportButton kind="message" targetId={m.id} variant="link" />
            )}
          </div>
        ) : null}
      </div>

      {seen && capabilities.seen ? (
        <span className="mt-0.5 text-[11px] text-fg-muted">Seen</span>
      ) : null}
      {pending ? (
        <span className="mt-0.5 text-[11px] text-fg-muted">Sending…</span>
      ) : null}
      {failed && m.clientId ? (
        <span role="alert" className="mt-0.5 flex items-center gap-1.5 text-[11px] text-danger">
          Not sent ·{" "}
          <button
            type="button"
            onClick={() => onRetry(m.clientId as string)}
            className="focus-ring rounded font-semibold underline transition-colors hover:text-fg"
          >
            Retry
          </button>
          <button
            type="button"
            onClick={() => onDiscard(m.clientId as string)}
            aria-label="Discard unsent message"
            className="focus-ring rounded font-semibold text-fg-muted underline transition-colors hover:text-fg"
          >
            Discard
          </button>
        </span>
      ) : null}
    </div>
  );
}
