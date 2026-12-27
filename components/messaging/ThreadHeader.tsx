"use client";

import Link from "next/link";

import { useT } from "@/components/I18nProvider";
import { ChevronLeftIcon, InfoIcon, LockIcon } from "@/components/icons";
import { GroupAvatar } from "@/components/messaging/GroupAvatar";
import { ReportButton } from "@/components/ReportButton";
import { Avatar } from "@/components/ui/Avatar";
import { IconButton } from "@/components/ui/IconButton";
import { userAvatarUrl } from "@/lib/api";
import type { ConversationMember } from "@/lib/api";

// ThreadHeader anchors the thread's identity while the timeline scrolls: a back
// chevron, the peer's avatar, name + @username (or, on E2EE threads, a lock + the
// design's success-tinted "End-to-end encrypted" status line), and a Report
// affordance. It is sticky at the top of the thread pane with the app-shell's
// hairline + translucent treatment. (The design draws a "· disappearing 7d"
// suffix on that line; no message-retention/TTL contract is surfaced, so per
// spec §5.6 it is aspirational and omitted — we state only what is real.)
// A group has no single peer: `group` swaps the avatar for the members' faces,
// the @username for a member count, and Report-this-account for the group's info.
export function ThreadHeader({
  name,
  username,
  otherUserId,
  encrypted,
  group,
}: {
  name: string;
  username?: string;
  otherUserId?: string;
  encrypted: boolean;
  /** Set for a group: its members without the reader, how many it has with them, and how to open its info. */
  group?: { members: ConversationMember[]; count: number; onInfo: () => void };
}) {
  const t = useT();
  return (
    <header className="sticky top-0 z-10 flex shrink-0 items-center gap-2.5 border-b border-border-subtle bg-surface/90 px-4 py-2.5 backdrop-blur">
      <Link
        href="/messages"
        aria-label="Back to messages"
        className="focus-ring -ml-1.5 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg"
      >
        <ChevronLeftIcon size={20} strokeWidth={2.2} />
      </Link>

      {group ? (
        <GroupAvatar members={group.members} className="h-10 w-10" />
      ) : (
        <Avatar
          src={otherUserId ? userAvatarUrl(otherUserId) : null}
          name={name}
          alt=""
          className="h-10 w-10 text-sm"
        />
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-1.5">
          <h1 className="truncate text-headline text-fg">
            {name}
          </h1>
          {encrypted ? (
            <span className="shrink-0 text-fg-muted" aria-hidden>
              <LockIcon size={14} />
            </span>
          ) : null}
        </div>
        {encrypted ? (
          <span className="truncate text-footnote font-medium text-success">
            End-to-end encrypted
          </span>
        ) : group ? (
          <span className="truncate text-footnote text-fg-muted">
            {t("messaging.group.memberCount", { count: group.count })}
          </span>
        ) : username ? (
          <span className="truncate text-footnote text-fg-muted">@{username}</span>
        ) : null}
      </div>

      {group ? (
        <IconButton label={t("messaging.group.info")} onClick={group.onInfo} className="shrink-0">
          <InfoIcon size={20} />
        </IconButton>
      ) : otherUserId ? (
        <div className="shrink-0 [&_button]:min-h-11 [&_button]:min-w-11 [&_button]:px-3">
          <ReportButton kind="account" targetId={otherUserId} variant="link" />
        </div>
      ) : null}
    </header>
  );
}
