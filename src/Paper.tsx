import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Archive, ChevronLeft, ChevronRight, Search, X } from "lucide-react";
import type { Reading } from "./readerHistory";
import { searchQuery } from "./searchText";
import { DraftBackup, newNoteId, type RecoveredDraft } from "./drafts";
import type { AtomicNote, WorkspaceLayoutFile } from "./engine/types";
import type { WikilinkIndex } from "./engine/wikilinks";
import { useLinkCompletion } from "./useLinkCompletion";
import { authoredText, editorText } from "./lineEndings";
import { centerSelection, readingCaret, revealReading, revealSourceMatch, sourceMatch } from "./readingPosition";
import type { TextRange } from "./textRange";
import { firstTask, footerTask, toggleTask } from "./markdownTasks";
import NotePreview from "./NotePreview";
import NoteFind, { type FindControls } from "./NoteFind";
import { readerSurface, sourceSurface, type FindSurface } from "./noteMatches";
import { applyEdit, emphasis, listReturn } from "./writing";
import "./paper.css";

type Props = {
  canClose: Ref<() => boolean>;
  spaceName: string;
  markdown: string;
  isNew: boolean;
  browsing: boolean;
  browse: () => void;
  isPinned?: boolean;
  onUnpin?: () => void;
  onArchive?: () => void;
  dir: string;
  folderIdentity?: string;
  recovery?: RecoveredDraft;
  links: WikilinkIndex;
  notes: readonly AtomicNote[];
  layout: WorkspaceLayoutFile;
  reading: Reading;
  navigate: (id: string, scroll: number) => void;
  back?: (scroll: number) => void;
  forward?: (scroll: number) => void;
  save: (body: string) => Promise<void>;
  saveCopy: (id: string, body: string) => Promise<void>;
  close: (destination: "" | "search" | { kept: string }) => void;
};

type Action = () => void;
type PreviewCheck = { at: number; raw: number; prior: string; insert: string; autoSave: boolean };
type Selection = {
  start: number; end: number; direction: "forward" | "backward" | "none"; top: number;
};

