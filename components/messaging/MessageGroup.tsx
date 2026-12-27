"use client";

import type { ReactNode } from "react";

import { MessageBubble } from "@/components/messaging/MessageBubble";
import { Avatar } from "@/components/ui/Avatar";
import { userAvatarUrl } from "@/lib/api";
import { cn } from "@/lib/cn";
import type { TimelineItem } from "@/lib/messaging/grouping";

type Run = Extract<TimelineItem, { kind: "run" }>;

// MessageRow lays out one message of a run around its bubble (`children`): the
// reader's own hugs the right; another person's sits beside the 28px avatar
// gutter, which holds the avatar on the run's last message only. Both thread
// kinds use it. The standard thread wraps a run's rows in one element (see
// MessageGroup). The encrypted thread's list is one item per message, so it
// takes them `flat`: each row is an `li` of the caller's own list, and the
// spacing the standard list puts between runs (`mt-3`) and inside one
// (`gap-0.5`) moves onto the rows.
export function MessageRow({
  run,
  index,
  name,
  flat = false,
  children,
}: {
  run: Run;
  index: number;
  /** Whose initial stands in for a missing avatar. */
  name: string;
  flat?: boolean;
  children: ReactNode;
}) {
  const Row = flat ? "li" : "div";
  const spacing = flat && (index === 0 ? "mt-3 first:mt-0" : "mt-0.5");
  if (run.mine) return flat ? <li className={cn("flex flex-col items-end", spacing)}>{children}</li> : children;
  return (
    <Row className={cn("flex items-end gap-2", spacing)}>
      <div className="w-7 shrink-0">
        {index === run.messages.length - 1 ? (
          <span data-testid="run-avatar">
            <Avatar
              // A sender without an id has no picture to ask for: the initial stands in.
              src={run.senderId ? userAvatarUrl(run.senderId) : null}
              name={name}
              alt=""
              className="h-7 w-7 text-xs"
            />
          </span>
        ) : null}
      </div>
      {children}
    </Row>
  );
}

// MessageGroup renders one run of consecutive same-sender bubbles. Own runs hug
// the right with no avatar; other-party runs reserve a 28px avatar gutter and
// render the peer's avatar ONCE, bottom-aligned with the run's last bubble
// (spec §4). The avatar is decorative (aria-hidden via alt="") — each bubble
// already names its sender in its accessible name. In a group (`showSender`)
// several people write, so each other-party run is headed by its sender's name
// and its fallback avatar is that sender's initial, not the group's.
export function MessageGroup({
  run,
  otherName,
  showSender = false,
  onDeleted,
  onRetry,
  onDiscard,
}: {
  run: Run;
  otherName: string;
  showSender?: boolean;
  onDeleted: (id: string) => void;
  onRetry: (clientId: string) => void;
  onDiscard: (clientId: string) => void;
}) {
  const first = run.messages[0].message;
  const sender = showSender ? first.sender_display_name || first.sender_username || otherName : otherName;
  return (
    <div className={run.mine ? "flex flex-col items-end gap-0.5" : "flex flex-col gap-0.5"}>
      {showSender && !run.mine ? (
        // Hidden from assistive tech: every bubble's accessible name already opens with its sender.
        <span aria-hidden data-testid="run-sender" className="ml-9 truncate text-[11px] font-medium text-fg-muted">
          {sender}
        </span>
      ) : null}
      {run.messages.map((rm, index) => (
        <MessageRow key={rm.message.clientId ?? rm.message.id} run={run} index={index} name={sender}>
          <MessageBubble rm={rm} mine={run.mine} onDeleted={onDeleted} onRetry={onRetry} onDiscard={onDiscard} />
        </MessageRow>
      ))}
    </div>
  );
}
