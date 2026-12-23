"use client";

import Link from "next/link";
import { useRef, useState, type ReactNode } from "react";

import { useFormat, useT } from "@/components/I18nProvider";
import { CaptionsManager } from "@/components/CaptionsManager";
import { ChaptersManager } from "@/components/ChaptersManager";
import { EmbedPrivacyManager } from "@/components/EmbedPrivacyManager";
import { PasswordManager } from "@/components/PasswordManager";
import { PrivacyBadge } from "@/components/PrivacyBadge";
import { ThumbnailManager } from "@/components/ThumbnailManager";
import { UploadEstimate } from "@/components/UploadEstimate";
import { LoaderIcon } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { Textarea } from "@/components/ui/Textarea";
import { Toggle } from "@/components/ui/Toggle";
import { TagsInput } from "@/components/TagsInput";
import {
  api,
  errorMessage,
  isSensitiveVideo,
  isUploadCancelled,
  resumableUpload,
  videoThumbnailUrl,
} from "@/lib/api";
import type {
  CommentsPolicy,
  SensitiveFlag,
  Video,
  VideoConfigResponse,
  VideoPrivacy,
} from "@/lib/api";
import { watchPath } from "@/lib/watch-path";
import type { UploadProgress } from "@/lib/api/upload";
import { VIDEO_PRIVACY_CHOICES } from "@/lib/video-privacy";

import { MoveVideoDialog, moveChannels, type MoveChannel } from "./MoveVideoDialog";
import { SensitiveFlagsField } from "./SensitiveFlagsField";
import { SupportTextField } from "./SupportTextField";
import { TransferOwnershipDialog } from "./TransferOwnershipDialog";

import {
  BlockedBadge,
  ROW_ACTION,
  type RowMode,
  StateBadge,
  TaxonomySelect,
  type UploadState,
  replaceErrorMessage,
  scheduleToIso,
  taxonomyFields,
  toLocalInputValue,
} from "./shared";

