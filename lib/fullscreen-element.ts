// The document's current fullscreen element, prefixed-aware. Older iPad Safari
// implements only the webkit-prefixed element Fullscreen API, so reading the
// unprefixed `document.fullscreenElement` alone reports "not fullscreen" there
// while the player is — and anything resolved from it (popup portal targets,
// the toggle's pressed state) lands outside the painted fullscreen layer.
export type WebkitFullscreenDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => void;
};

export function currentFullscreenElement(): Element | null {
  if (typeof document === "undefined") return null;
  return document.fullscreenElement ?? (document as WebkitFullscreenDocument).webkitFullscreenElement ?? null;
}
