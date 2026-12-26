import type { Messages } from "../index";

export const messaging = {
  // ── machine-drafted, awaiting native-speaker review ──────────────────────
  "messaging.group.onlyYou": "Vous uniquement",
  "messaging.group.namesMore": { one: "{names} et {count} autre", other: "{names} et {count} autres" },
  "messaging.group.muted": "Notifications désactivées",
  "messaging.group.memberCount": { one: "{count} membre", other: "{count} membres" },
  "messaging.group.info": "Infos du groupe",
  "messaging.group.owner": "Propriétaire",
  "messaging.group.you": "Vous",
  "messaging.group.remove": "Retirer",
  "messaging.group.removeNamed": "Retirer {name} du groupe",
  "messaging.group.mute": "Désactiver les notifications",
  "messaging.group.muteHint": "Les nouveaux messages restent signalés comme non lus ici. Vous ne recevez simplement plus de notification.",
  "messaging.group.leave": "Quitter le groupe",
  "messaging.group.leaveTitle": "Quitter ce groupe\u00a0?",
  "messaging.group.leaveBody": "Vous ne verrez plus cette discussion ni ses messages, et les autres ne pourront pas vous y ajouter de nouveau.",
  "messaging.group.error.notOwner": "Seul le propriétaire du groupe peut retirer des personnes.",
  "messaging.group.error.rateLimited": "Vous faites cela trop souvent. Réessayez plus tard.",
  "messaging.group.error.gone": "Ce groupe ne vous est plus accessible.",
  "messaging.group.error.generic": "Cela n’a pas fonctionné. Réessayez.",
} satisfies Messages;