// VideoRow shows one of the owner's videos with inline edit (title + privacy) and
// a two-step delete confirmation. The server result is the source of truth.
export function VideoRow({
  video,
  config,
  channels,
  onUpdated,
  onDeleted,
  initiallyEditing = false,
  basicOnly = false,
  replaceEnabled = false,
  replaceAccept = "video/*,audio/*",
  canTransfer = false,
  leading,
}: {
  video: Video;
  config: VideoConfigResponse | null;
  /** Channels available for moves, including the current one. */
  channels?: MoveChannel[];
  onUpdated: (v: Video) => void;
  onDeleted: () => void;
  initiallyEditing?: boolean;
  /** Privileged management edits metadata only; owner-only media tools stay hidden. */
  basicOnly?: boolean;
  /** features.video_replace (config-parity W14): shows the Replace video file flow. */
  replaceEnabled?: boolean;
  /** File-picker accept list for the replace flow (extension gate, W10). */
  replaceAccept?: string;
  /** The owner or a staff member may request a transfer. */
  canTransfer?: boolean;
  /** Rendered before the thumbnail in the resting row (the bulk-select checkbox). */
  leading?: ReactNode;
}) {
  const t = useT();
  const { formatDateTime } = useFormat();
  // Bumped when the creator replaces the poster: from then on the row must not
  // trust the list's `thumbnail_version` (the browser holds ?v=<old> for a day).
  const [posterRev, setPosterRev] = useState(0);
  const [mode, setMode] = useState<RowMode>(initiallyEditing ? "edit" : "view");
  const [title, setTitle] = useState(video.title);
  const [description, setDescription] = useState(video.description);
  // Markdown support message (PeerTube "support"); like tags, the authoritative
  // value arrives with the detail fetch (list rows omit it).
  const [support, setSupport] = useState(video.support ?? "");
  const [category, setCategory] = useState(video.category ?? "");
  const [language, setLanguage] = useState(video.language ?? "");
  const [license, setLicense] = useState(video.license ?? "");
  const [tags, setTags] = useState<string[]>(video.tags ?? []);
  // A studio (owned, local) video always carries privacy/state; the fields are
  // optional on the shared Video type only because federated remote cards omit
  // them, so coalesce to a safe default that never actually fires here.
  const [privacy, setPrivacy] = useState<VideoPrivacy>(video.privacy ?? "private");
  // Sensitive-content flag; the authoritative value arrives with the detail
  // fetch (list rows omit it), mirroring how tags are handled.
  const [sensitive, setSensitive] = useState(isSensitiveVideo(video));
  // The paired creator content-warning text (sensitive_reason, ≤280 chars). Like
  // the flag above, the authoritative value arrives with the detail fetch.
  const [sensitiveReason, setSensitiveReason] = useState(video.sensitive_reason ?? "");
  const [sensitiveFlags, setSensitiveFlags] = useState<SensitiveFlag[]>(video.sensitive_flags ?? []);
  // Per-video publish policies (config-parity W9); like tags/sensitive, the
  // authoritative values arrive with the detail fetch (list rows omit them).
  const [commentsPolicy, setCommentsPolicy] = useState<CommentsPolicy>(
    video.comments_policy ?? "enabled",
  );
  const [downloadEnabled, setDownloadEnabled] = useState(video.download_enabled !== false);
  // The number of stored passwords (CORE-17), reported up by PasswordManager
  // while privacy is "password". null = not yet known; used to block a
  // privacy=password save that has no passwords (which the server would 400).
  const [passwordCount, setPasswordCount] = useState<number | null>(null);
  // The schedule as a datetime-local value; the owner list rows carry
  // publish_at once set (per the contract), the detail fetch refreshes it.
  const [publishAt, setPublishAt] = useState(toLocalInputValue(video.publish_at));
  // The channel the video lives on, edited via the Channel select (T20).
  const [channelId, setChannelId] = useState(video.channel_id ?? "");
  const [moving, setMoving] = useState(false);
  const moveTargets = moveChannels(video.channel_id, channels);
  const canMove = moveTargets.length > 1;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [transferring, setTransferring] = useState(false);
  // A draft or processing video cannot be given yet (the server answers 409):
  // its final size, which the recipient's quota is checked against, is unknown.
  const transferable = canTransfer && video.state !== "draft" && video.state !== "processing";
  // The full detail fetched when Edit opens — the only view carrying hls_url/
  // renditions (list rows omit them per the contract), so the streaming-status
  // note can be honest. null until (unless) the detail fetch succeeds.
  const [detail, setDetail] = useState<Video | null>(initiallyEditing ? video : null);

  // The schedule field only exists while the video is not yet published (the
  // backend rejects publish_at on a published video); the detail state wins
  // once fetched.
  const editable = detail ?? video;
  const canSchedule = editable.state !== "published";

  async function save() {
    if (busy || title.trim() === "") return;
    // A password-protected video must have at least one password (the server
    // 400s otherwise, and would leave the video unwatchable). Block the save
    // client-side with a clear message once the count is known to be zero.
    if (privacy === "password" && passwordCount === 0) {
      setError(t("studio.edit.needPassword"));
      return;
    }
    setBusy(true);
    setError(null);
    // Send publish_at only when the (non-published) schedule actually changed —
    // re-sending an untouched past schedule would 422 ("must be in the future"),
    // and the contract has no way to clear a schedule (so empty is omitted).
    const scheduleIso = scheduleToIso(publishAt);
    const scheduleChanged =
      canSchedule &&
      scheduleIso !== undefined &&
      publishAt !== toLocalInputValue(editable.publish_at);
    try {
      const updated = await api.updateVideo(video.id, {
        title: title.trim(),
        description: description.trim(),
        privacy,
        ...taxonomyFields(category, language, license),
        // tags REPLACES the whole set (empty clears), so it is only sent when
        // the detail fetch supplied the real current set to edit from — never
        // from list-row data, which omits tags entirely.
        ...(detail ? { tags } : {}),
        // Same rule for the support text: sent only once the detail supplied the
        // real current value, so a list-row edit can never clear it.
        ...(detail ? { support: support.trim() } : {}),
        // Same rule for the sensitive flag: only sent once the detail supplied
        // the real current value (list rows omit it). The paired content-warning
        // rides with it — cleared (empty string) when the flag is off.
        ...(detail
          ? {
              is_sensitive: sensitive,
              sensitive_reason: sensitive ? sensitiveReason.trim() : "",
              sensitive_flags: sensitive ? sensitiveFlags : [],
            }
          : {}),
        // Same rule for the per-video publish policies (W9).
        ...(detail
          ? {
              comments_policy: commentsPolicy,
              download_enabled: downloadEnabled,
            }
          : {}),
        ...(scheduleChanged ? { publish_at: scheduleIso } : {}),
        // Only a CHANGED choice is a move; a plain edit never names the channel.
        ...(canMove && channelId !== video.channel_id ? { channel_id: channelId } : {}),
      });
      onUpdated(updated);
      setMode("view");
    } catch (err) {
      setError(errorMessage(err, t("studio.edit.error")));
    } finally {
      setBusy(false);
    }
  }

  function cancelEdit() {
    setMode("view");
    setTitle(video.title);
    setDescription(video.description);
    setSupport((detail ?? video).support ?? "");
    setCategory(video.category ?? "");
    setLanguage(video.language ?? "");
    setLicense(video.license ?? "");
    setTags(detail?.tags ?? video.tags ?? []);
    setPrivacy(video.privacy ?? "private");
    setSensitive(isSensitiveVideo(detail ?? video));
    setSensitiveReason((detail ?? video).sensitive_reason ?? "");
    setSensitiveFlags((detail ?? video).sensitive_flags ?? []);
    setCommentsPolicy((detail ?? video).comments_policy ?? "enabled");
    setDownloadEnabled((detail ?? video).download_enabled !== false);
    setPublishAt(toLocalInputValue((detail ?? video).publish_at));
    setChannelId(video.channel_id ?? "");
    setError(null);
  }

  // Open the edit form pre-filled from the full video detail. The "Your videos"
  // list carries card data only (no category/language/license), so fetch the
  // detail to populate those selects; fall back to the list data if it fails.
  async function startEdit() {
    setError(null);
    try {
      const full = await api.getVideo(video.id);
      setDetail(full);
      setTitle(full.title);
      setDescription(full.description);
      setSupport(full.support ?? "");
      setCategory(full.category ?? "");
      setLanguage(full.language ?? "");
      setLicense(full.license ?? "");
      setTags(full.tags ?? []);
      setPrivacy(full.privacy ?? "private");
      setSensitive(isSensitiveVideo(full));
      setSensitiveReason(full.sensitive_reason ?? "");
      setSensitiveFlags(full.sensitive_flags ?? []);
      setCommentsPolicy(full.comments_policy ?? "enabled");
      setDownloadEnabled(full.download_enabled !== false);
      setPublishAt(toLocalInputValue(full.publish_at));
    } catch {
      // Keep the list-derived defaults already in state (and claim nothing
      // about streaming readiness without the detail).
    }
    setMode("edit");
  }

  async function remove() {
    setBusy(true);
    try {
      await api.deleteVideo(video.id);
      onDeleted();
    } catch {
      setBusy(false);
      setMode("view");
    }
  }

  const transferDialog = transferring && transferable ? (
    <TransferOwnershipDialog
      videoId={video.id}
      videoTitle={video.title}
      onClose={() => setTransferring(false)}
    />
  ) : null;

  if (mode === "edit") {
    return (
      <li className="flex flex-col gap-3 px-4 py-4">
        {canMove || transferable ? (
          <div className="flex flex-wrap items-end justify-end gap-3">
            {canMove ? (
              <div className="min-w-0 flex-[1_1_14rem]">
                <Select label={t("studio.edit.channel")} value={channelId} disabled={busy}
                  onChange={(e) => setChannelId(e.target.value)} aria-label={t("studio.edit.channelLabel")}>
                  {moveTargets.map((c) => (
                    <option key={c.id} value={c.id}>{c.display_name || c.handle} (@{c.handle})</option>
                  ))}
                </Select>
              </div>
            ) : null}
            {transferable ? (
              <Button variant="secondary" aria-haspopup="dialog" disabled={busy} onClick={() => setTransferring(true)}>
                {t("studio.transfer.title")}
              </Button>
            ) : null}
          </div>
        ) : null}
        {transferDialog}
        <Input
          label={t("studio.edit.title")}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          aria-label={t("studio.edit.titleLabel")}
          maxLength={200}
        />
        <Textarea
          label={t("studio.edit.description")}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          aria-label={t("studio.edit.descriptionLabel")}
          rows={3}
          maxLength={5000}
          className="resize-y"
        />
        <SupportTextField value={support} onChange={setSupport} ariaLabel={t("studio.edit.supportLabel")} />
        <TaxonomySelect
          label={t("studio.edit.category")}
          ariaLabel={t("studio.edit.categoryLabel")}
          value={category}
          onChange={setCategory}
          options={config?.categories ?? []}
        />
        <TaxonomySelect
          label={t("studio.edit.language")}
          ariaLabel={t("studio.edit.languageLabel")}
          value={language}
          onChange={setLanguage}
          options={config?.languages ?? []}
        />
        <TaxonomySelect
          label={t("studio.edit.license")}
          ariaLabel={t("studio.edit.licenseLabel")}
          value={license}
          onChange={setLicense}
          options={config?.licenses ?? []}
        />
        {/* Tags are editable only when the detail fetch supplied the current
            set (see save()); otherwise the editor would show a false empty. */}
        {detail ? <TagsInput value={tags} onChange={setTags} ariaLabel={t("studio.edit.tagsLabel")} /> : null}
        <Select
          label={t("studio.edit.privacy")}
          value={privacy}
          onChange={(e) => setPrivacy(e.target.value as VideoPrivacy)}
          aria-label={t("studio.edit.privacyLabel")}
        >
          {VIDEO_PRIVACY_CHOICES.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
          <option value="password" disabled={basicOnly && video.privacy !== "password"}>
            {t("studio.edit.passwordProtected")}
          </option>
        </Select>
        {/* Password management (CORE-17) appears when privacy is password; it
            reports its count up so the Save guard can block an empty set. */}
        {!basicOnly && privacy === "password" ? (
          <PasswordManager videoId={video.id} onCountChange={setPasswordCount} />
        ) : null}
        {/* Sensitive flag is editable only once the detail supplied the real
            current value (see save()) — a list row would show a false "off". */}
        {detail ? (
          <div className="flex items-center justify-between gap-4 text-sm">
            <span className="font-medium text-fg">{t("studio.edit.sensitive")}</span>
            <Toggle
              checked={sensitive}
              onChange={setSensitive}
              label={t("studio.edit.sensitiveLabel")}
              disabled={busy}
            />
          </div>
        ) : null}
        {/* Paired content-warning, revealed only while the flag is on; clearing
            it (empty) removes the reason on save. */}
        {detail && sensitive ? (
          <SensitiveFlagsField value={sensitiveFlags} onChange={setSensitiveFlags} disabled={busy} />
        ) : null}
        {detail && sensitive ? (
          <Input
            label={t("studio.edit.warning")}
            value={sensitiveReason}
            onChange={(e) => setSensitiveReason(e.target.value)}
            aria-label={t("studio.edit.warningLabel")}
            placeholder={t("studio.edit.warningPlaceholder")}
            maxLength={280}
            disabled={busy}
          />
        ) : null}
        {/* Per-video publish policies (config-parity W9): same detail-gated
            rule as the sensitive flag. */}
        {detail ? (
          <>
            {/* Three-way since core 0161: "Require approval" holds each new
                comment for you (or an editor) to approve in Studio → Comments. */}
            <Select
              label={t("studio.edit.comments")}
              aria-label={t("studio.edit.commentsLabel")}
              value={commentsPolicy}
              onChange={(e) => setCommentsPolicy(e.target.value as CommentsPolicy)}
              disabled={busy}
            >
              <option value="enabled">{t("studio.edit.commentsOn")}</option>
              <option value="requires_approval">{t("studio.edit.commentsApproval")}</option>
              <option value="disabled">{t("studio.edit.commentsOff")}</option>
            </Select>
            <div className="flex items-center justify-between gap-4 text-sm">
              <span className="font-medium text-fg">{t("studio.edit.downloads")}</span>
              <Toggle
                checked={downloadEnabled}
                onChange={setDownloadEnabled}
                label={t("studio.edit.downloadsLabel")}
                disabled={busy}
              />
            </div>
          </>
        ) : null}
        {canSchedule ? (
          // Scheduling is only editable while the video has not published yet —
          // the backend rejects publish_at on a published video, and a schedule
          // cannot be cleared through the contract (only moved).
          <Input
            label={t("studio.edit.schedule")}
            type="datetime-local"
            value={publishAt}
            onChange={(e) => setPublishAt(e.target.value)}
            aria-label={t("studio.edit.scheduleLabel")}
            hint={t("studio.edit.scheduleHint")}
          />
        ) : null}
        {error ? <p className="text-sm text-danger">{error}</p> : null}
        {detail ? <StreamingStatus video={detail} /> : null}
        {!basicOnly ? (
          <>
            {/* Video file replacement (config-parity W14): feature-gated and
                only offered for a published video — anything else the server
                would refuse with 409 replace_conflict anyway. */}
            {replaceEnabled && editable.state === "published" ? (
              <ReplaceVideoManager
                videoId={video.id}
                accept={replaceAccept}
                onReplaced={onUpdated}
              />
            ) : null}
            <ThumbnailManager
              videoId={video.id}
              hasThumbnail={video.has_thumbnail ?? false}
              hasStoryboard={(detail ?? video).has_storyboard ?? false}
              durationSeconds={(detail ?? video).duration_seconds ?? undefined}
              onChanged={() => setPosterRev((n) => n + 1)}
            />
            <CaptionsManager videoId={video.id} />
            <ChaptersManager
              videoId={video.id}
              durationSeconds={(detail ?? video).duration_seconds ?? undefined}
            />
            <EmbedPrivacyManager videoId={video.id} />
          </>
        ) : null}
        <div className="flex gap-2">
          <Button size="sm" disabled={busy || title.trim() === ""} onClick={() => void save()}>
            {t("studio.edit.save")}
          </Button>
          <Button variant="secondary" size="sm" disabled={busy} onClick={cancelEdit}>
            {t("studio.edit.cancel")}
          </Button>
        </div>
      </li>
    );
  }

  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
      {leading}
      {/* Design row thumbnail: poster when ready, else a plain surface tile; a
          spinner overlays while the backend is still transcoding. */}
      <div className="relative aspect-video w-[92px] shrink-0 overflow-hidden rounded-lg bg-surface-strong sm:w-28">
        {video.has_thumbnail || posterRev > 0 ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={posterRev > 0 ? `${videoThumbnailUrl(video.id)}?_r=${posterRev}` : videoThumbnailUrl(video.id, null, video.thumbnail_version)} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" />
        ) : null}
        {video.state === "processing" ? (
          <span className="absolute inset-0 flex items-center justify-center bg-black/45">
            <LoaderIcon size={18} className="animate-spin text-white" />
          </span>
        ) : null}
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold">
          <Link href={watchPath(video)} className="hover:underline">
            {video.title}
          </Link>
        </p>
        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
          {canMove ? (
            <span className="truncate text-fg-muted">@{moveTargets.find((c) => c.id === video.channel_id)?.handle}</span>
          ) : null}
          <StateBadge state={video.state ?? "draft"} />
          {video.blocked ? <BlockedBadge /> : null}
          {video.privacy === "public" ? (
            <span className="text-fg-muted">{t("studio.privacy.public")}</span>
          ) : (
            <PrivacyBadge privacy={video.privacy ?? "private"} />
          )}
          {video.state === "scheduled" && video.publish_at ? (
            <span className="text-fg-muted tabular-nums">
              {t("studio.row.publishes", { when: formatDateTime(video.publish_at) })}
            </span>
          ) : null}
        </div>
        {video.state === "quarantined" ? (
          <p className="mt-1 text-xs text-warning">
            {t("studio.row.quarantined")}
          </p>
        ) : null}
        {video.blocked ? (
          <p className="mt-1 text-xs text-danger">
            {t("studio.row.blocked")}
            {/* The moderator's reason, creator-facing since the A16 ruling: being
                told only that something was taken down leaves nothing to appeal
                or to fix on the next upload. Absent when they wrote none, and
                the sentence above still stands on its own. */}
            {video.block_reason?.trim() ? (
              <>
                {" "}
                <span className="font-medium">{t("studio.row.reason")}</span> {video.block_reason.trim()}
              </>
            ) : null}
          </p>
        ) : null}
      </div>
      {mode === "confirm-delete" ? (
        <div className="flex w-full flex-wrap items-center justify-end gap-1 text-sm lg:w-auto [&>button]:min-h-11">
          <span className="text-[13px] text-fg-muted">{t("studio.row.deleteAsk")}</span>
          <button
            type="button"
            disabled={busy}
            onClick={() => void remove()}
            className={`${ROW_ACTION} text-danger hover:bg-danger-surface`}
          >
            {t("studio.row.confirm")}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => setMode("view")}
            className={`${ROW_ACTION} text-fg-muted hover:bg-surface-strong hover:text-fg`}
          >
            {t("studio.row.cancel")}
          </button>
        </div>
      ) : (
        <div className="flex w-full flex-wrap items-center justify-end gap-1 text-sm lg:w-auto [&>button]:min-h-11">
          <button
            type="button"
            onClick={() => void startEdit()}
            className={`${ROW_ACTION} text-fg-muted hover:bg-surface-strong hover:text-fg`}
          >
            {t("studio.row.edit")}
          </button>
          {canMove ? (
            <button
              type="button"
              title={t("studio.move.title")}
              aria-haspopup="dialog"
              onClick={() => setMoving(true)}
              className={`${ROW_ACTION} text-fg-muted hover:bg-surface-strong hover:text-fg`}
            >
              {t("studio.row.move")}
            </button>
          ) : null}
          {transferable ? (
            <button
              type="button"
              title={t("studio.transfer.title")}
              aria-haspopup="dialog"
              onClick={() => setTransferring(true)}
              className={`${ROW_ACTION} text-fg-muted hover:bg-surface-strong hover:text-fg`}
            >
              {t("studio.row.transfer")}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => setMode("confirm-delete")}
            className={`${ROW_ACTION} text-fg-muted hover:bg-danger-surface hover:text-danger`}
          >
            {t("studio.row.delete")}
          </button>
        </div>
      )}
      {transferDialog}
      {moving ? (
        <MoveVideoDialog
          video={video}
          channels={moveTargets}
          onMoved={(updated) => {
            setChannelId(updated.channel_id ?? "");
            onUpdated(updated);
          }}
          onClose={() => setMoving(false)}
        />
      ) : null}
    </li>
  );
}

