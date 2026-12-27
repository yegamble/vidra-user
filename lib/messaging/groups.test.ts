import { describe, expect, it } from "vitest";

import type { ConversationSummary } from "@/lib/api";
import { createTranslator } from "@/lib/i18n";
import { fr } from "@/lib/i18n/fr";

import { conversationName, isGroup, otherMembers } from "./groups";

const t = createTranslator("en");
const member = (id: string, name: string) => ({ user_id: id, username: id, display_name: name });
const group = (over: Partial<ConversationSummary> = {}): ConversationSummary => ({
  id: "g", kind: "group", encrypted: false, updated_at: "t", last_message_at: "t", last_message_body: "",
  other_user_id: "ana", other_username: "ana", other_display_name: "Ana",
  members: [member("me", "Me"), member("ana", "Ana"), member("ben", "")], ...over,
});

describe("a group's name", () => {
  it("is its title when it has one", () => {
    expect(conversationName(group({ title: "Launch crew" }), "me", t)).toBe("Launch crew");
  });

  it("is otherwise the other members, never the reader, falling back to a username", () => {
    expect(conversationName(group(), "me", t)).toBe("Ana, ben");
    expect(otherMembers(group(), "me").map(m => m.user_id)).toEqual(["ana", "ben"]);
  });

  it("names three people and counts the rest, in the reader's language", () => {
    const members = ["me", "a", "b", "c", "d"].map(id => member(id, id.toUpperCase()));
    expect(conversationName(group({ members }), "me", t)).toBe("A, B, C and 1 other");
    members.push(member("e", "E"));
    expect(conversationName(group({ members }), "me", t)).toBe("A, B, C and 2 others");
    expect(conversationName(group({ members }), "me", createTranslator("fr", fr))).toBe("A, B, C et 2 autres");
  });

  it("says so when everyone else has left", () => {
    expect(conversationName(group({ members: [member("me", "Me")] }), "me", t)).toBe("Just you");
  });

  it("leaves a direct conversation, and a row from a server that sends no kind, as the other person", () => {
    const direct = group({ kind: "direct", members: undefined, other_display_name: "", other_username: "ana" });
    expect(conversationName(direct, "me", t)).toBe("ana");
    expect(isGroup(direct)).toBe(false);
    expect(isGroup({ ...direct, kind: undefined } as unknown as ConversationSummary)).toBe(false);
  });
});
