import { useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { X } from "lucide-react";

type Props = {
  date: string;
  markdown: string;
  editing: boolean;
  status: string;
  update: (body: string) => void;
  close: () => void;
};

export default function Paper({
  date,
  markdown,
  editing,
  status,
  update,
  close,
}: Props) {
  const [write, setWrite] = useState(editing);
  const field = useRef<HTMLTextAreaElement>(null);
  const mode = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (write) field.current?.focus();
    else mode.current?.focus();
  }, [write]);
  const task = /^(\s*[-*+]\s+\[)([ xX])(\]\s+)/.exec(markdown);
  return (
    <div
      className="paper-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <section
        className="paper"
        role="dialog"
        aria-modal="true"
        aria-label="Markdown note"
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
            e.preventDefault();
            close();
          }
          if (e.key === "Tab") {
            const items = Array.from(
              e.currentTarget.querySelectorAll<HTMLElement>(
                "button,textarea,a[href],input:not(:disabled)",
              ),
            );
            if (e.shiftKey && document.activeElement === items[0]) {
              e.preventDefault();
              items.at(-1)?.focus();
            } else if (!e.shiftKey && document.activeElement === items.at(-1)) {
              e.preventDefault();
              items[0]?.focus();
            }
          }
        }}
      >
        <div className="paper-bar">
          <time>{date}</time>
          <div>
            <button ref={mode} onClick={() => setWrite(!write)}>
              {write ? "Preview" : "Edit Markdown"}
            </button>
            <button aria-label="Close note" onClick={close}>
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
            value={markdown}
            onChange={(e) => update(e.target.value)}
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
              {markdown || "*Empty note*"}
            </Markdown>
          </article>
        )}
        <div className="paper-foot">
          {task && (
            <button
              onClick={() =>
                update(
                  markdown.replace(
                    /^(\s*[-*+]\s+\[)[ xX]/,
                    (_, prefix) => prefix + (task[2] === " " ? "x" : " "),
                  ),
                )
              }
            >
              {task[2] === " " ? "Mark complete" : "Mark incomplete"}
            </button>
          )}
          <span role="status">{status}</span>
        </div>
      </section>
    </div>
  );
}