export default function Paper({
  canClose, spaceName, markdown, isNew, browsing, browse, isPinned, onUnpin, onArchive,
  dir, folderIdentity, recovery, links, notes, layout, reading, navigate, back, forward, save, saveCopy, close,
}: Props) {
  const noteId = reading.id;
  // Paper is keyed by note ID. Keep one recovery record through all its
  // in-place saves, even when a new capture becomes a saved document.
  const [backup] = useState(() => recovery?.backup ??
    new DraftBackup(dir, noteId, isNew ? undefined : markdown, folderIdentity, {
      journalHash: isNew ? undefined : notes.find(note => note.id === noteId)?.journalHash,
    }));
  const [write, setWrite] = useState(isNew || !!recovery);
  // A conflicting draft opens under a new ID with no file to supply the
  // original line endings. Use its own source until the first save.
  const source = isNew ? recovery?.text ?? reading.initial ?? markdown : markdown;
  const [draft, setDraft] = useState(recovery?.text ?? source);
  const latest = useRef(draft);
  // Select All followed by Delete is a common first step when rewriting.
  // Keep the last recoverable text through that transient empty selection.
  const recoverable = useRef(draft);
  const queued = useRef<{ text: string; then?: Action } | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [copyTarget, setCopyTarget] = useState<string>();
  const [backupFailed, setBackupFailed] = useState(false);
  useLayoutEffect(() => backup.watch(() => recoverable.current, setBackupFailed), [backup]);
  useLayoutEffect(() => {
    // A new draft copied from a journal can close before the first input.
    if (isNew && reading.initial) setBackupFailed(!backup.retain(reading.initial));
  }, [backup]);
  const [destination, setDestination] = useState("");
  const [opening, setOpening] = useState(false);
  const [linkError, setLinkError] = useState("");
  const paper = useRef<HTMLDialogElement>(null);
  const discard = useRef<HTMLDialogElement>(null);
  const external = useRef<HTMLDialogElement>(null);
  const staleBackup = useRef<HTMLDialogElement>(null);
  const leave = useRef<Action>(() => close(""));
  const [searchPrompt, setSearchPrompt] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const completion = useLinkCompletion(field, notes, layout, noteId);
  const caret = useRef<number | undefined>(undefined);
  const selection = useRef<Selection | null>(null);
  const previewChecks = useRef<PreviewCheck[]>([]);
  const undoneChecks = useRef<PreviewCheck[]>([]);
  const preview = useRef<HTMLElement>(null);
  const previewScroll = useRef(reading.scroll);
  const [finding, setFinding] = useState<{ surface: FindSurface; initial: string }>();
  const finder = useRef<FindControls>(null);
  const found = useRef<TextRange | Range>(undefined);
  const followHit = useRef<TextRange>(undefined);
  const lastQuery = useRef<string>(undefined);
  const matchFrom = useRef<number | undefined>(undefined);
  const currentScroll = () => preview.current?.scrollTop ?? previewScroll.current ?? 0;
  const highlight = reading.query && searchQuery(reading.query).text;
  const backLabel = reading.query !== undefined ? "Back to results" : "Back";
  const composing = useRef(false);
  const ignoreCancel = useRef(false);
  const busy = useRef<"typing" | "checking" | "finishing" | null>(null);
  const pressedBackdrop = useRef(false);
  const blank = !draft.trim();
  // A failed write invalidates our assumption that the opened revision is
  // still on disk. Undo can return to those exact bytes before or after the
  // failure. Keep protecting them until a checked save or explicit discard.
  const cleared = blank && !!recoverable.current.trim();
  const dirty = saving || !!error || cleared || (isNew ? !blank : draft !== markdown);
  const task = useMemo(() => footerTask(draft, write), [draft, write]);
  const status = saving ? "Saving…"
    : dirty && blank ? recovery || isNew ? "An empty note can’t replace your draft" : "An empty note can’t replace your saved text"
    : dirty ? "Unsaved changes"
    : isNew ? "New note"
    : "Saved locally";
  const separate = recovery?.changed || recovery?.copy;
  const saveLabel = error ? copyTarget || separate ? "Retry copy" : "Retry save"
    : separate ? "Save as copy" : "Save note";

  useLayoutEffect(() => {
    if (browsing) return;
    const dialog = paper.current!;
    dialog.showModal();
    return () => dialog.close();
  }, [browsing]);

  // Setting .value erases the native undo stack. A hidden textarea cannot
  // accept editing commands, so replay Preview checkmarks on return to source.
  // Each click already updated the draft and any automatic save in toggle().
  useLayoutEffect(() => {
    const changes = previewChecks.current;
    if (changes.length && !write) return;
    if (write) undoneChecks.current.length = 0;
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
    if (browsing) return;
    const hit = followHit.current;
    followHit.current = undefined;
    if (!write) {
      preview.current?.focus({ preventScroll: true });
      // Measure only after the dialog is shown. Follow a literal match on
      // entry, and an explicit reading position on subsequent visits.
      const article = preview.current;
      if (article) {
        const mark = article.querySelector("mark");
        // Prefer the rendered match over an earlier hidden link destination.
        matchFrom.current = mark
          ? editorText(draft.slice(0, Number(mark.dataset.sourceStart))).length : undefined;
        if (hit && revealSourceMatch(article, draft, hit)) return;
        if (previewScroll.current !== undefined) article.scrollTop = previewScroll.current;
        else mark?.scrollIntoView({ block: "center", inline: "nearest" });
      }
      return;
    }
    const el = field.current!;
    el.focus({ preventScroll: true });
    if (hit) centerSelection(el, hit.start, hit.end);
    else if (selection.current) restoreSelection(el, selection.current);
    else revealReading(el, caret.current, highlight, matchFrom.current);
  }, [write, browsing]);

  // Disabling a focused action during a write, or removing Let float, can
  // leave the keyboard outside the dialog. Never move an existing selection.
  useLayoutEffect(() => {
    const dialog = paper.current;
    if (!dialog?.open || composing.current || dialogOpen()) return;
    const active = document.activeElement;
    if (active && active !== document.body && active !== dialog) return;
    (write ? field.current : preview.current)?.focus({ preventScroll: true });
  }, [saving, isPinned, write]);

  // The OS may destroy the WebView without dispatching pagehide. Verify the
  // latest text again on the actual close request, including after a flush.
  useImperativeHandle(canClose, () => () => {
    if (composing.current || busy.current || error) return false;
    if (!dirty) return true;
    const safe = backup.retain(recoverable.current);
    setBackupFailed(!safe);
    return safe;
  });

  useEffect(() => {
    function preventLoss(event: BeforeUnloadEvent) {
      if (!composing.current && (!dirty || backup.retain(recoverable.current))) return;
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", preventLoss);
    return () => window.removeEventListener("beforeunload", preventLoss);
  }, [backup, dirty]);

  function beginFind() {
    if (composing.current || busy.current === "finishing") return;
    if (finder.current) return finder.current.focus();
    completion.dismiss();
    const el = field.current!;
    const article = preview.current;
    const selected = window.getSelection();
    const text = write ? el.value.slice(el.selectionStart, el.selectionEnd)
      : selected && article?.contains(selected.anchorNode) && article.contains(selected.focusNode)
        ? selected.toString() : "";
    const initial = (text.length <= 256 && text.trim().replace(/\s+/g, " ")) || (lastQuery.current ?? highlight ?? "");
    lastQuery.current = initial;
    const before = found.current;
    const remember = (match?: TextRange | Range) => { found.current = match ?? before; };
    setFinding({ surface: write ? sourceSurface(el, remember) : readerSurface(article!, remember), initial });
  }

  function closeFind() {
    setFinding(undefined);
    (write ? field.current : preview.current)?.focus({ preventScroll: true });
  }

  function restoreSelection(el: HTMLTextAreaElement, { start, end, direction, top }: Selection) {
    el.setSelectionRange(start, end, direction);
    el.scrollTop = top;
  }

  function rememberSelection() {
    const el = field.current!;
    selection.current = {
      start: el.selectionStart, end: el.selectionEnd,
      direction: el.selectionDirection, top: el.scrollTop,
    };
  }

  function suspendForSearch() {
    setFinding(undefined);
    completion.dismiss();
    browse();
  }

  function searchSpace() {
    if (busy.current || composing.current || dialogOpen()) return;
    // Record the selection before the nested confirmation moves focus.
    if (write) rememberSelection();
    else previewScroll.current = currentScroll();
    // A successful same-document save can stay mounted just like ⌘S.
    // Discarding or redirecting a failed write really leaves this draft.
    if (dirty) return requestLeave(() => close("search"), true);
    requestLeave(suspendForSearch);
  }

  function toggleMode() {
    if (busy.current || composing.current) return;
    setFinding(undefined);
    const hit = found.current;
    found.current = undefined;
    if (write) {
      const el = field.current!;
      rememberSelection();
      if (hit && !(hit instanceof Range) && el.selectionStart === hit.start && el.selectionEnd === hit.end) {
        followHit.current = hit;
      }
    } else if (preview.current) {
      previewScroll.current = currentScroll();
      if (hit instanceof Range) followHit.current = sourceMatch(preview.current, draft, hit);
      else if (!selection.current) caret.current = readingCaret(preview.current, draft);
    }
    setWrite(!write);
  }

  function requestLeave(next: Action = () => close(""), forSearch = false) {
    if (busy.current || composing.current || dialogOpen()) return;
    if (dirty) {
      if (write && !forSearch) rememberSelection();
      leave.current = next;
      setSearchPrompt(forSearch);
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

  function acknowledgeBackup() {
    // Save and search hides this editor without unmounting it. A nested
    // modal must leave the top layer first or the search field stays inert.
    staleBackup.current?.close();
    leave.current();
  }

  function keepWriting() {
    discard.current?.close();
    if (write) {
      const el = field.current!;
      el.focus({ preventScroll: true });
      if (selection.current) restoreSelection(el, selection.current);
    } else preview.current?.focus({ preventScroll: true });
  }

  function keepDraft() {
    if (busy.current || composing.current || !latest.current.trim()) return;
    if (!backup.retain(latest.current)) {
      if (discard.current?.open) keepWriting();
      setBackupFailed(true);
      return;
    }
    backup.releaseLock();
    close({ kept: backup.reviewKey });
  }

  function edit(next: string) {
    if (busy.current === "finishing") return;
    found.current = undefined;
    if (finding) setFinding(undefined);
    latest.current = next;
    // Write through in the input event. An effect could be lost on window close.
    // Undoing back to the original while its replacement is being written
    // is also an edit. Keep it until the write has definitively settled.
    const empty = !next.trim();
    if (empty && recoverable.current.trim()) {
      setBackupFailed(!backup.retain(recoverable.current));
    } else {
      recoverable.current = next;
      const clean = !busy.current && !error && (next === markdown || empty);
      setBackupFailed(!(clean ? backup.clear() : backup.store(next)));
    }
    setDraft(next);
  }

  async function persist(next: string, then?: Action, mode?: "copy" | "check") {
    if (composing.current) return;
    if (busy.current) {
      // Undo/Redo can reverse a saved checkbox before its write completes.
      // Keep the last explicit revision under the same serialized writer.
      if ((busy.current === "typing" || (busy.current === "checking" && mode === "check")) && next.trim()) {
        queued.current = { text: next, then };
      }
      return;
    }
    if (!next.trim() && (dirty || next !== markdown)) {
      if (!write) setWrite(true);
      field.current?.focus();
      return;
    }
    const copy = copyTarget ?? (mode === "copy" ? newNoteId() : undefined);
    if (next === markdown && !copy && !error) {
      finish(then);
      return;
    }
    busy.current = mode === "check" ? "checking" : write && !then && !copy ? "typing" : "finishing";
    setSaving(true);
    setError("");
    try {
      if (copy) {
        setCopyTarget(copy);
        setBackupFailed(!backup.prepareCopy(copy, next));
        await saveCopy(copy, next);
        then ??= () => close("");
      } else {
        // A changed or archived original already has a fresh recovery ID.
        if (separate) setBackupFailed(!backup.prepareCopy(noteId, next));
        for (;;) {
          await save(next);
          // Only a deliberate save or a task reversal can submit more text.
          // Typing alone never changes the snapshot requested by Command-S.
          const pending = queued.current;
          queued.current = undefined;
          setBackupFailed(!backup.committed(next, recoverable.current, !!pending && pending.text !== next));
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
    if (latest.current === next && !composing.current && then) finish(then);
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
      undoneChecks.current.length = 0;
      previewChecks.current.push({
        at: editorText(draft.slice(0, index)).length, raw: index,
        prior: draft[index], insert: next[index], autoSave: !isNew && !dirty,
      });
    }
    edit(next);
    if (write) field.current?.focus({ preventScroll: true });
    // Only a clean, saved preview can commit immediately. Never submit an
    // unrelated draft while checking off a task.
    if (!isNew && !write && !dirty) void persist(next, undefined, "check");
  }

  // A checkbox touches exactly one source character. Keep its original
  // spelling (including X and tabs) until Markdown's native history resumes.
  function replayCheck(redo: boolean) {
    if (write || (busy.current && busy.current !== "checking") || composing.current) return;
    const from = redo ? undoneChecks.current : previewChecks.current;
    const to = redo ? previewChecks.current : undoneChecks.current;
    const step = from.at(-1);
    if (!step || draft[step.raw] !== (redo ? step.prior : step.insert)) return;
    from.pop();
    to.push(step);
    const next = draft.slice(0, step.raw) + (redo ? step.insert : step.prior) + draft.slice(step.raw + 1);
    edit(next);
    const confirmed = !isNew && !error && !copyTarget && draft === markdown;
    if (step.autoSave && (confirmed || busy.current === "checking")) void persist(next, undefined, "check");
  }

  return (
    <dialog
      ref={paper}
      className="paper-backdrop"
      aria-label="Markdown note"
      data-draft-unsafe={saving || (dirty && (backupFailed || !!error)) ? true : undefined}
      onPointerDown={e => { pressedBackdrop.current = e.target === e.currentTarget; }}
      onCompositionStart={() => { composing.current = true; }}
      onCompositionEnd={() => { composing.current = false; }}
      onFocusCapture={e => {
        if (finding && (field.current?.contains(e.target) || preview.current?.contains(e.target))) setFinding(undefined);
      }}
      onClick={e => {
        if (e.target === e.currentTarget && pressedBackdrop.current) requestLeave();
      }}
      onCancel={e => {
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        if (!ignoreCancel.current && !composing.current) {
          if (finding) closeFind();
          else requestLeave();
        }
      }}
      onKeyDown={e => {
        const command = e.metaKey || e.ctrlKey;
        const key = e.key.toLowerCase();
        const ime = composing.current || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229;
        ignoreCancel.current = ime;
        // A native history command on the reader can still undo typing
        // in the hidden textarea. Find keeps its own editable history.
        const previewUndo = command && key === "z" && !write && !finding;
        if (previewUndo || (command && (key === "s" || key === "f"))) e.preventDefault();
        if (ime || dialogOpen() || e.altKey) return;
        if (command && !e.shiftKey && key === "f") {
          if (!e.repeat) beginFind();
          return;
        }
        if (finder.current?.key(e)) return;
        if (previewUndo) {
          if (!e.repeat) replayCheck(e.shiftKey);
          return;
        }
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
          if (!e.repeat) searchSpace();
        }
      }}
    >
      <section className="paper">
        {finding ? (
          <NoteFind ref={finder} {...finding} close={closeFind} remember={text => { lastQuery.current = text; }} />
        ) : (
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
              <button aria-label="Find in note" title="Find in note (⌘F)" aria-keyshortcuts="Meta+f Control+f"
                onClick={beginFind}>
                <Search size={14} />
              </button>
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
                disabled={saving}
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
        )}
        {recovery && dirty && (
          <p className="paper-notice" role="status">
            {recovery.differentFolder
              ? "This draft came from another folder. Saving adds a separate copy to this Space."
              : recovery.copy
              ? "Draft recovered. Saving creates a separate copy and leaves the original unchanged."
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
            e.currentTarget.dataset.composing = "true";
            completion.dismiss();
          }}
          onCompositionEnd={e => {
            const el = e.currentTarget;
            delete el.dataset.composing;
            // Some IMEs emit their last input while still composing. Only
            // refresh the choices here. Acceptance needs a later keystroke.
            if (el === document.activeElement && !el.readOnly) completion.update(el);
          }}
          onChange={e => {
            if (previewChecks.current.length) return; // Already captured at click time.
            edit(authoredText(source, e.currentTarget.value));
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
              <div className="paper-recovery-actions">
                {!copyTarget && <button disabled={saving} onClick={() => void persist(draft, () => close(""), "copy")}>
                  Save as copy
                </button>}
                {!backupFailed && <button disabled={saving} onClick={keepDraft}>
                  Keep draft and close
                </button>}
              </div>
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
          {!write && (previewChecks.current.length > 0 ? (
            <button disabled={saving} onClick={() => replayCheck(false)}
              aria-label="Undo task change" title="Undo task change (⌘Z)" aria-keyshortcuts="Meta+z Control+z">Undo</button>
          ) : undoneChecks.current.length > 0 && (
            <button disabled={saving} onClick={() => replayCheck(true)}
              aria-label="Redo task change" title="Redo task change (⇧⌘Z)" aria-keyshortcuts="Meta+Shift+z Control+Shift+z">Redo</button>
          ))}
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
        <h2 id="discard-question">{searchPrompt && !blank && !error
          ? "Save before searching?" : isNew ? "Discard this note?" : "Discard your changes?"}</h2>
        <div>
          <button onClick={keepWriting}>Keep writing</button>
          {error && !blank && !backupFailed ? (
            <button onClick={keepDraft}>Keep draft and close</button>
          ) : !blank && (
            <button onClick={() => {
              keepWriting();
              void persist(draft, searchPrompt && !copyTarget ? suspendForSearch : leave.current);
            }}>{searchPrompt && !error ? separate ? "Save copy and search" : "Save and search" : saveLabel}</button>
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
        onCancel={e => { e.preventDefault(); acknowledgeBackup(); }}
      >
        <h2 id="recovery-warning">The recovery draft couldn’t be cleared. It may reappear on the next launch.</h2>
        <div><button onClick={acknowledgeBackup}>Continue</button></div>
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
