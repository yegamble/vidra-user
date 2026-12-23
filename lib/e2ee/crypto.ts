// The client-side E2EE crypto boundary. All cryptography is client-side (Olm);
// the backend only stores opaque ciphertext (see .ralph/specs/e2ee.md §2-3).
//
// This module defines the crypto SEAM: the interfaces the engine talks to, and
// getCryptoProvider(), which returns the real Olm-backed provider EXCEPT when a
// stub has been injected (globalThis.__VIDRA_E2EE_CRYPTO__). Mocked Playwright
// runs and most unit tests inject a fake. Sync tests exercise real signatures.

import type { E2EEDevice } from "@/lib/api";
import type { OneTimeKey, SessionEncryptor } from "./envelope";

export type SyncProof =
  | ["request", issuedAt: number, before: string, publicKey: string]
  | ["reply", request: string, targetId: string, wrapped: string, archiveHash: string];

// Scope signatures to history sync. The device's signing key must never be a
// general-purpose signing oracle for arbitrary relay data.
export function syncInput(userId: string, device: E2EEDevice, proof: SyncProof) {
  if (!userId || device.user_id !== userId || !device.id) throw new Error("Invalid sync device");
  return JSON.stringify(["vidra-history-sync-v1", location.origin, userId,
    device.id, device.created_at, device.identity_key, device.signing_key, proof]);
}

/**
 * A device's Olm account: its public identity keys, one-time-key generation, the
 * encrypt/decrypt operations, and (de)serialization for device-bound storage.
 * Extends SessionEncryptor so it can drive fanOutEncrypt directly.
 */
export interface CryptoAccount extends SessionEncryptor {
  /** Public Curve25519 identity key (base64). Private keys never leave here. */
  readonly identityKey: string;
  /** Public Ed25519 signing key (base64). */
  readonly signingKey: string;
  /** The device fingerprint used for the safety-number display. */
  fingerprint(): string;
  signHistorySync?(userId: string, device: E2EEDevice, proof: SyncProof): string;
  /** Generate `count` one-time prekeys and mark them published. */
  generateOneTimeKeys(count: number): OneTimeKey[];
  /**
   * Whether an outbound Olm session ALREADY exists for this peer identity key.
   *
   * The engine asks before claiming: a claim is atomic and single-use, so
   * claiming a key on every send burns one of the peer's prekeys per device per
   * message. Around thirty sends drain a peer's pool, after which a genuinely
   * NEW device can no longer establish a session with them. An existing session
   * needs no key at all (encryptFor reuses it and discards any key handed to it),
   * so this predicate is what keeps the pool for the devices that need it.
   */
  hasOutboundSession(identityKey: string): boolean;
  /**
   * Decrypt one inbound ciphertext from a sender device (creating an inbound Olm
   * session for a type-0 prekey message). Throws on an undecryptable message —
   * the caller renders a per-message "undecryptable" state, never a crash.
   */
  decryptFrom(senderIdentityKey: string, messageType: 0 | 1, ciphertext: string): string;
  /** Pickle the account + sessions with the random device pickle key. */
  serialize(pickleKey: string): string;
  /** Release native (WASM) resources. */
  dispose(): void;
}

/** Creates fresh accounts or rehydrates them from a stored pickle. */
export interface CryptoProvider {
  create(): Promise<CryptoAccount>;
  restore(pickle: string, pickleKey: string): Promise<CryptoAccount>;
}

interface CryptoGlobal {
  __VIDRA_E2EE_CRYPTO__?: CryptoProvider;
}

/**
 * getCryptoProvider returns the injected stub provider when one is present
 * (tests), otherwise dynamically imports the real Olm provider. The dynamic
 * import keeps the Olm runtime out of the server bundle and out of any code path
 * a stubbed run touches.
 */
export async function getCryptoProvider(): Promise<CryptoProvider> {
  const injected = (globalThis as CryptoGlobal).__VIDRA_E2EE_CRYPTO__;
  if (injected) return injected;
  const { OlmCryptoProvider } = await import("./olm-crypto");
  return new OlmCryptoProvider();
}

/** A cryptographically-random device pickle key (base64, 32 bytes of entropy). */
export function randomPickleKey(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}
