import type { Messages } from "../index";

export const search = {
  // ── machine-drafted, awaiting native-speaker review ──────────────────────
  "search.inputLabel": "Rechercher des vidéos",
  "search.placeholder": "Rechercher des vidéos, chaînes, tags",
  "search.landmark": "Rechercher",
  "search.open": "Rechercher",
  "search.close": "Fermer la recherche",
  "search.clear": "Effacer la recherche",
  "search.suggestionsLabel": "Suggestions de recherche",
  "search.suggestions": { one: "{count} suggestion disponible", other: "{count} suggestions disponibles" },
  "search.removeHistory": "Supprimer «\u00a0{query}\u00a0» de votre historique de recherche",
  "search.groupVideos": "Vidéos",
  "search.groupChannels": "Chaînes",
  "search.groupTags": "Tags",
  "search.typeVideo": "Vidéo",
  "search.typeChannel": "Chaîne",
  "search.typeTag": "Tag",
  "search.corrected": "Résultats pour «\u00a0{corrected}\u00a0». Rien ne correspond à «\u00a0{query}\u00a0».",
  "search.personalizedHint": "Les résultats sont personnalisés pour vous.",
  "search.end": "Fin des résultats.",
  "search.endRefine": "Fin des résultats. Précisez votre recherche pour en voir d’autres.",
  "search.personalizedManage": "Gérer",
} satisfies Messages;
