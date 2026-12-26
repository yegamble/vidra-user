"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { createPortal } from "react-dom";

import { useT } from "@/components/I18nProvider";
import { PeoplePicker } from "@/components/messaging/PeoplePicker";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { Textarea } from "@/components/ui/Textarea";
import { useToast } from "@/components/ui/Toast";
import { ApiError, api, errorMessage } from "@/lib/api";
import type { Conversation } from "@/lib/api";
import { useE2EEAvailable } from "@/lib/e2ee/availability";
import { discardEncryptedDraft, draftSnapshot, prepareEncryptedDraft, readEncryptedDraft, stashEncryptedDraft } from "@/lib/e2ee/drafts";
import { DISAPPEARING_OPTIONS, expiresInSeconds, type DisappearingOption } from "@/lib/e2ee/envelope";
import { prepareDevice } from "@/lib/e2ee/prepare";
import { captureE2EESession } from "@/lib/e2ee/session";
import { sendEncrypted } from "@/lib/e2ee/send";
import { groupErrorMessage } from "@/lib/messaging/groups";
import { resolvePersonId, type Person } from "@/lib/messaging/people";

// The backend caps a message body at 5000 chars (SendMessageRequest.body).
const MAX_MESSAGE_LEN = 5000;
// ...and a group's name at 80 (StartConversationRequest.title).
const MAX_GROUP_NAME_LEN = 80;

// NewMessageButton is the "start a fresh conversation" entry point in the
// conversation rail (/messages). Unlike MessageButton (which already knows a
// user's id from a comment), here the viewer types the recipient's *username*:
// the composer resolves it server-side by starting the conversation, sends the
// first message, then routes to the thread. There is one Send button whether or
// not the message is encrypted; an encrypted message the other person cannot
// receive yet is kept as that thread's draft instead. The visible action can also
// label an empty-state CTA; its dialog is portaled clear of the split pane's clipping.
//
// Naming a second person makes it a GROUP: a name field appears, the encrypted
// option is withdrawn (groups are plaintext only), and Send creates a new group
// — always a new one, the same people may have several — then writes in it.
// `meId` keeps the reader out of their own suggestions.
export function NewMessageButton({ label = "New message", meId }: { label?: string; meId?: string }) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button
        onClick={() => setOpen(true)}
        className="shrink-0"
      >
        {label}
      </Button>
      {open ? createPortal(<ComposeDialog meId={meId} onClose={() => setOpen(false)} />, document.body) : null}
    </>
  );
}

