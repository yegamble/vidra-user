import { ApiError } from "@/lib/api";
import type { ConversationMember, ConversationSummary } from "@/lib/api";
import type { PlainMessageKey, Translate } from "@/lib/i18n";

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

/**
 * A short sentence for a failed group action, never the server's own text.
 * `byStatus` says what a status means for THIS action: a 403 is "not the owner"
 * on a removal and "blocked" on an add, so no single table can hold both.
 */
export function groupErrorMessage(
  err: unknown,
  t: Translate,
  byStatus: Partial<Record<number, PlainMessageKey>> = {},
): string {
  const status = err instanceof ApiError ? err.status : 0;
  const fallback: PlainMessageKey =
    status === 429 ? "messaging.group.error.rateLimited"
    : status === 404 ? "messaging.group.error.gone"
    : "messaging.group.error.generic";
  return t(byStatus[status] ?? fallback);
}
