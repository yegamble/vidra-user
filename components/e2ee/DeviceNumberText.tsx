"use client";

import { useEffect, useState } from "react";

import { deviceNumber } from "@/lib/e2ee/device-number";

// DeviceNumberText shows the number two people compare for one device, made
// from both of its public keys (lib/e2ee/device-number). The digits are worked
// out after the first paint; until then, and if the browser cannot work them
// out, nothing is shown rather than something that only looks like a number.
export function DeviceNumberText({ identityKey, signingKey }: { identityKey: string; signingKey: string }) {
  const keys = `${identityKey}\0${signingKey}`;
  const [shown, setShown] = useState<{ keys: string; number: string } | null>(null);

  useEffect(() => {
    let active = true;
    deviceNumber(identityKey, signingKey).then(
      (number) => { if (active) setShown({ keys, number }); },
      () => {},
    );
    return () => { active = false; };
  }, [identityKey, signingKey, keys]);

  // A number worked out for other keys is never shown for these.
  return (
    <code className="break-all font-mono text-[11px] text-fg-muted">
      {shown?.keys === keys ? shown.number : "\u00a0"}
    </code>
  );
}
