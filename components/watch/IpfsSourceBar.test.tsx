// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { panels as en } from "@/lib/i18n/en/panels";
import { panels as fr } from "@/lib/i18n/fr/panels";

import { IpfsSourceBar } from "./IpfsSourceBar";

const PROXIED =
  "Playing this instance's IPFS copy, served through this site. If it's unavailable, playback switches to the regular stream.";
const VERIFIED =
  "Playing over IPFS from this site's own node. Your browser checks every piece against the video's content ID.";

afterEach(cleanup);

describe("IpfsSourceBar", () => {
  it("shows the server default with a peer-free label and a 'Use IPFS' toggle", () => {
    render(<IpfsSourceBar state="server" onToggle={() => {}} onRefetch={() => {}} />);
    expect(screen.getByText("Playing from server (HLS)")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Use IPFS" })).toBeTruthy();
    // No re-fetch control while on the server source.
    expect(screen.queryByRole("button", { name: "Re-fetch from IPFS" })).toBeNull();
  });

  it("describes the proxied copy exactly, with a re-fetch control", () => {
    const onRefetch = vi.fn();
    render(<IpfsSourceBar state="ipfs" onToggle={() => {}} onRefetch={onRefetch} />);
    expect(screen.getByText(PROXIED)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Use server" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Re-fetch from IPFS" }));
    expect(onRefetch).toHaveBeenCalledTimes(1);
  });

  it("uses peer-free fetching + error copy (no peer counts anywhere)", () => {
    const { rerender } = render(
      <IpfsSourceBar state="fetching" onToggle={() => {}} onRefetch={() => {}} />,
    );
    expect(screen.getByText("IPFS · fetching…")).toBeTruthy();
    rerender(<IpfsSourceBar state="error" onToggle={() => {}} onRefetch={() => {}} />);
    expect(screen.getByText("IPFS · unavailable — playing from server")).toBeTruthy();
    // The error state offers to try IPFS again.
    expect(screen.getByRole("button", { name: "Use IPFS" })).toBeTruthy();
    // Never surfaces a fabricated peer count.
    expect(screen.queryByText(/peer/i)).toBeNull();
  });

  it("describes the verified path exactly, and offers the server and a re-fetch", () => {
    render(<IpfsSourceBar state="ipfs-verified" onToggle={() => {}} onRefetch={() => {}} />);
    expect(screen.getByText(VERIFIED)).toBeTruthy();
    expect(screen.queryByText(PROXIED)).toBeNull();
    expect(screen.getByRole("button", { name: "Use server" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Re-fetch from IPFS" })).toBeTruthy();
  });

  it("carries the same two sentences, translated, in the fr catalogue", () => {
    expect(en["panels.ipfs.ipfs"]).toBe(PROXIED);
    expect(en["panels.ipfs.verified"]).toBe(VERIFIED);
    expect(fr["panels.ipfs.ipfs"]).toBe(
      "Lecture de la copie IPFS de cette instance, servie par ce site. Si elle est indisponible, la lecture bascule sur le flux habituel.",
    );
    expect(fr["panels.ipfs.verified"]).toBe(
      "Lecture via IPFS depuis le propre nœud de ce site. Votre navigateur vérifie chaque fragment par rapport à l’identifiant de contenu de la vidéo.",
    );
  });

  it("claims no decentralised, peer-to-peer or network delivery, savings or survival", () => {
    const copy = Object.entries(en).filter(([k]) => k.startsWith("panels.ipfs.")).map(([, v]) => v).join(" ");
    expect(copy).not.toMatch(/decentrali|peer|p2p|from the network|bandwidth|sav(e|ing)|offline|even if|down\b/i);
  });

  it("fires onToggle from the source pill", () => {
    const onToggle = vi.fn();
    render(<IpfsSourceBar state="server" onToggle={onToggle} onRefetch={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Use IPFS" }));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("distinguishes original-file fallback and startup from server HLS", () => {
    const { rerender } = render(<IpfsSourceBar state="original" onToggle={() => {}} onRefetch={() => {}} />);
    expect(screen.getByText("Playing from server (original)")).toBeTruthy();
    expect(screen.queryByText(/pinned/)).toBeNull();
    rerender(<IpfsSourceBar state="starting" onToggle={() => {}} onRefetch={() => {}} />);
    expect(screen.getByText("No active source")).toBeTruthy();
  });
});
