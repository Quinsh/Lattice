import { Check, Layers, Plus, X } from "lucide-react";
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { AtomicNote } from "./engine/types";
import { listSpaces, type Space } from "./spaces";

function cycleEdges(event: KeyboardEvent<HTMLDialogElement>) {
  if (event.key !== "Tab" || event.nativeEvent.isComposing) return;
  const controls = event.currentTarget.querySelectorAll<HTMLElement>(
    "button:enabled, input:enabled, summary, a[href]",
  );
  if (!controls.length) return;
  const from = event.shiftKey ? 0 : controls.length - 1;
  if (document.activeElement === controls[from]) {
    event.preventDefault();
    controls[event.shiftKey ? controls.length - 1 : 0].focus();
  }
}

// Keep Tab navigation inside an open popover without swallowing clicks on
// another header control. Native modal dialogs already do this for the editor.
export function Popover({ name, className, close, children }: {
  name: string; className: string; close: () => void; children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const controls = () => Array.from(panel.current!.querySelectorAll<HTMLElement>(
    "button:enabled, input:enabled, a[href]",
  ));
  useLayoutEffect(() => {
    const opener = document.activeElement;
    const first = panel.current!.querySelector<HTMLInputElement>('input[type="range"]');
    (first ?? controls()[0])?.focus({ preventScroll: true });
    return () => {
      if (opener instanceof HTMLElement && panel.current?.contains(document.activeElement)) {
        opener.focus({ preventScroll: true });
      }
    };
  }, []);
  return (
    <>
      <div className="dismiss" onClick={close} />
      <div className={className + " panel"} ref={panel} role="dialog" aria-label={name}
        onKeyDown={event => {
          if (event.key !== "Tab" || event.nativeEvent.isComposing) return;
          const list = controls();
          const at = list.indexOf(document.activeElement as HTMLElement);
          if (!list.length) return;
          event.preventDefault();
          list[(at + (event.shiftKey ? -1 : 1) + list.length) % list.length].focus();
        }}>
        {children}
      </div>
    </>
  );
}

export function SpaceRows({ spaces, dir, busy, choose }: {
  spaces: Space[]; dir?: string; busy: boolean; choose: (item: Space) => void;
}) {
  return spaces.map(item => (
    <button className="result space-result" aria-current={item.dir === dir}
      title={item.dir === dir ? item.name + " · Reload this Space" : item.name}
      key={item.dir} disabled={busy} onClick={() => choose(item)}>
      <Layers size={15} />
      <span>{item.name}</span>
      {item.dir === dir && <Check size={15} />}
    </button>
  ));
}

export function SpaceDialog({ root, dir, busy, error, folder, choose, close }: {
  root: string; dir: string; busy: boolean; error: string; folder: boolean;
  choose: (name: string, target?: Space) => void; close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [spaces, setSpaces] = useState<Space[]>();
  const [failure, setFailure] = useState("");
  const [attempt, setAttempt] = useState(0);
  const canCreate = !busy && !!spaces?.length && !!name.trim();
  // Other windows or Finder can change the list. A discovery reply belongs
  // to this picker only and must never change the active Space.
  useLayoutEffect(() => {
    if (folder || busy) return;
    let active = true;
    setSpaces(undefined);
    setFailure("");
    input.current?.focus();
    listSpaces(root).then(items => {
      if (active) { setSpaces(items); setFailure(""); }
    }, error => {
      if (active) { setSpaces([]); setFailure(String(error)); }
    });
    return () => { active = false; };
  }, [root, folder, busy, attempt]);
  const composing = useRef(false);
  const backdrop = useRef(false);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    input.current?.focus();
    return () => el.close();
  }, []);
  return (
    <dialog ref={ref} onKeyDown={cycleEdges} className="modal panel" aria-labelledby="spaces-title"
      onCancel={event => {
        event.preventDefault();
        if (!busy && !composing.current) close();
      }}
      onPointerDown={event => {
        const r = event.currentTarget.getBoundingClientRect();
        backdrop.current = event.clientX < r.left || event.clientX > r.right ||
          event.clientY < r.top || event.clientY > r.bottom;
      }}
      onClick={event => {
        if (!busy && backdrop.current && event.target === event.currentTarget) close();
        backdrop.current = false;
      }}>
      <div className="modalhead">
        <b id="spaces-title">{folder ? "Local workspace" : "Spaces"}</b>
        <button title="Close" aria-label="Close" disabled={busy} onClick={close}>
          <X size={16} />
        </button>
      </div>
      {folder ? (
        <p>Browser preview saves notes on this device. Open the desktop app to select your Markdown folder.</p>
      ) : (
        <>
          <form className="new-space" onSubmit={event => {
            event.preventDefault();
            if (!composing.current && canCreate) choose(name);
          }}>
            <input ref={input} aria-label="New Space name" placeholder="New Space name"
              maxLength={64} value={name} disabled={busy}
              onCompositionStart={() => { composing.current = true; }}
              onCompositionEnd={() => { composing.current = false; }}
              onChange={e => setName(e.target.value)} />
            <button disabled={!canCreate} type="submit">
              <Plus size={14} /> Create
            </button>
          </form>
          {(error || failure) && <p role="alert">{error || failure}
            {failure && !busy && <button onClick={() => setAttempt(n => n + 1)}>Try again</button>}
          </p>}
          {busy && <p role="status">Opening Space…</p>}
          {!spaces && !busy && <p role="status">Loading Spaces…</p>}
          {spaces && <SpaceRows spaces={spaces} dir={dir} busy={busy} choose={item => choose("", item)} />}
        </>
      )}
    </dialog>
  );
}

