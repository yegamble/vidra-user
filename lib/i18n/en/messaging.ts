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
  "messaging.group.error.left": "They left this group and can't be added back.",
  "messaging.group.error.full": "This group is full.",
  "messaging.group.error.blocked": "You can't add this person.",
  "messaging.group.error.unknown": "No user found with that username.",
  // Adding someone to a group (GroupInfo). `{name}` is their display name.
  "messaging.group.add": "Add people",
  "messaging.group.addWarning": "{name} will be able to see all earlier messages in this chat.",
  // PeoplePicker.
  "messaging.people.label": "Username",
  "messaging.people.placeholder": "Name or username",
  "messaging.people.add": "Add",
  "messaging.people.remove": "Remove {name}",
  "messaging.people.matches": "Matching people",
  // New message dialog, once two or more people are named.
  "messaging.compose.groupHint": "Name more than one person to start a group chat.",
  "messaging.compose.groupName": "Group name (optional)",
  "messaging.compose.groupNotEncrypted": "Group chats aren't end-to-end encrypted yet.",
  "messaging.compose.groupInvalid": "A group can have up to 20 people, and its name up to 80 characters.",
  "messaging.compose.groupBlocked": "You can't message one of these people.",
  "messaging.compose.groupUnknown": "One of these people couldn't be found.",
  "messaging.compose.groupNotSent": "The group was created, but your message wasn't sent. Try again.",
} as const;
