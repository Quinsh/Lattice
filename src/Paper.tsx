import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Archive, ChevronLeft, ChevronRight, X } from "lucide-react";
import type { Reading } from "./readerHistory";
import { searchQuery } from "./searchText";
import { DraftBackup, type RecoveredDraft } from "./drafts";
import type { AtomicNote, WorkspaceLayoutFile } from "./engine/types";
import type { LinkIndex } from "./linkCompletion";
import { useLinkCompletion } from "./useLinkCompletion";
import { authoredText, editorText } from "./lineEndings";
import { textRange } from "./textRange";
import { firstTask, footerTask, toggleTask } from "./markdownTasks";
import NotePreview from "./NotePreview";
import { applyEdit, emphasis, listReturn } from "./writing";
import "./paper.css";

type Props = {
  spaceName: string;
  markdown: string;
  isNew: boolean;
  isPinned?: boolean;
  onUnpin?: () => void;
  onArchive?: () => void;
  dir: string;
  folderIdentity?: string;
  recovery?: RecoveredDraft;
  links: LinkIndex;
  notes: readonly AtomicNote[];
  layout: WorkspaceLayoutFile;
  reading: Reading;
  navigate: (id: string, scroll: number) => void;
  back?: (scroll: number) => void;
  forward?: (scroll: number) => void;
  save: (body: string) => Promise<void>;
  saveCopy: (body: string) => Promise<void>;
  close: (destination: "" | "search") => void;
};

type Action = () => void;
type Selection = {
  start: number; end: number; direction: "forward" | "backward" | "none"; top: number;
};

function revealMatch(field: HTMLTextAreaElement, query: string, renderedStart?: number) {
  const from = renderedStart ?? 0;
  const hit = textRange(field.value.slice(from), query);
  // For a phrase interrupted by markup, leave a caret at the first word.
  // Selecting half a formatting delimiter would damage the Markdown on type.
  if (!hit && renderedStart === undefined) return;
  const exact = hit && (renderedStart === undefined || hit.start === 0);
  const start = exact ? from + hit.start : from;
  const end = exact ? from + hit.end : from;
  field.setSelectionRange(start, end);
  if (field.scrollHeight <= field.clientHeight) return;
  // Textareas don't expose selection geometry. Measure the wrapped prefix
  // in a temporary copy without touching the editor's value or undo stack.
  const probe = field.cloneNode(false) as HTMLTextAreaElement;
  Object.assign(probe.style, {
    position: "absolute", visibility: "hidden", overflow: "hidden",
    width: field.clientWidth + "px", height: "0",
  });
  probe.value = field.value.slice(0, end);
  field.after(probe);
  const style = getComputedStyle(probe);
  const center = probe.scrollHeight - parseFloat(style.paddingBottom) - parseFloat(style.lineHeight) / 2;
  probe.remove();
  field.scrollTop = center - field.clientHeight / 2;
}

