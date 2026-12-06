"use client";

import { createContext, createElement, useContext, useEffect, useMemo, useSyncExternalStore, type ReactNode } from "react";

import { getInstanceCached, invalidateInstanceCache, type InstanceResponse } from "@/lib/api";

export type InstanceFeatures = InstanceResponse["features"];
type InstanceBroadcastSnapshot = { broadcast: InstanceResponse["broadcast"] };

const EVENT = "vidra:instance-features";
let current: InstanceFeatures | null = null;
let currentBroadcast: InstanceBroadcastSnapshot | null = null;
// The verified-IPFS block; null until the instance fetch lands. A core without
// the ipfs_playback block answers false/false: no default, no enrolment.
export type IpfsPlaybackSnapshot = { verifiedDefault: boolean; referenceEnrolment: boolean };
let currentIpfsPlayback: IpfsPlaybackSnapshot | null = null;
let primed = false;
let generation = 0;

export function getInstanceFeaturesSnapshot(): InstanceFeatures | null {
  return current;
}

function serverSnapshot(): InstanceFeatures | null {
  return null;
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(EVENT, onChange);
  return () => window.removeEventListener(EVENT, onChange);
}

/** Load the public instance capability document once per page. */
export function primeInstanceFeatures(): void {
  if (typeof window === "undefined" || primed) return;
  primed = true;
  const requestGeneration = generation;
  getInstanceCached()
    .then((instance) => {
      if (requestGeneration !== generation) return;
      current = instance.features;
      currentBroadcast = { broadcast: instance.broadcast };
      currentIpfsPlayback = {
        verifiedDefault: instance.ipfs_playback?.verified_default === true,
        referenceEnrolment: instance.ipfs_playback?.reference_enrolment === true,
      };
      window.dispatchEvent(new Event(EVENT));
    })
    .catch(() => {
      if (requestGeneration !== generation) return;
      primed = false;
    });
}

/** Public runtime feature gates, or null until the shared instance fetch lands. */
export function useInstanceFeatures(): InstanceFeatures | null {
  useEffect(() => primeInstanceFeatures(), []);
  return useSyncExternalStore(subscribe, getInstanceFeaturesSnapshot, serverSnapshot);
}

/** Live announcements share the capability fetch, retaining content during refresh. */
export function useInstanceBroadcast(): InstanceBroadcastSnapshot | null {
  useEffect(() => primeInstanceFeatures(), []);
  return useSyncExternalStore(subscribe, () => currentBroadcast, () => null);
}

// The root layout's SERVER snapshot of the same block, so a full page load knows
// the answer at the player's first client render. The seed VALUE is identical on
// the server and in hydration (it arrives as a prop); the player's decision is
// not, since it also reads browser-only inputs. The layout does not re-render on
// client navigation, so the client's own snapshot outranks this one.
const IpfsPlaybackSeedContext = createContext<IpfsPlaybackSnapshot | null>(null);

/** Seeds the verified-IPFS block from the server snapshot (null = unknown). */
export function IpfsPlaybackSeed({ value, children }: {
  value: InstanceResponse["ipfs_playback"] | null | undefined;
  children: ReactNode;
}) {
  const verifiedDefault = value?.verified_default === true;
  const referenceEnrolment = value?.reference_enrolment === true;
  const known = Boolean(value);
  const seed = useMemo(
    () => (known ? { verifiedDefault, referenceEnrolment } : null),
    [known, verifiedDefault, referenceEnrolment],
  );
  return createElement(IpfsPlaybackSeedContext.Provider, { value: seed }, children);
}

/** The server-seeded block, or null when the layout had none. */
export function useIpfsPlaybackSeed(): IpfsPlaybackSnapshot | null {
  return useContext(IpfsPlaybackSeedContext);
}

/**
 * The verified-IPFS block as known right now (null = not yet fetched). Read, not
 * subscribed: the player decides once per video and must not move on a late answer.
 */
export function getInstanceIpfsPlaybackSnapshot(): IpfsPlaybackSnapshot | null {
  return currentIpfsPlayback;
}

/**
 * Drop the old capability snapshot after a successful admin configuration
 * write, fail closed immediately, then fetch the new effective public gates.
 */
export function refreshInstanceFeatures(): void {
  generation += 1;
  invalidateInstanceCache();
  current = null;
  currentIpfsPlayback = null;
  primed = false;
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(EVENT));
  primeInstanceFeatures();
}

/** Test-only feature snapshot injection/reset. */
export function setInstanceFeaturesForTests(features: InstanceFeatures | null): void {
  generation += 1;
  current = features;
  currentBroadcast = null;
  primed = features !== null;
  if (typeof window !== "undefined") window.dispatchEvent(new Event(EVENT));
}

/** Test-only: install the verified-IPFS block (null = not yet known), no fetch. */
export function setInstanceIpfsPlaybackForTests(value: IpfsPlaybackSnapshot | null): void {
  currentIpfsPlayback = value;
  primed = true;
  if (typeof window !== "undefined") window.dispatchEvent(new Event(EVENT));
}

export { EVENT as INSTANCE_FEATURES_EVENT };