type ReviewItem = Pick<AtomicNote, "id" | "text" | "markdown" | "previewText"> & {
  location?: string;
  unavailable?: boolean;
};

export function ReviewDialog({ notes, journal, choose, close }: {
  notes: readonly ReviewItem[]; journal?: boolean; choose?: (note: ReviewItem) => void; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const composing = useRef(false);
  const term = query.trim().normalize().toLowerCase();
  const matches = term ? notes.filter(n => [n.text, n.previewText, n.markdown, n.location]
    .some(text => text?.normalize().toLowerCase().includes(term))) : notes;
  const prompt = journal ? "Find an original line" : "Find an archived note";
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.querySelector("input")?.focus();
    return () => el.close();
  }, []);
  return (
    <dialog className="modal panel archive" ref={dialog} aria-labelledby="archive-name"
      onKeyDown={cycleEdges} onCancel={e => { e.preventDefault(); if (!composing.current) close(); }}
      onClick={event => {
        if (event.target !== event.currentTarget) return;
        const r = event.currentTarget.getBoundingClientRect();
        if (event.clientX < r.left || event.clientX > r.right ||
            event.clientY < r.top || event.clientY > r.bottom) close();
      }}>
      <div className="modalhead">
        <b id="archive-name">{journal ? "Original scratchpad lines" : "Archived notes"}</b>
        <button aria-label={journal ? "Close original lines" : "Close archive"} onClick={close}><X size={16} /></button>
      </div>
      <p>{journal
        ? notes.some(n => n.unavailable)
          ? "A numbered file is missing or its first save was interrupted. Restore the file and reload to recover its place on the map. New draft copies the original line into a separate note."
          : "Numbered notes take the place of these lines on the map. Start a new draft to copy a line without changing either file."
        : choose
        ? "These notes stay in your Markdown folder. Restore a note to return it to the map and search."
        : "You can read these notes here. Resolve the layout warning on the map before restoring a note."}</p>
      {notes.length > 6 && <input placeholder={prompt} aria-label={prompt}
        autoCorrect="off" autoCapitalize="off" spellCheck={false}
        onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={() => { composing.current = false; }}
        value={query} onChange={event => setQuery(event.target.value)} />}
      {!matches.length && <p>{journal ? "No matching lines" : "No matching notes"}</p>}
      {matches.map(note => (
        <div className="archive-row" key={note.id}>
          <details>
            <summary title="Read Markdown">{note.unavailable && "Unavailable revision · "}{(note.previewText ?? note.text).slice(0, 110)}</summary>
            {note.location && <small>{note.location}<br />{note.unavailable ? "Unavailable" : "Numbered note"} · {note.id}.md</small>}
            <pre>{note.markdown ?? note.text}</pre>
          </details>
          <button disabled={!choose} onClick={() => choose?.(note)}>{journal ? "New draft" : "Restore"}</button>
        </div>
      ))}
    </dialog>
  );
}

const shortcuts = [
  ["Canvas", [
    ["New note", "⌘ N"],
    ["Search this Space", "⌘ F / K"],
    ["Focus and navigate cards", "← ↑ ↓ →"],
    ["Previous or next card", "[ / ]"],
    ["Open focused card", "Return"],
    ["Pin or release focused card", "P"],
    ["Undo archive or Auto place", "⌘ Z"],
    ["Zoom in or out", "⌘ + / −"],
    ["Fit all visible notes", "⌘ 0"],
    ["Settings", "⌘ ,"],
  ]],
  ["Reading and writing", [
    ["Edit or preview", "⌘ E"],
    ["Find in note", "⌘ F"],
    ["Search this Space", "⌘ K"],
    ["Save and keep writing", "⌘ S"],
    ["Save and close", "⇧ Return"],
    ["Bold or italic", "⌘ B / I"],
    ["Link to a note", "[["],
    ["Accept a link", "Tab / Return"],
    ["Go back or forward", "⌘ [ / ]"],
    ["Close or cancel", "Esc"],
  ]],
] as const;

export function ShortcutDialog({close}: { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog className="modal panel shortcuts" ref={dialog} aria-labelledby="shortcuts-title"
      onKeyDown={cycleEdges} onCancel={e => { e.preventDefault(); close(); }}
      onClick={event => {
        if (event.target !== event.currentTarget) return;
        const r = event.currentTarget.getBoundingClientRect();
        if (event.clientX < r.left || event.clientX > r.right ||
            event.clientY < r.top || event.clientY > r.bottom) close();
      }}>
      <div className="modalhead">
        <b id="shortcuts-title">Keyboard shortcuts</b>
        <button aria-label="Close shortcuts" onClick={close}><X size={16} /></button>
      </div>
      <div className="shortcut-groups">
        {shortcuts.map(([title, items]) => (
          <section key={title}>
            <h3>{title}</h3>
            <dl>{items.map(([action, keys]) => (
              <div key={action}><dt>{action}</dt><dd><kbd>{keys}</kbd></dd></div>
            ))}</dl>
          </section>
        ))}
      </div>
    </dialog>
  );
}
