"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { useT } from "@/components/I18nProvider";
import { PeoplePicker } from "@/components/messaging/PeoplePicker";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { Toggle } from "@/components/ui/Toggle";
import { ApiError, api, userAvatarUrl } from "@/lib/api";
import type { ConversationSummary } from "@/lib/api";
import { groupErrorMessage, memberName } from "@/lib/messaging/groups";
import { personName, type Person } from "@/lib/messaging/people";

// GroupInfo is a group thread's details, opened from its header: who is in it
// (the owner and the reader marked), Add people for any member, Remove on each
// other member for the owner alone, the reader's own mute switch, and Leave
// behind a confirmation — leaving cannot be undone by the others. Someone added
// can read everything written before, so the person adding them is told that,
// by name, before anything is sent. Every change is reported through `onChange`
// (null once the reader is out) so the thread header and the inbox row follow
// without a reload. A sheet on phones, a dialog from sm up. The views are
// keyed apart so each mounts as its own dialog and takes focus when it opens.
export function GroupInfo({
  conversation,
  meId,
  onChange,
  onClose,
}: {
  conversation: ConversationSummary;
  meId: string;
  /** The group as it now is, or null once the reader is no longer in it. */
  onChange: (next: ConversationSummary | null) => void;
  onClose: () => void;
}) {
  const t = useT();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmingLeave, setConfirmingLeave] = useState(false);
  const [adding, setAdding] = useState(false);
  const [typed, setTyped] = useState("");
  const [candidate, setCandidate] = useState<Person | null>(null);
  const [sheet] = useState(() => typeof window !== "undefined" && window.matchMedia?.("(max-width: 639px)").matches === true);
  const { id } = conversation;
  const members = conversation.members ?? [];
  const isOwner = conversation.owner_id === meId;
  const changeRef = useRef(onChange);
  useEffect(() => { changeRef.current = onChange; });

  // The inbox row this opened with can be minutes old, and other members add
  // and leave. Ask once for who is in the group now; a failure keeps the row.
  const refetchRef = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    refetchRef.current = controller;
    api
      .getConversation(id, controller.signal)
      .then((fresh) => { if (!controller.signal.aborted) changeRef.current(fresh); })
      .catch((err: unknown) => {
        if (!controller.signal.aborted && err instanceof ApiError && err.status === 404) changeRef.current(null);
      });
    return () => controller.abort();
  }, [id]);

  // One action at a time; a failure is said in a sentence and changes nothing.
  async function run(action: () => Promise<void>, done: () => void, byStatus?: Parameters<typeof groupErrorMessage>[2]) {
    if (busy) return;
    // An answer still on its way describes the group before this change.
    refetchRef.current?.abort();
    setBusy(true);
    setError(null);
    try {
      await action();
      done();
    } catch (err) {
      setError(groupErrorMessage(err, t, byStatus));
    } finally {
      setBusy(false);
    }
  }
  // A 404 on a removal has two meanings that core gives one code: the person
  // is not in the group (they had already left, and this list is behind), or
  // the group is gone for the reader. Asking for the group says which. If it
  // answers, its members are the truth and nothing went wrong; if it is not
  // found either, that is what gets said.
  const remove = (userId: string) => {
    let fresh: ConversationSummary | null = null;
    return run(
      async () => {
        try {
          await api.removeConversationMember(id, userId);
        } catch (err) {
          if (!(err instanceof ApiError) || err.status !== 404) throw err;
          fresh = await api.getConversation(id);
        }
      },
      () => onChange(fresh ?? { ...conversation, members: members.filter(m => m.user_id !== userId) }),
      { 403: "messaging.group.error.notOwner" },
    );
  };
  const mute = (muted: boolean) => run(() => api.muteConversation(id, muted), () => onChange({ ...conversation, muted }));
  const leave = () => run(
    () => api.removeConversationMember(id, meId),
    () => { onChange(null); onClose(); router.push("/messages"); },
  );
  const add = (person: Person) => run(
    () => api.addConversationMember(id, person.id ? { userId: person.id } : { username: person.username }).then(onChange),
    () => { setCandidate(null); setAdding(false); },
    {
      403: "messaging.group.error.blocked",
      404: "messaging.group.error.unknown",
      409: "messaging.group.error.left",
      422: "messaging.group.error.full",
    },
  );
  const alert = error ? <p role="alert" className="text-sm text-danger">{error}</p> : null;
  const close = () => { if (!busy) onClose(); };

  if (confirmingLeave) {
    return (
      <Modal key="leave" title={t("messaging.group.leaveTitle")} onClose={close} hideClose variant={sheet ? "sheet" : "dialog"}>
        <div className="flex flex-col gap-3">
          <p className="text-sm text-fg-muted">{t("messaging.group.leaveBody")}</p>
          {alert}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => { setError(null); setConfirmingLeave(false); }}>
              {t("common.cancel")}
            </Button>
            <Button variant="danger" size="sm" disabled={busy} onClick={() => void leave()}>
              {t("messaging.group.leave")}
            </Button>
          </div>
        </div>
      </Modal>
    );
  }

  if (adding) {
    return (
      <Modal key={candidate ? "confirm" : "add"} title={t("messaging.group.add")} onClose={close} variant={sheet ? "sheet" : "dialog"}>
        <div className="flex flex-col gap-3">
          {candidate ? (
            <p className="text-sm text-fg">{t("messaging.group.addWarning", { name: personName(candidate) })}</p>
          ) : (
            <PeoplePicker
              label={t("messaging.people.label")}
              placeholder={t("messaging.people.placeholder")}
              text={typed}
              onText={setTyped}
              onAdd={(person) => { setError(null); setCandidate(person); }}
              exclude={members.map(m => m.user_id)}
            />
          )}
          {alert}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() => { setError(null); if (candidate) setCandidate(null); else setAdding(false); }}
            >
              {t("common.cancel")}
            </Button>
            {candidate ? (
              <Button size="sm" disabled={busy} onClick={() => void add(candidate)}>
                {t("messaging.people.add")}
              </Button>
            ) : null}
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal key="info" title={t("messaging.group.info")} onClose={close} variant={sheet ? "sheet" : "dialog"} className="max-h-[85vh] overflow-y-auto">
      <div className="flex flex-col gap-4">
        <p className="text-footnote text-fg-muted">{t("messaging.group.memberCount", { count: members.length })}</p>
        <ul className="-mt-2 flex flex-col">
          {members.map((m) => (
            <li key={m.user_id} className="flex min-h-11 items-center gap-3 py-1.5">
              <Avatar src={m.has_avatar ? userAvatarUrl(m.user_id) : null} name={memberName(m)} className="h-9 w-9 text-sm" />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-subhead font-medium text-fg">{memberName(m)}</span>
                <span className="truncate text-footnote text-fg-muted">
                  @{m.username}
                  {m.user_id === conversation.owner_id ? <> · <span>{t("messaging.group.owner")}</span></> : null}
                  {m.user_id === meId ? <> · <span>{t("messaging.group.you")}</span></> : null}
                </span>
              </span>
              {isOwner && m.user_id !== meId ? (
                <Button
                  variant="danger-outline"
                  size="sm"
                  disabled={busy}
                  aria-label={t("messaging.group.removeNamed", { name: memberName(m) })}
                  onClick={() => void remove(m.user_id)}
                >
                  {t("messaging.group.remove")}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
        <Button variant="secondary" size="sm" className="self-start" disabled={busy} onClick={() => { setError(null); setAdding(true); }}>
          {t("messaging.group.add")}
        </Button>
        <div className="flex items-center justify-between gap-3 border-t border-border-subtle pt-4">
          <span className="flex min-w-0 flex-col">
            <span className="text-subhead font-medium text-fg">{t("messaging.group.mute")}</span>
            <span className="text-footnote text-fg-muted">{t("messaging.group.muteHint")}</span>
          </span>
          <Toggle label={t("messaging.group.mute")} checked={conversation.muted === true} disabled={busy} onChange={(next) => void mute(next)} />
        </div>
        {alert}
        <Button variant="danger-outline" size="sm" className="self-start" disabled={busy} onClick={() => { setError(null); setConfirmingLeave(true); }}>
          {t("messaging.group.leave")}
        </Button>
      </div>
    </Modal>
  );
}