export default function Paper({
  spaceName, markdown, isNew, isPinned, onUnpin, onArchive,
  dir, folderIdentity, recovery, links, notes, layout, reading, navigate, back, forward, save, saveCopy, close,
}: Props) {
  const noteId = reading.id;
  // Paper is keyed by note ID. Keep one recovery record through all its
  // in-place saves, even when a new capture becomes a saved document.
  const [backup] = useState(() => recovery?.backup ??
    new DraftBackup(dir, noteId, isNew ? undefined : markdown, folderIdentity));
  const [write, setWrite] = useState(isNew || !!recovery);
  const [draft, setDraft] = useState(recovery?.text ?? markdown);
  const latest = useRef(draft);
  const queued = useRef<{ text: string; then?: Action } | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [backupFailed, setBackupFailed] = useState(false);
  useLayoutEffect(() => backup.watch(() => latest.current, setBackupFailed), [backup]);
  const [destination, setDestination] = useState("");
  const [opening, setOpening] = useState(false);
  const [linkError, setLinkError] = useState("");
  const paper = useRef<HTMLDialogElement>(null);
  const discard = useRef<HTMLDialogElement>(null);
  const external = useRef<HTMLDialogElement>(null);
  const staleBackup = useRef<HTMLDialogElement>(null);
  const leave = useRef<Action>(() => close(""));
  const field = useRef<HTMLTextAreaElement>(null);
  const completion = useLinkCompletion(field, notes, layout, noteId, links);
  const mode = useRef<HTMLButtonElement>(null);
  const selection = useRef<Selection | null>(null);
  const previewChecks = useRef<{ at: number; insert: string }[]>([]);
  const preview = useRef<HTMLElement>(null);
  const previewScroll = useRef(reading.scroll);
  const matchFrom = useRef<number | undefined>(undefined);
  const currentScroll = () => preview.current?.scrollTop ?? previewScroll.current ?? 0;
  const highlight = reading.query && searchQuery(reading.query).text;
  const backLabel = reading.query !== undefined ? "Back to results" : "Back";
  const composing = useRef(false);
  const ignoreCancel = useRef(false);
  const busy = useRef<"typing" | "finishing" | null>(null);
  const pressedBackdrop = useRef(false);
  const blank = !draft.trim();
  const dirty = draft !== markdown && !(isNew && blank);
  const task = useMemo(() => footerTask(draft, write), [draft, write]);
  const status = saving ? "Saving…"
    : dirty && blank ? "An empty note can’t replace your saved text"
    : dirty ? "Unsaved changes"
    : isNew ? "New note"
    : "Saved locally";
  const saveLabel = error ? "Retry save" : recovery?.changed ? "Save as copy" : "Save note";

  useLayoutEffect(() => {
    const dialog = paper.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  // Setting .value erases the native undo stack. A hidden textarea cannot
  // accept editing commands, so replay Preview checkmarks on return to source.
  // Each click already updated the draft and any automatic save in toggle().
  useLayoutEffect(() => {
    const changes = previewChecks.current;
    if (changes.length && !write) return;
    const el = field.current!;
    const text = editorText(draft);
    if (!changes.length && el.value === text) return;
    const { selectionStart, selectionEnd, selectionDirection, scrollTop } = el;
    if (changes.length) {
      el.focus({ preventScroll: true });
      for (const { at, insert } of changes) {
        if (!applyEdit(el, {
          from: at, to: at + 1, insert, selection: [selectionStart, selectionEnd],
        })) break;
      }
      changes.length = 0;
    }
    // Initial content or a host that declined the edit must show exact text.
    if (el.value !== text) el.value = text;
    el.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
    el.scrollTop = scrollTop;
  }, [draft, write]);

  useLayoutEffect(() => {
    if (!write) {
      mode.current?.focus({ preventScroll: true });
      // Measure only after the dialog is shown. Follow a literal match on
      // entry, and an explicit reading position on subsequent visits.
      const article = preview.current;
      if (article) {
        const mark = article.querySelector("mark");
        // Prefer the rendered match over an earlier hidden link destination.
        matchFrom.current = mark
          ? editorText(draft.slice(0, Number(mark.dataset.sourceStart))).length : undefined;
        if (previewScroll.current !== undefined) article.scrollTop = previewScroll.current;
        else mark?.scrollIntoView({ block: "center", inline: "nearest" });
      }
      return;
    }
    const el = field.current!;
    el.focus({ preventScroll: true });
    if (selection.current) {
      const { start, end, direction, top } = selection.current;
      el.setSelectionRange(start, end, direction);
      el.scrollTop = top;
    } else if (highlight) revealMatch(el, highlight, matchFrom.current);
  }, [write]);

  // Disabling a focused action during a write, or removing Let float, can
  // leave the keyboard outside the dialog. Never move an existing selection.
  useLayoutEffect(() => {
    const dialog = paper.current;
    if (!dialog?.open || composing.current || dialogOpen()) return;
    const active = document.activeElement;
    if (active && active !== document.body && active !== dialog) return;
    (write ? field.current : saving ? preview.current : mode.current)?.focus({ preventScroll: true });
  }, [saving, isPinned, write]);

  useEffect(() => {
    function preventLoss(event: BeforeUnloadEvent) {
      if (!composing.current && !(dirty && backupFailed)) return;
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", preventLoss);
    return () => window.removeEventListener("beforeunload", preventLoss);
  }, [dirty, backupFailed]);

  function toggleMode() {
    if (busy.current || composing.current) return;
    if (write) {
      const el = field.current!;
      selection.current = {
        start: el.selectionStart, end: el.selectionEnd,
        direction: el.selectionDirection, top: el.scrollTop,
      };
    }
    if (!write) previewScroll.current = currentScroll();
    setWrite(!write);
  }

  function requestLeave(next: Action = () => close("")) {
    if (busy.current || composing.current || dialogOpen()) return;
    if (dirty) {
      leave.current = next;
      discard.current?.showModal();
    } else finish(next);
  }

  function dialogOpen() {
    return discard.current?.open || external.current?.open || staleBackup.current?.open;
  }

  function finish(next?: Action) {
    const cleared = backup.clear();
    setBackupFailed(!cleared);
    if (!cleared && next) {
      // The write may already have succeeded. Do not prompt a second save.
      leave.current = next;
      staleBackup.current?.showModal();
    } else {
      next?.();
    }
  }

  function keepWriting() {
    discard.current?.close();
    if (write) field.current?.focus();
    else mode.current?.focus();
  }

  function edit(next: string) {
    if (busy.current === "finishing") return;
    latest.current = next;
    // Write through in the input event. An effect could be lost on window close.
    // Undoing back to the original while its replacement is being written
    // is also an edit. Keep it until the write has definitively settled.
    const clean = !busy.current && (next === markdown || (isNew && !next.trim()));
    setBackupFailed(!(clean ? backup.clear() : backup.store(next)));
    setDraft(next);
    setError("");
  }

  async function persist(next: string, then?: Action, copy = false) {
    if (composing.current) return;
    if (busy.current) {
      if (busy.current === "typing" && next.trim()) queued.current = { text: next, then };
      return;
    }
    if (next === markdown && !copy) {
      finish(then);
      return;
    }
    if (!next.trim()) {
      if (!write) setWrite(true);
      field.current?.focus();
      return;
    }
    busy.current = write && !then && !copy ? "typing" : "finishing";
    setSaving(true);
    setError("");
    try {
      if (copy) {
        await saveCopy(next);
      } else {
        for (;;) {
          await save(next);
          // Only a second deliberate save can submit more text. Typing
          // alone never changes the exact snapshot requested by Command-S.
          const pending = queued.current;
          queued.current = undefined;
          setBackupFailed(!backup.committed(next, latest.current, !!pending && pending.text !== next));
          if (!pending) break;
          then = pending.then;
          if (pending.text === next) break;
          next = pending.text;
        }
      }
    } catch (reason) {
      queued.current = undefined;
      setError("Save failed. " + (reason instanceof Error ? reason.message : String(reason)));
      return;
    } finally {
      busy.current = null;
      setSaving(false);
    }
    if (latest.current === next && !composing.current && (copy || then)) finish(then);
  }

  function toggle(at: number) {
    if (busy.current || composing.current) return;
    if (write && field.current) {
      const el = field.current;
      const marker = firstTask(el.value);
      if (marker) {
        const index = el.value.indexOf("[", marker.at) + 1;
        el.focus({ preventScroll: true });
        if (applyEdit(el, {
          from: index, to: index + 1, insert: marker.checked ? " " : "x",
          selection: [el.selectionStart, el.selectionEnd],
        })) return;
      }
    }
    const next = toggleTask(draft, at);
    if (next === draft) return;
    if (!write) {
      const index = draft.indexOf("[", at) + 1;
      previewChecks.current.push({ at: editorText(draft.slice(0, index)).length, insert: next[index] });
    }
    edit(next);
    if (write) field.current?.focus({ preventScroll: true });
    // Only a clean, saved preview can commit immediately. Never submit an
    // unrelated draft while checking off a task.
    if (!isNew && !write && !dirty) void persist(next);
  }

  return (
    <dialog
      ref={paper}
      className="paper-backdrop"
      aria-label="Markdown note"
      data-draft-unsafe={saving || (dirty && (backupFailed || !!error)) ? true : undefined}
      onPointerDown={e => { pressedBackdrop.current = e.target === e.currentTarget; }}
      onClick={e => {
        if (e.target === e.currentTarget && pressedBackdrop.current) requestLeave();
      }}
      onCancel={e => {
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        if (!ignoreCancel.current) requestLeave();
      }}
      onKeyDown={e => {
        const command = e.metaKey || e.ctrlKey;
        const key = e.key.toLowerCase();
        const ime = composing.current || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229;
        ignoreCancel.current = ime;
        if (command && key === "s") e.preventDefault();
        if (ime || dialogOpen() || e.altKey) return;
        if (busy.current !== "finishing" && completion.key(e)) return;
        const el = field.current;
        if (write && el && e.target === el && !e.shiftKey && busy.current !== "finishing") {
          if (command && (key === "b" || key === "i")) {
            e.preventDefault();
            if (!e.repeat) applyEdit(el, emphasis(el.value, el.selectionStart, el.selectionEnd, key === "b" ? "**" : "_"));
            return;
          }
          if (!command && e.key === "Enter" && !e.repeat) {
            const change = listReturn(el.value, el.selectionStart, el.selectionEnd);
            if (change && applyEdit(el, change)) e.preventDefault();
            return;
          }
        }
        if (e.key === "Enter" && (e.shiftKey || command)) {
          e.preventDefault();
          if (!e.repeat) void persist(draft, () => close(""));
        } else if (command && !e.shiftKey && key === "s") {
          if (!e.repeat) void persist(draft);
        } else if (command && !e.shiftKey && key === "e") {
          e.preventDefault();
          if (!e.repeat) toggleMode();
        } else if (command && !write && key === "[" && back) {
          e.preventDefault();
          if (!e.repeat) requestLeave(() => back(currentScroll()));
        } else if (command && !write && key === "]" && forward) {
          e.preventDefault();
          if (!e.repeat) requestLeave(() => forward(currentScroll()));
        } else if (command && ["f", "k"].includes(key)) {
          e.preventDefault();
          if (!e.repeat) requestLeave(() => close("search"));
        }
      }}
    >
      <section className="paper">
        <div className="paper-bar">
          {back && (
            <button
              className="paper-back" disabled={saving}
              title={backLabel + " (⌘[)"} aria-label={backLabel}
              onClick={() => requestLeave(() => back(currentScroll()))}
            >
              <ChevronLeft size={14} /> {reading.query !== undefined ? "Results" : "Back"}
            </button>
          )}
          {forward && (
            <button className="paper-back" disabled={saving} title="Forward (⌘])" aria-label="Forward"
              onClick={() => requestLeave(() => forward(currentScroll()))}>
              <ChevronRight size={14} />
            </button>
          )}
          <span className="paper-space">{spaceName}</span>
          <div>
            {!write && !isNew && !dirty && !saving && onArchive && (
              <button
                aria-label="Archive note"
                title="Archive note (keeps the Markdown file)"
                onClick={() => requestLeave(onArchive)}
              >
                <Archive size={14} />
              </button>
            )}
            <button
              ref={mode} disabled={saving}
              title={write ? "Preview (⌘E)" : "Edit Markdown (⌘E)"}
              aria-keyshortcuts="Meta+e Control+e"
              onClick={toggleMode}
            >
              {write ? "Preview" : "Edit Markdown"}
            </button>
            <button
              aria-label="Close note" title="Close note (Esc)" disabled={saving}
              onClick={() => requestLeave()}
            >
              <X size={15} />
            </button>
          </div>
        </div>
        {recovery && dirty && (
          <p className="paper-notice" role="status">
            {recovery.differentFolder
              ? "This draft belongs to another folder previously at this path. Saving adds a separate copy to this Space."
              : recovery.changed
              ? "Draft recovered. The original changed, moved or was archived. This will save as a new note."
              : recovery.alternatePath
              ? "Draft recovered from another path to this folder. Review your changes before saving."
              : "Draft recovered. Review your changes before saving."}
          </p>
        )}
        {/* Keep the same control, selection and native undo history across previews. */}
        <textarea
          hidden={!write}
          className="paper-source"
          ref={field}
          aria-label="Markdown source"
          aria-keyshortcuts="Meta+s Control+s Shift+Enter Meta+Enter Control+Enter Meta+b Meta+i Control+b Control+i"
          placeholder="Start writing…"
          autoCorrect="off" autoCapitalize="off"
          spellCheck={false}
          readOnly={saving && busy.current === "finishing"}
          aria-autocomplete="list"
          aria-controls={completion.popup ? "link-choices" : undefined}
          aria-activedescendant={completion.activeId}
          onBlur={completion.dismiss}
          onPointerDown={completion.dismiss}
          onCompositionStart={e => {
            // A native Quit can arrive before the IME's first input event.
            composing.current = true;
            e.currentTarget.dataset.composing = "true";
            completion.dismiss();
          }}
          onCompositionEnd={e => {
            composing.current = false;
            delete e.currentTarget.dataset.composing;
          }}
          onChange={e => {
            if (previewChecks.current.length) return; // Already captured at click time.
            edit(authoredText(markdown, e.currentTarget.value));
            if (!composing.current && !(e.nativeEvent as InputEvent).isComposing) {
              completion.update(e.currentTarget);
            }
          }}
        />
        {write && completion.popup}
        {!write && (
          <NotePreview
            source={draft} highlight={highlight} noteId={noteId} links={links} saving={saving} article={preview}
            toggle={toggle}
            follow={id => requestLeave(() => navigate(id, currentScroll()))}
            external={href => {
              setDestination(href);
              setLinkError("");
              external.current?.showModal();
            }}
          />
        )}
        {(backupFailed || error) && (
          <div className="paper-warning" role="alert">
            <div>
              {backupFailed && <p>{dirty
                ? "Draft recovery is unavailable. Save or copy your text before closing."
                : "The recovery draft couldn’t be cleared. It may reappear when you reopen this Space."}</p>}
              {error && <p>{error}</p>}
            </div>
            {error && !blank && (
              <button disabled={saving} onClick={() => void persist(draft, () => close(""), true)}>
                Save as copy
              </button>
            )}
          </div>
        )}
        <div className="paper-foot">
          {isPinned && onUnpin && (
            <button
              className="unpin-note" disabled={saving}
              title="Release this note so it can float with related notes"
              onClick={onUnpin}
            >
              Let float
            </button>
          )}
          {task && (
            <button disabled={saving} onClick={() => toggle(task.at)}>
              {task.checked ? "Mark incomplete" : "Mark complete"}
            </button>
          )}
          <span role="status">{status}</span>
          {(write || isNew || dirty) && (
            <button
              className="save-note" aria-keyshortcuts="Shift+Enter Meta+Enter Control+Enter"
              title="Save and close (⇧ Enter) · Save in place (⌘S)"
              disabled={saving || blank}
              onClick={() => void persist(draft, () => close(""))}
            >
              {saveLabel} <kbd aria-hidden="true">⇧ Enter</kbd>
            </button>
          )}
        </div>
      </section>
      <dialog
        ref={discard} className="discard-note paper-discard"
        role="alertdialog" aria-labelledby="discard-question"
        onCancel={e => { e.preventDefault(); keepWriting(); }}
      >
        <h2 id="discard-question">{isNew ? "Discard this note?" : "Discard your changes?"}</h2>
        <div>
          <button onClick={keepWriting}>Keep writing</button>
          {!blank && (
            <button onClick={() => {
              keepWriting();
              void persist(draft, leave.current);
            }}>{saveLabel}</button>
          )}
          <button onClick={() => {
            discard.current?.close();
            finish(leave.current);
          }}>Discard</button>
        </div>
      </dialog>
      <dialog
        ref={staleBackup} className="discard-note paper-recovery"
        role="alertdialog" aria-labelledby="recovery-warning"
        onCancel={e => { e.preventDefault(); leave.current(); }}
      >
        <h2 id="recovery-warning">The recovery draft couldn’t be cleared. It may reappear on the next launch.</h2>
        <div><button onClick={() => leave.current()}>Continue</button></div>
      </dialog>
      <dialog
        ref={external} className="discard-note paper-external"
        aria-labelledby="external-question" aria-describedby="external-destination"
      >
        <h2 id="external-question">Open this link outside Lattice?</h2>
        <p dir="ltr" id="external-destination">{destination}</p>
        {linkError && <p role="alert">{linkError}</p>}
        <div>
          <button onClick={() => external.current?.close()}>Cancel</button>
          {isTauri() ? (
            <button type="button" disabled={opening} onClick={async () => {
              setOpening(true);
              const dialog = external.current;
              try {
                await invoke("open_confirmed_link", { href: destination });
                dialog?.close();
              } catch (error) {
                setLinkError(String(error));
              } finally {
                setOpening(false);
              }
            }}>{opening ? "Opening…" : "Open link"}</button>
          ) : <a
            href={destination || undefined} target="_blank" rel="noopener noreferrer"
            onClick={() => external.current?.close()}
          >
            Open link
          </a>}
        </div>
      </dialog>
    </dialog>
  );
}