// ReplaceVideoManager is the edit-surface "Replace video file" flow
// (config-parity W14, feature-gated by features.video_replace): pick a new
// source, upload it through the resumable replace-session machinery with
// chunk-accurate progress, and hand the still-published video back to the row.
// Viewers keep watching the current version until the replacement finishes
// processing — the note says so honestly.
// Exported for tests (the W14 replace-flow coverage renders it directly).
export function ReplaceVideoManager({
  videoId,
  accept,
  onReplaced,
}: {
  videoId: string;
  accept: string;
  onReplaced: (v: Video) => void;
}) {
  const t = useT();
  const fileRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [state, setState] = useState<UploadState>("idle");
  const [transfer, setTransfer] = useState<UploadProgress | null>(null);
  const progress = transfer?.percent ?? 0;
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const sessionIdRef = useRef<string | null>(null);

  function onPicked() {
    setError(null);
    if (state === "done") setState("idle");
    const file = fileRef.current?.files?.[0];
    setFileName(file ? file.name : null);
  }

  async function replace() {
    const file = fileRef.current?.files?.[0];
    if (!file || state === "uploading") return;
    const controller = new AbortController();
    abortRef.current = controller;
    sessionIdRef.current = null;
    setState("uploading");
    setTransfer(null);
    setError(null);
    try {
      const res = await resumableUpload(videoId, file, {
        mode: "replace",
        onProgress: setTransfer,
        signal: controller.signal,
        onSessionOpened: (id) => {
          sessionIdRef.current = id;
        },
      });
      setState("done");
      setFileName(null);
      if (fileRef.current) fileRef.current.value = "";
      onReplaced(res.video);
    } catch (err) {
      if (isUploadCancelled(err)) {
        // Cancel drops the replace session (and its chunks); the video keeps
        // its current source untouched.
        if (sessionIdRef.current)
          void api.cancelUploadSession(sessionIdRef.current).catch(() => {});
        setState("cancelled");
        return;
      }
      setError(replaceErrorMessage(err, t));
      setState("error");
    } finally {
      abortRef.current = null;
    }
  }

  return (
    <div className="flex flex-col gap-2 rounded-xl border border-border-subtle p-3 text-sm">
      <span className="font-medium text-fg">{t("studio.replace.title")}</span>
      <p className="text-xs text-fg-muted">
        {t("studio.replace.help")}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={fileRef}
          type="file"
          accept={accept}
          aria-label={t("studio.replace.fileLabel")}
          onChange={onPicked}
          disabled={state === "uploading"}
          className="min-w-0 flex-1 text-xs text-fg-muted file:mr-2 file:rounded-lg file:border-0 file:bg-surface-strong file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-fg"
        />
        {state === "uploading" ? (
          <Button
            variant="secondary"
            size="sm"
            aria-label={t("studio.replace.cancelLabel")}
            onClick={() => abortRef.current?.abort()}
          >
            {t("studio.replace.cancel")}
          </Button>
        ) : (
          <Button
            size="sm"
            disabled={fileName === null}
            onClick={() => void replace()}
            aria-label={t("studio.replace.uploadLabel")}
          >
            {t("studio.replace.submit")}
          </Button>
        )}
      </div>
      {state === "uploading" ? (
        <div className="flex items-center gap-2">
          <div
            role="progressbar"
            aria-label={t("studio.replace.progressLabel")}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress}
            className="h-1.5 min-w-24 flex-1 overflow-hidden rounded-full bg-surface-strong"
          >
            <div
              className="h-full rounded-full bg-fg transition-[width] duration-300"
              style={{ width: `${progress}%` }}
            />
          </div>
          <span aria-hidden="true" className="text-xs font-semibold tabular-nums text-fg-muted">
            {progress}%
          </span>
        </div>
      ) : null}
      {state === "uploading" ? <UploadEstimate progress={transfer} /> : null}
      {state === "done" ? (
        <p role="status" className="text-xs text-success">
          {t("studio.replace.done")}
        </p>
      ) : null}
      {state === "error" && error ? <p className="text-xs text-danger">{error}</p> : null}
    </div>
  );
}

// StreamingStatus is the honest transcoding note on the edit surface. The
// contract exposes exactly one signal: the DETAIL response carries hls_url (+
// renditions) once the transcoded HLS ladder is ready, and omits it while
// transcoding is pending, failed, or disabled on the instance — there is no
// queue/progress state to show, and list rows omit the field entirely (which is
// why this lives here, where the detail is already fetched, and not as an
// N+1-fetch row badge). Only published videos are annotated: a draft has no
// file and processing/failed already have their own badges.
function StreamingStatus({ video }: { video: Video }) {
  const t = useT();

  if (video.state !== "published") return null;
  if (video.hls_url) {
    const heights = (video.renditions ?? []).map((r) => `${r.height}p`).join(", ");
    return (
      <p className="text-xs text-fg-muted">{t("studio.stream.ready", { heights: heights ? `: ${heights}` : "" })}</p>
    );
  }
  return (
    <p className="text-xs text-fg-muted">
      {t("studio.stream.notReady")}
    </p>
  );
}
