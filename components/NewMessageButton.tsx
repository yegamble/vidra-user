"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { createPortal } from "react-dom";

import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { Textarea } from "@/components/ui/Textarea";
import { useToast } from "@/components/ui/Toast";
import { ApiError, api, errorMessage } from "@/lib/api";
import { useE2EEAvailable } from "@/lib/e2ee/availability";
import { discardEncryptedDraft, draftSnapshot, prepareEncryptedDraft, readEncryptedDraft, stashEncryptedDraft } from "@/lib/e2ee/drafts";
import { DISAPPEARING_OPTIONS, expiresInSeconds, type DisappearingOption } from "@/lib/e2ee/envelope";
import { prepareDevice } from "@/lib/e2ee/prepare";
import { captureE2EESession } from "@/lib/e2ee/session";
import { sendEncrypted } from "@/lib/e2ee/send";

// The backend caps a message body at 5000 chars (SendMessageRequest.body).
const MAX_MESSAGE_LEN = 5000;

// NewMessageButton is the "start a fresh conversation" entry point in the
// conversation rail (/messages). Unlike MessageButton (which already knows a
// user's id from a comment), here the viewer types the recipient's *username*:
// the composer resolves it server-side by starting the conversation, sends the
// first message, then routes to the thread. There is one Send button whether or
// not the message is encrypted; an encrypted message the other person cannot
// receive yet is kept as that thread's draft instead. The visible action can also
// label an empty-state CTA; its dialog is portaled clear of the split pane's clipping.
export function NewMessageButton({ label = "New message" }: { label?: string }) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button
        onClick={() => setOpen(true)}
        className="shrink-0"
      >
        {label}
      </Button>
      {open ? createPortal(<ComposeDialog onClose={() => setOpen(false)} />, document.body) : null}
    </>
  );
}

function ComposeDialog({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const { toast } = useToast();
  const e2eeAvailable = useE2EEAvailable(true);
  const [username, setUsername] = useState("");
  const [body, setBody] = useState("");
  const [encrypted, setEncrypted] = useState(false);
  const [timer, setTimer] = useState<DisappearingOption>("off");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canSend = username.trim() !== "" && body.trim() !== "" && !busy;

  async function submit() {
    if (!canSend) return;
    setBusy(true);
    setError(null);
    let started = false;
    try {
      const session = encrypted ? captureE2EESession() : null;
      const conv = await api.startConversation({
        recipientUsername: username.trim(),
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
        <Input
          label="Username"
          placeholder="Who do you want to message?"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          value={username}
          disabled={busy}
          onChange={(e) => {
            setUsername(e.target.value);
            if (error) setError(null);
          }}
          error={error ?? undefined}
        />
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
              disabled={busy}
              onChange={(e) => setEncrypted(e.target.checked)}
            />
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
