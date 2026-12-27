/**
 * Someone named for a new conversation or an addition to a group. Picked from
 * account search they carry an id and a display name; typed as an exact
 * username they carry only that, and the server resolves it (an add takes a
 * username; a new group takes recipient_usernames beside recipient_ids).
 */
export type Person = { username: string; id?: string; name?: string; hasAvatar?: boolean };

export const personName = (p: Person) => p.name || `@${p.username}`;
