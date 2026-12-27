export const messaging = {
  // Group conversations (inbox row, thread header).
  "messaging.group.onlyYou": "Just you",
  "messaging.group.namesMore": { one: "{names} and {count} other", other: "{names} and {count} others" },
  "messaging.group.muted": "Muted",
  "messaging.group.memberCount": { one: "{count} member", other: "{count} members" },
  // Group info (GroupInfo), opened from the thread header.
  "messaging.group.info": "Group info",
  "messaging.group.owner": "Owner",
  "messaging.group.you": "You",
  "messaging.group.remove": "Remove",
  "messaging.group.removeNamed": "Remove {name} from the group",
  "messaging.group.mute": "Mute notifications",
  "messaging.group.muteHint": "New messages still show as unread here. You just aren't notified.",
  "messaging.group.leave": "Leave group",
  "messaging.group.leaveTitle": "Leave this group?",
  "messaging.group.leaveBody": "You won't see this chat or its messages anymore, and the others won't be able to add you back.",
  // Why a group action failed, in place of the server's text.
  "messaging.group.error.notOwner": "Only the group's owner can remove people.",
  "messaging.group.error.rateLimited": "You're doing that too often. Try again later.",
  "messaging.group.error.gone": "This group is no longer available to you.",
  "messaging.group.error.generic": "That didn't work. Try again.",
} as const;
