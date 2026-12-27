import { UsersIcon } from "@/components/icons";
import { Avatar } from "@/components/ui/Avatar";
import { userAvatarUrl } from "@/lib/api";
import type { ConversationMember } from "@/lib/api";
import { cn } from "@/lib/cn";
import { memberName } from "@/lib/messaging/groups";

const face = (m: ConversationMember, className: string) => (
  <Avatar src={m.has_avatar ? userAvatarUrl(m.user_id) : null} name={memberName(m)} alt="" className={className} />
);

// GroupAvatar stands where a conversation's single avatar would: the first two
// OTHER members overlapped in the same footprint, one face when only one is
// left, and a neutral people mark when the reader is alone in the group. It is
// decorative — the group's name is always rendered beside it. `ring` is the
// colour of the surface behind it, which separates the front face.
export function GroupAvatar({
  members,
  className = "h-11 w-11",
  ring = "ring-surface",
}: {
  /** The group's members without the reader (lib/messaging/groups otherMembers). */
  members: ConversationMember[];
  className?: string;
  ring?: string;
}) {
  if (members.length === 0) {
    return (
      <span aria-hidden className={cn("inline-flex shrink-0 items-center justify-center rounded-full bg-surface-strong text-fg-muted", className)}>
        <UsersIcon size={18} />
      </span>
    );
  }
  if (members.length === 1) return face(members[0], cn(className, "text-base"));
  return (
    <span aria-hidden className={cn("relative inline-block shrink-0", className)}>
      {face(members[0], "absolute left-0 top-0 h-[68%] w-[68%] text-xs")}
      {face(members[1], cn("absolute bottom-0 right-0 h-[68%] w-[68%] text-xs ring-2", ring))}
    </span>
  );
}
