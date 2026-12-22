"use client";

import { useSyncExternalStore } from "react";
import { storageKey } from "@/lib/storage-keys";

// Inline previews start muted. Once a viewer explicitly unmutes one preview,
// remember that choice for the rest of this browser tab so the next hovered
// card can continue with sound. sessionStorage intentionally resets when the
// tab/session ends; this is not an account preference and never leaks between
// signed-in users sharing a browser profile.
export const VIDEO_CARD_PREVIEW_AUDIO_KEY = storageKey("video-card-preview.audio");
const CAPTIONS_KEY = storageKey("video-card-preview.captions");
const CHANGE_EVENT = "vidra:video-card-preview-settings";
let memoryMuted = true;
let memoryCaptions: boolean | null = null;
// Quota errors can leave reads working but returning an older choice.
let captionsInMemory = false;
let audioInMemory = false;

// Until the viewer explicitly chooses CC, follow the mute state.
export function readVideoCardPreviewCaptions(): boolean | null {
  if (typeof window === "undefined") return null;
  if (captionsInMemory) return memoryCaptions;
  try {
    const stored = window.sessionStorage.getItem(CAPTIONS_KEY);
    memoryCaptions = stored === "on" ? true : stored === "off" ? false : null;
  } catch { /* Storage blocked. Use the current tab's in-memory choice. */ }
  return memoryCaptions;
}

export function useVideoCardPreviewCaptions(): boolean | null {
  return useSyncExternalStore(subscribe, readVideoCardPreviewCaptions, () => null);
}

export function setVideoCardPreviewCaptions(enabled: boolean) {
  memoryCaptions = enabled;
  try {
    window.sessionStorage.setItem(CAPTIONS_KEY, enabled ? "on" : "off");
    captionsInMemory = false;
  } catch { captionsInMemory = true; }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function readVideoCardPreviewMuted(): boolean {
  if (typeof window === "undefined") return true;
  if (audioInMemory) return memoryMuted;
  try {
    const stored = window.sessionStorage.getItem(VIDEO_CARD_PREVIEW_AUDIO_KEY);
    memoryMuted = stored !== "audible";
    return memoryMuted;
  } catch {
    return memoryMuted;
  }
}

function subscribe(onChange: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === VIDEO_CARD_PREVIEW_AUDIO_KEY || event.key === CAPTIONS_KEY) onChange();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

export function useVideoCardPreviewMuted(): boolean {
  return useSyncExternalStore(subscribe, readVideoCardPreviewMuted, () => true);
}

export function setVideoCardPreviewMuted(muted: boolean): void {
  if (typeof window === "undefined") return;
  memoryMuted = muted;
  try {
    window.sessionStorage.setItem(VIDEO_CARD_PREVIEW_AUDIO_KEY, muted ? "muted" : "audible");
    audioInMemory = false;
  } catch {
    audioInMemory = true;
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

/** Clear both choices when an authenticated browsing session ends. */
export function resetVideoCardPreviewSession(): void {
  memoryMuted = true;
  memoryCaptions = null;
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(VIDEO_CARD_PREVIEW_AUDIO_KEY);
    window.sessionStorage.removeItem(CAPTIONS_KEY);
    audioInMemory = captionsInMemory = false;
  } catch {
    audioInMemory = captionsInMemory = true;
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}
