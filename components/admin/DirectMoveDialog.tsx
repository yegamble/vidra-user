"use client";

import { useState, type ReactNode } from "react";

import { useT } from "@/components/I18nProvider";
import { Button, ErrorState, Input, Modal, Select, Spinner, useToast } from "@/components/ui";
import { api, errorMessage, type AdminVideo } from "@/lib/api";
import { useApiResource } from "@/lib/use-api-resource";

export function DirectMoveDialog({ video, fromChannelId, ownerPicker, onMoved, onClose }: {
  video: AdminVideo;
  fromChannelId: string;
  ownerPicker: (busy: boolean) => ReactNode;
  onMoved: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const { toast } = useToast();
  const [input, setInput] = useState("");
  const [username, setUsername] = useState("");
  const [selected, setSelected] = useState("");
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = input.trim().replace(/^@/, "");
  const { data, status, retry } = useApiResource(
    (signal) => username && !signal.aborted
      ? api.getVideoMoveTargets(video.id, signal, username)
      : Promise.resolve(null),
    [video.id, username],
  );
  // Keep the original source pinned through lookup and confirmation. If
  // someone else moved the video, staff need to review its new owner first.
  const channels = data?.channel_id === fromChannelId ? data.channels : [];
  const target = channels.length === 1 ? channels[0] : channels.find((c) => c.id === selected);

  async function move() {
    if (!username || !target || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.moveVideoDirectly(video.id, { from_channel_id: fromChannelId, channel_id: target.id, username });
      toast({ variant: "success", message: t("studio.move.success", { handle: target.handle }) });
      onMoved();
      onClose();
    } catch (err) {
      setError(errorMessage(err, t("studio.move.error")));
      setBusy(false);
    }
  }

  return (
    <Modal title={t("studio.move.title")} onClose={() => { if (!busy) onClose(); }} hideClose={busy}
      className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
      <div className="flex flex-col gap-4 text-sm wrap-anywhere">
        <div>
          <p className="font-semibold text-fg">{video.title}</p>
          <p className="text-fg-muted">@{video.channel_handle}</p>
        </div>
        {ownerPicker(busy)}
        {review && target ? (
          <>
            <div role="status" className="space-y-2">
              <p className="font-semibold text-fg">{t("studio.move.review", { username, handle: target.handle })}</p>
              <p className="text-fg-muted">{t("studio.move.warning")}</p>
            </div>
            {error && <p role="alert" className="text-danger">{error}</p>}
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="secondary" disabled={busy} onClick={() => setReview(false)}>{t("studio.transfer.back")}</Button>
              <Button disabled={busy} onClick={() => void move()}>
                {busy ? t("studio.move.moving") : t("studio.move.now")}
              </Button>
            </div>
          </>
        ) : (
          <>
            <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
              event.preventDefault();
              if (name) setUsername(name);
            }}>
              <div className="min-w-0 flex-auto">
                <Input label={t("studio.transfer.recipient")} autoComplete="off" autoCapitalize="none" value={input}
                  onChange={(e) => { setInput(e.target.value); setUsername(""); setSelected(""); }} />
              </div>
              <Button type="submit" variant="tonal" disabled={!name || !!username}>{t("studio.move.find")}</Button>
            </form>
            {username && (status === "loading" ? (
              <Spinner label={t("studio.manage.loadingChannels")} />
            ) : status === "error" ? (
              <ErrorState message={t("studio.move.lookupError", { username })} onRetry={retry} />
            ) : data?.channel_id !== fromChannelId ? (
              <p role="alert" className="text-danger">{t("studio.move.stale")}</p>
            ) : channels.length === 0 ? (
              <p role="status" className="text-fg-muted">{t("studio.move.noChannels", { username })}</p>
            ) : (
              <Select label={t("studio.move.destination")} value={target?.id ?? ""} onChange={(e) => setSelected(e.target.value)}>
                {!target && <option value="" disabled>{t("studio.move.choose")}</option>}
                {channels.map((c) => <option key={c.id} value={c.id}>{c.display_name || c.handle} (@{c.handle})</option>)}
              </Select>
            ))}
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="secondary" onClick={onClose}>{t("studio.row.cancel")}</Button>
              <Button disabled={!target} onClick={() => { setError(null); setReview(true); }}>{t("studio.transfer.continue")}</Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
