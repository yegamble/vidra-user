// A device's number, for two people to compare over a channel they trust.
//
// It covers BOTH of the device's public keys. The identity key is the one
// encrypted sessions are made with; the signing key signs what the device
// publishes. A number made from the signing key alone would still match after
// the identity key had been swapped, which is the swap that matters.
//
// The number is a digest, not the keys themselves: sixty digits in twelve
// groups of five are short enough to read aloud, and both people's apps derive
// the same digits from the same two keys.

const LABEL = "vidra-device-number-v1";
const GROUPS = 12;
const BYTES_PER_GROUP = 5;

export async function deviceNumber(identityKey: string, signingKey: string): Promise<string> {
  // NUL cannot appear in a key, so it marks where one field ends and the next begins.
  const input = new TextEncoder().encode([LABEL, identityKey.trim(), signingKey.trim()].join("\0"));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-512", input));
  const groups: string[] = [];
  for (let g = 0; g < GROUPS; g++) {
    let value = 0;
    // Five bytes hold at most 2^40, well inside what a number keeps exactly.
    for (let b = 0; b < BYTES_PER_GROUP; b++) value = value * 256 + digest[g * BYTES_PER_GROUP + b];
    groups.push(String(value % 100000).padStart(5, "0"));
  }
  return groups.join(" ");
}