function ComposeDialog({ meId, onClose }: { meId?: string; onClose: () => void }) {
  const router = useRouter();
  const t = useT();
  const { toast } = useToast();
  const e2eeAvailable = useE2EEAvailable(true);
  const [username, setUsername] = useState("");
  const [body, setBody] = useState("");
  const [people, setPeople] = useState<Person[]>([]);
  const [title, setTitle] = useState("");
  // A group already made by a Send whose first message then failed. Sending
  // again writes to it; asking the server again would make a second group.
  const [made, setMade] = useState<Conversation | null>(null);
  const [wantsEncrypted, setEncrypted] = useState(false);
  const [timer, setTimer] = useState<DisappearingOption>("off");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Everyone named: the chips, plus a username still sitting in the field
  // (unless it only repeats a chip).
  const typed = username.trim();
  const recipients =
    typed && !people.some(p => p.username.toLowerCase() === typed.toLowerCase()) ? [...people, { username: typed }] : people;
  const group = recipients.length > 1;
  const encrypted = wantsEncrypted && !group;
  const canSend = recipients.length > 0 && body.trim() !== "" && !busy;

  // Two or more people: resolve each to an id, make the group, write in it.
  async function sendToGroup() {
    let conv = made;
    if (!conv) {
      const ids: string[] = [];
      for (const person of recipients) {
        try {
          ids.push(await resolvePersonId(person));
        } catch (err) {
          const status = err instanceof ApiError ? err.status : 0;
          if (status === 422) continue; // the sender's own username: the server leaves them out as well
          const vars = { username: person.username };
          return setError(
            status === 404 ? t("messaging.compose.unknownUser", vars)
            : status === 403 ? t("messaging.compose.cannotMessageUser", vars)
            : errorMessage(err, "Could not start the conversation."),
          );
        }
      }
      try {
        // Two names for one account leave a pair, and a pair takes no title (422).
        const others = [...new Set(ids)];
        conv = await api.startConversation({ recipientIds: others, title: (others.length > 1 && title.trim()) || undefined });
      } catch (err) {
        return setError(groupErrorMessage(err, t, {
          403: "messaging.compose.groupBlocked",
          404: "messaging.compose.groupUnknown",
          422: "messaging.compose.groupInvalid",
        }));
      }
      setMade(conv);
    }
    try {
      await api.sendMessage(conv.id, body.trim());
    } catch {
      return setError(t("messaging.compose.groupNotSent"));
    }
    onClose();
    router.push(`/messages/${conv.id}`);
  }

  async function submit() {
    if (!canSend) return;
    setBusy(true);
    setError(null);
    if (group || made) {
      await sendToGroup();
      setBusy(false);
      return;
    }
    let started = false;
    try {
      const session = encrypted ? captureE2EESession() : null;
      const conv = await api.startConversation({
        recipientUsername: recipients[0].username,
        ...(encrypted ? { encrypted: true } : {}),
      });
      started = true;
      if (session) {
        session.assertCurrent();
        if (!conv.encrypted || !conv.other_user_id) throw new Error("Could not open an encrypted conversation.");
        await prepareEncryptedDraft(conv.id);
        session.assertCurrent();
        const draft = draftSnapshot(conv.id);
        // The dialog's timer wins; otherwise a draft of this same text keeps the
        // timer it was given in the thread.
        const chosen = timer !== "off" ? timer : draft?.body === body ? draft.timer : "off";
        try {
          await prepareDevice();
          session.assertCurrent();
          const result = await sendEncrypted(conv.id, conv.other_user_id, session.userId, body.trim(), expiresInSeconds(chosen));
          session.assertCurrent();
          if (draft?.body === body && draftSnapshot(conv.id) === draft) discardEncryptedDraft(conv.id);
          if (result.partial) toast({ message: `Encrypted for ${result.partial.reached} of ${result.partial.total} devices.`, durationMs: 0 });
          if (!result.saved) toast({ message: "Sent, but this device could not save a copy.", durationMs: 0 });
        } catch (err) {
          if (!(err instanceof Error && err.name === "PeerNotReadyError")) throw err;
          session.assertCurrent();
          // Nothing can be delivered until the other person has a device. Keep
          // the message as that thread's draft, where the composer says why.
          const previous = readEncryptedDraft(conv.id);
          if (previous && previous !== body) {
            setError("They haven't set up secure messaging yet, and that conversation already holds a different draft. Open it to send or clear that one first.");
            setBusy(false);
            return;
          }
          stashEncryptedDraft(conv.id, body, chosen, true);
        }
        onClose();
        router.push(
          `/messages/${conv.id}?to=${encodeURIComponent(conv.other_user_id)}`,
        );
        return;
      }
      await api.sendMessage(conv.id, body.trim());
      // Close before navigating: the dialog lives in the persistent conversation
      // rail (it does not unmount on route change), so it must dismiss itself.
      onClose();
      router.push(`/messages/${conv.id}`);
    } catch (err) {
      // Honest, backend-driven states: an unknown/inactive username is a 404, a
      // block either way is a 403, and messaging yourself is a 422 (our request
      // always carries exactly recipient_username, so a 422 can only be self).
      if (started && encrypted) {
        setError(errorMessage(err, "Could not send your encrypted message."));
      } else if (err instanceof ApiError && err.status === 404) {
        setError("No user found with that username.");
      } else if (err instanceof ApiError && err.status === 403) {
        setError("You can't message this user.");
      } else if (err instanceof ApiError && err.status === 422) {
        setError("You can't message yourself.");
      } else {
        setError(errorMessage(err, "Could not start the conversation."));
      }
      setBusy(false);
    }
  }

  return (
    <Modal title="New message" onClose={() => { if (!busy) onClose(); }} hideClose={busy}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <PeoplePicker
          label="Username"
          placeholder="Who do you want to message?"
          hint={group ? undefined : t("messaging.compose.groupHint")}
          text={username}
          onText={(next) => {
            setUsername(next);
            if (error && !made) setError(null);
          }}
          people={people}
          onAdd={(person) => setPeople((chosen) =>
            chosen.some(p => (p.id && p.id === person.id) || p.username.toLowerCase() === person.username.toLowerCase())
              ? chosen
              : [...chosen, person])}
          onRemove={(person) => setPeople(chosen => chosen.filter(p => p !== person))}
          exclude={meId ? [meId] : []}
          disabled={busy || made !== null}
          error={error ?? undefined}
        />
        {group ? (
          <Input
            label={t("messaging.compose.groupName")}
            maxLength={MAX_GROUP_NAME_LEN}
            value={title}
            disabled={busy || made !== null}
            onChange={(e) => setTitle(e.target.value)}
          />
        ) : null}
        <Textarea
          label="Message"
          placeholder="Write a message"
          rows={4}
          maxLength={MAX_MESSAGE_LEN}
          value={body}
          disabled={busy}
          onChange={(e) => setBody(e.target.value)}
        />
        {e2eeAvailable === true ? (
          <div className="rounded-xl border border-border bg-surface-muted px-3 py-2.5">
            <Checkbox
              label="End-to-end encrypted"
              checked={encrypted}
              disabled={busy || group}
              onChange={(e) => setEncrypted(e.target.checked)}
            />
            {group ? (
              <p className="mt-1 pl-6 text-footnote text-fg-muted">{t("messaging.compose.groupNotEncrypted")}</p>
            ) : null}
            {encrypted ? (
              <div className="mt-2 pl-6">
                <Select
                  label="Disappearing messages"
                  value={timer}
                  disabled={busy}
                  onChange={(e) => setTimer(e.target.value as DisappearingOption)}
                >
                  {DISAPPEARING_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </Select>
              </div>
            ) : null}
          </div>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" size="sm" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={!canSend}>
            {busy ? "Sending…" : "Send"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
