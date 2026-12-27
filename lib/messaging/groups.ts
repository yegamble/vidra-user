import type { ConversationMember, ConversationSummary } from "@/lib/api";
import type { Translate } from "@/lib/i18n";

// How many of a nameless group's members are spelled out before "and N others".
const NAMED = 3;

/** True only for kind "group": a row from a server that sends no kind is a pair. */
export const isGroup = (c: Pick<ConversationSummary, "kind"> | null | undefined) => c?.kind === "group";

export const memberName = (m: ConversationMember) => m.display_name || m.username;

/** A group's members without the reader, longest-standing first. */
export const otherMembers = (c: Pick<ConversationSummary, "members">, meId?: string) =>
  (c.members ?? []).filter(m => m.user_id !== meId);

/**
 * What a conversation is called: the other person, or for a group its title
 * and, when it has none, the other members' names. A group's other_* fields
 * name only its longest-standing other member, so they are not used for it.
 */
export function conversationName(c: ConversationSummary, meId: string | undefined, t: Translate): string {
  if (!isGroup(c)) return c.other_display_name || c.other_username;
  if (c.title) return c.title;
  const others = otherMembers(c, meId);
  if (others.length === 0) return t("messaging.group.onlyYou");
  const names = others.slice(0, NAMED).map(memberName).join(", ");
  const count = others.length - NAMED;
  return count > 0 ? t("messaging.group.namesMore", { names, count }) : names;
}
