import { api } from "@/lib/api";

/**
 * Someone named for a new conversation or an addition to a group. Picked from
 * account search they carry an id and a display name; typed as an exact
 * username they carry only that, and the server resolves it.
 */
export type Person = { username: string; id?: string; name?: string; hasAvatar?: boolean };

export const personName = (p: Person) => p.name || `@${p.username}`;

/**
 * The account id behind a person, which making a group needs: POST
 * /conversations takes several people only as recipient_ids. Account search
 * and profile lookup cover public profiles only, so for a typed username the
 * one lookup with the pair's own rules (any active account, a block refused) is
 * starting the pair conversation, whose answer names the other participant.
 * That write is idempotent, sends nothing, and is listed for nobody until a
 * message is written in it. Throws the ApiError of an unknown (404) or blocked
 * (403) username, or of the caller's own (422).
 */
export async function resolvePersonId(p: Person): Promise<string> {
  if (p.id) return p.id;
  return (await api.startConversation({ recipientUsername: p.username })).other_user_id;
}
