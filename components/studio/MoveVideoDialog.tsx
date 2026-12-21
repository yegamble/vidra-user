"use client";

import { useState, type ReactNode } from "react";

import { useT } from "@/components/I18nProvider";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { useToast } from "@/components/ui/Toast";
import { api, errorMessage, type Channel, type Video } from "@/lib/api";

export type MoveChannel = Pick<Channel, "id" | "owner_id" | "display_name" | "handle">;

// A normal video edit can only move between the same owner's channels,
// even if the editor can manage channels on multiple accounts.
export function moveChannels(channelId: string | undefined, channels: MoveChannel[] = []) {
  const owner = channels.find((c) => c.id === channelId)?.owner_id;
  return owner ? channels.filter((c) => c.owner_id === owner) : [];
}

export function MoveVideoDialog({
  video, channels, onMoved, onClose, ownerPicker,
}: {
  video: Pick<Video, "id" | "title" | "channel_id">;
  channels: MoveChannel[];
  onMoved: (updated: Video) => void;
  onClose: () => void;
  ownerPicker?: (busy: boolean) => ReactNode;
}) {
  const t = useT();
  const { toast } = useToast();
  const source = channels.find((c) => c.id === video.channel_id);
  const targets = moveChannels(video.channel_id, channels).filter((c) => c.id !== video.channel_id);
  const [selected, setSelected] = useState(targets.length === 1 ? targets[0].id : "");
  const target = targets.find((c) => c.id === selected);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function move() {
    if (!target || busy) return;
    setBusy(true);
    setError(null);
    try {
      // A list row is partial. Sending its other fields can clear metadata.
      const updated = await api.updateVideo(video.id, { channel_id: target.id });
      toast({ variant: "success", message: t("studio.move.success", { handle: target.handle }) });
      onMoved(updated);
      onClose();
    } catch (err) {
      setError(errorMessage(err, t("studio.move.error")));
      setBusy(false);
    }
  }

  return (
    <Modal title={t("studio.move.title")} onClose={() => { if (!busy) onClose(); }} hideClose={busy}>
      <div className="flex flex-col gap-4">
        <div className="text-sm wrap-anywhere">
          <p className="font-semibold text-fg">{video.title}</p>
          {source ? <p className="text-fg-muted">@{source.handle}</p> : null}
        </div>
        {ownerPicker?.(busy)}
        {targets.length ? (
          <Select label={t("studio.move.destination")} value={target?.id ?? ""} disabled={busy}
            onChange={(e) => { setSelected(e.target.value); setError(null); }}
            hint={t("studio.move.hint")}>
            {!target ? <option value="" disabled>{t("studio.move.choose")}</option> : null}
            {targets.map((c) => (
              <option key={c.id} value={c.id}>{c.display_name || c.handle} (@{c.handle})</option>
            ))}
          </Select>
        ) : <p className="text-sm text-fg-muted">{t("studio.move.empty")}</p>}
        {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" disabled={busy} onClick={onClose}>{t("studio.row.cancel")}</Button>
          <Button disabled={busy || !target} onClick={() => void move()}>
            {busy ? t("studio.move.moving") : t("studio.move.submit")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
