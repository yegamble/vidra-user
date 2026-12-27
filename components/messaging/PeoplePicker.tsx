"use client";

import { useEffect, useId, useState } from "react";

import { useT } from "@/components/I18nProvider";
import { CloseIcon } from "@/components/icons";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { api, userAvatarUrl } from "@/lib/api";
import type { AccountSearchResult } from "@/lib/api";
import { personName, type Person } from "@/lib/messaging/people";
import { useDebouncedValue } from "@/lib/use-debounced-value";

// PeoplePicker names people for a conversation: type part of a name to choose
// from matching accounts, or a whole username and Add (or a comma) — search
// lists public profiles only, so an exact username must stay enough. Those
// already chosen show as removable chips. The text is the caller's state, so a
// username still sitting in the field can count as a person when a form is sent.
export function PeoplePicker({
  label,
  placeholder,
  hint,
  text,
  onText,
  people = [],
  onAdd,
  onRemove,
  exclude = [],
  disabled = false,
  error,
}: {
  label: string;
  placeholder?: string;
  hint?: string;
  text: string;
  onText: (next: string) => void;
  people?: Person[];
  onAdd: (person: Person) => void;
  onRemove?: (person: Person) => void;
  /** Account ids never suggested: the reader, a group's current members. */
  exclude?: string[];
  disabled?: boolean;
  error?: string;
}) {
  const t = useT();
  const inputId = useId();
  const typed = text.trim().replace(/^@/, "");
  const query = useDebouncedValue(typed, 250);
  const [found, setFound] = useState<{ query: string; accounts: AccountSearchResult[] }>({ query: "", accounts: [] });

  // Suggestions are a convenience on top of typing a username: a failed or
  // slow search shows none, and says nothing.
  useEffect(() => {
    if (query.length < 2) return;
    const controller = new AbortController();
    api
      .searchAccounts(query, { limit: 5 }, controller.signal)
      .then((res) => { if (!controller.signal.aborted) setFound({ query, accounts: res.accounts }); })
      .catch(() => {});
    return () => controller.abort();
  }, [query]);

  const taken = new Set([...exclude, ...people.map(p => p.id)]);
  const suggestions = found.query === typed ? found.accounts.filter(a => !taken.has(a.id)) : [];
  // The control just used (a suggestion, Add) is about to go: keep focus in the field.
  const add = (person: Person) => { onAdd(person); onText(""); document.getElementById(inputId)?.focus(); };

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={inputId} className="text-sm font-medium text-fg">{label}</label>
      {people.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5">
          {people.map((p) => (
            <li key={p.id ?? p.username} className="inline-flex max-w-full items-center rounded-full bg-surface-muted pl-3 text-[13px] font-medium text-fg">
              <span className="truncate">{personName(p)}</span>
              <button
                type="button"
                disabled={disabled}
                aria-label={t("messaging.people.remove", { name: personName(p) })}
                onClick={() => onRemove?.(p)}
                className="focus-ring inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-fg-muted transition-colors hover:text-fg disabled:opacity-60 sm:h-8 sm:w-8"
              >
                <CloseIcon size={14} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <Input
            id={inputId}
            placeholder={placeholder}
            hint={hint}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            value={text}
            disabled={disabled}
            error={error}
            onChange={(e) => onText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "," || !typed) return;
              e.preventDefault();
              add({ username: typed });
            }}
          />
        </div>
        {typed ? (
          <Button variant="secondary" disabled={disabled} onClick={() => add({ username: typed })}>
            {t("messaging.people.add")}
          </Button>
        ) : null}
      </div>
      {suggestions.length > 0 ? (
        <ul aria-label={t("messaging.people.matches")} className="flex flex-col">
          {suggestions.map((a) => (
            <li key={a.id}>
              <button
                type="button"
                disabled={disabled}
                onClick={() => add({ id: a.id, username: a.username, name: a.display_name || undefined, hasAvatar: a.has_avatar === true })}
                className="focus-ring flex min-h-11 w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left transition-colors hover:bg-surface-muted"
              >
                <Avatar src={a.has_avatar ? userAvatarUrl(a.id) : null} name={a.display_name || a.username} className="h-8 w-8 text-sm" />
                <span className="truncate text-sm font-medium text-fg">{a.display_name || a.username}</span>{" "}
                <span className="truncate text-footnote text-fg-muted">@{a.username}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
