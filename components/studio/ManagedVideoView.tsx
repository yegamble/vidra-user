"use client";

import Link from "next/link";
import { useState } from "react";

import { useT } from "@/components/I18nProvider";
import { useSession } from "@/components/auth/AuthProvider";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorState } from "@/components/ui/ErrorState";
import { Spinner } from "@/components/ui/Spinner";
import { api } from "@/lib/api";
import { useApiResource } from "@/lib/use-api-resource";

import { useStudio } from "./StudioContext";
import { VideoRow } from "./VideoRow";

// ManagedVideoView is the full-page single-video management surface reached via
// `/studio?video=<id>` — the moderator deep link (and an owner's "Manage" link
// from the dashboard). The studio nav is hidden in this mode (the layout gates
// on the video param). An owner sees the full edit surface; a privileged
// moderator can move and transfer videos without getting owner media tools.
export function ManagedVideoView({ videoId }: { videoId: string }) {
  const t = useT();
  const { user } = useSession();
  const privileged = user?.role === "admin" || user?.role === "moderator";
  const { channels, status: studioStatus } = useStudio();
  const { data: video, status, setData: setVideo } = useApiResource(
    (signal) => api.getVideo(videoId, undefined, signal), [videoId],
  );
  const { data: config } = useApiResource((signal) => api.getVideoConfig(signal));
  const targets = useApiResource(
    (signal) => privileged ? api.getVideoMoveTargets(videoId, signal) : Promise.resolve(null),
    [privileged, videoId],
  );
  const [deleted, setDeleted] = useState(false);

  if (status === "loading" || studioStatus === "loading") {
    return (
      <div className="flex justify-center py-24">
        <Spinner label={t("studio.manage.loading")} />
      </div>
    );
  }
  if (deleted) {
    return (
      <EmptyState
        title={t("studio.manage.deleted")}
        message={
          <Link href="/studio" className="font-semibold underline underline-offset-2">
            {t("studio.manage.returnToStudio")}
          </Link>
        }
      />
    );
  }
  const managed = channels.find((channel) => channel.id === video?.channel_id);
  if (!video || (!managed && !privileged)) {
    return <ErrorState message={t("studio.manage.unavailable")} />;
  }

  return (
    <section className="flex flex-col gap-4" aria-labelledby="manage-video-title">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="manage-video-title" className="text-[15px] font-bold tracking-tight">
            {t("studio.manage.heading")}
          </h2>
          <p className="mt-1 text-sm text-fg-muted">{t("studio.manage.subtitle")}</p>
        </div>
        <Link
          href="/studio"
          className="focus-ring rounded-full px-3 py-2 text-sm font-semibold text-fg-muted hover:bg-surface-muted hover:text-fg"
        >
          {t("studio.manage.fullStudio")}
        </Link>
      </div>
      {targets.status === "error" ? (
        <ErrorState message={t("studio.manage.channelError")} onRetry={targets.retry} />
      ) : null}
      <ul className="overflow-hidden rounded-2xl bg-surface-muted">
        <VideoRow
          video={video}
          config={config}
          channels={targets.data?.channels ?? channels}
          canTransfer={privileged || Boolean(user && managed?.owner_id === user.id)}
          initiallyEditing
          basicOnly={!managed}
          onUpdated={setVideo}
          onDeleted={() => setDeleted(true)}
        />
      </ul>
    </section>
  );
}
