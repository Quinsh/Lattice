import { useLayoutEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { X } from "lucide-react";

type Destination = "" | "search";
type Props = {
  spaceName: string;
  markdown: string;
  isNew: boolean;
  isPinned?: boolean;
  onUnpin?: () => void;
  save: (body: string) => Promise<void>;
  close: (destination: Destination) => void;
};
const taskPrefix = /^(\s*[-*+]\s+\[)([ xX])(\]\s+)/;

export default function Paper({
  spaceName,
  markdown,
  isNew,
  isPinned,
  onUnpin,
  save,
  close,
}: Props) {
  const [write, setWrite] = useState(isNew);
  const [draft, setDraft] = useState(markdown);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const paper = useRef<HTMLDialogElement>(null);
  const confirmDiscard = useRef<HTMLDialogElement>(null);
  const destination = useRef<Destination>("");
  const field = useRef<HTMLTextAreaElement>(null);
  const mode = useRef<HTMLButtonElement>(null);
  const pressedBackdrop = useRef(false);
  const dirty = draft !== markdown;
  const task = taskPrefix.exec(draft);
  const status = saving ? "Saving…"
    : dirty ? "Unsaved changes"
    : isNew ? "New note"
    : "Saved locally";

  useLayoutEffect(() => {
    const dialog = paper.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  useLayoutEffect(() => {
    if (write) field.current?.focus();
    else mode.current?.focus();
  }, [write]);

  function requestClose(next: Destination = "") {
    if (saving || confirmDiscard.current?.open) return;
    if (dirty && draft.trim()) {
      destination.current = next;
      confirmDiscard.current?.showModal();
    } else close(next);
  }

  function keepWriting() {
    confirmDiscard.current?.close();
    if (write) field.current?.focus();
    else mode.current?.focus();
  }

  function edit(value: string) {
    setDraft(value);
    setError("");
  }

  async function persist(value: string, closeAfterSave: boolean) {
    if (saving) return;
    if (value !== markdown && !(isNew && !value.trim())) {
      setSaving(true);
      setError("");
      try {
        await save(value);
      } catch (reason) {
        setError("Save failed · " + String(reason));
        return;
      } finally {
        setSaving(false);
      }
    }
    if (closeAfterSave) close("");
  }

  function toggleTask() {
    const next = draft.replace(
      taskPrefix,
      (_, start, check, end) => start + (check === " " ? "x" : " ") + end,
    );
    edit(next);
    if (!isNew && !write && !dirty) void persist(next, false);
  }

  return (
    <dialog
      ref={paper}
      className="paper-backdrop"
      aria-label="Markdown note"
      onPointerDown={(e) => {
        pressedBackdrop.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && pressedBackdrop.current)
          requestClose();
      }}
      onCancel={(e) => {
        e.preventDefault();
        if (e.target === e.currentTarget) requestClose();
      }}
      onKeyDown={(e) => {
        if (
          confirmDiscard.current?.open ||
          e.nativeEvent.isComposing ||
          e.nativeEvent.keyCode === 229
        ) return;
        if (
          e.key === "Enter" && !e.altKey &&
          (e.shiftKey || e.metaKey || e.ctrlKey)
        ) {
          e.preventDefault();
          if (!e.repeat) void persist(draft, true);
        } else if ((e.metaKey || e.ctrlKey) && ["f", "k"].includes(e.key.toLowerCase())) {
          e.preventDefault();
          requestClose("search");
        }
      }}
    >
      <section className="paper">
        <div className="paper-bar">
          <span className="paper-space">{spaceName}</span>
          <div>
            <button
              ref={mode}
              disabled={saving}
              onClick={() => setWrite(!write)}
            >
              {write ? "Preview" : "Edit Markdown"}
            </button>
            <button
              aria-label="Close note"
              disabled={saving}
              onClick={() => requestClose()}
            >
              <X size={15} />
            </button>
          </div>
        </div>
        {write ? (
          <textarea
            className="paper-source"
            ref={field}
            aria-label="Markdown source"
            placeholder="Start writing…"
            spellCheck
            readOnly={saving}
            value={draft}
            onChange={(e) => edit(e.target.value)}
          />
        ) : (
          <article className="paper-text">
            <Markdown
              remarkPlugins={[remarkGfm]}
              components={{
                a: ({ children, href }) => (
                  <a href={href} target="_blank" rel="noreferrer">
                    {children}
                  </a>
                ),
              }}
            >
              {draft || "*Empty note*"}
            </Markdown>
          </article>
        )}
        <div className="paper-foot">
          {isPinned && onUnpin && (
            <button
              type="button"
              className="unpin-note"
              disabled={saving}
              title="Release manual drop position so this note can float with related notes"
              onClick={onUnpin}
            >
              Let float
            </button>
          )}
          {task && (
            <button disabled={saving} onClick={toggleTask}>
              {task[2] === " " ? "Mark complete" : "Mark incomplete"}
            </button>
          )}
          <span role="status">{error || status}</span>
          {(write || isNew || dirty) && (
            <button
              className="save-note"
              aria-keyshortcuts="Shift+Enter"
              disabled={saving}
              onClick={() => void persist(draft, true)}
            >
              Save note <kbd aria-hidden="true">⇧ Enter</kbd>
            </button>
          )}
        </div>
      </section>
      <dialog
        ref={confirmDiscard}
        className="discard-note"
        role="alertdialog"
        aria-labelledby="discard-question"
        onCancel={(e) => {
          e.preventDefault();
          keepWriting();
        }}
      >
        <h2 id="discard-question">
          {isNew ? "Discard this note?" : "Discard your changes?"}
        </h2>
        <div>
          <button onClick={keepWriting}>Keep writing</button>
          <button onClick={() => close(destination.current)}>Discard</button>
        </div>
      </dialog>
    </dialog>
  );
}
