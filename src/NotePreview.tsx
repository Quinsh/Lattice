import { Component, createContext, memo, useContext, useLayoutEffect, useRef, type RefObject } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { ArrowUpRight, ImageOff } from "lucide-react";
import type { createWikilinkIndex } from "./engine/wikilinks";
import { needsPlainText } from "./markdownSafety";
import { enhancePreview, externalDestination } from "./editorMarkdown";

type Actions = {
  links: ReturnType<typeof createWikilinkIndex>;
  noteId: string;
  saving: boolean;
  toggle: (at: number) => void;
  follow: (id: string) => void;
  external: (destination: string) => void;
};
const ActionsContext = createContext<Actions | null>(null);

// Stable components keep the currently focused task mounted as its state,
// save status or backlinks change. Never render a URL as an image source.
const components: Components = {
  input: function Task({ node, checked }) {
    const { toggle, saving } = useContext(ActionsContext)!;
    const at = node?.properties["data-item"];
    return (
      <input
        type="checkbox"
        checked={checked}
        aria-label={String(node?.properties["aria-label"] ?? "Task")}
        disabled={typeof at !== "number"}
        aria-disabled={saving || undefined}
        onChange={() => { if (!saving && typeof at === "number") toggle(at); }}
      />
    );
  },
  button: function Wikilink({ node, children }) {
    const { links, noteId, follow, saving } = useContext(ActionsContext)!;
    const target = String(node?.properties["data-target"]);
    const note = links.resolve(target);
    if (!note || note.id === noteId) {
      return <span title={note ? "This note" : "No unique match in this Space"}>
        {String(node?.properties["data-original"])}
      </span>;
    }
    return (
      <button className="paper-link" disabled={saving} title={target} onClick={() => follow(note.id)}>
        {children}
      </button>
    );
  },
  a: function ExternalLink({ children, href }) {
    const { external } = useContext(ActionsContext)!;
    const destination = externalDestination(href);
    if (!destination) return <span>{children}</span>;
    return (
      <button className="paper-link" title={destination} onClick={() => external(destination)}>
        {children}<ArrowUpRight aria-hidden="true" size={12} />
      </button>
    );
  },
  img: ({ alt }) => (
    <span className="paper-image" title="Images are not loaded from Markdown">
      <ImageOff aria-hidden="true" size={14} /> {alt || "Image"}
    </span>
  ),
  table: ({ children }) => <div className="paper-table"><table>{children}</table></div>,
};

const RenderMarkdown = memo(function RenderMarkdown({ source }: { source: string }) {
  return (
    <Markdown
      remarkPlugins={[remarkGfm]}
      rehypePlugins={[() => enhancePreview(source)]}
      components={components}
    >
      {source || "*Empty note*"}
    </Markdown>
  );
});

// A malformed note must never make the Space or editor inaccessible.
class SafePreview extends Component<{ source: string }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    const { source } = this.props;
    if (this.state.failed || needsPlainText(source)) {
      return (
        <>
          <p className="paper-notice">This note is too complex to preview. Showing its Markdown source.</p>
          <div className="paper-plain">{source}</div>
        </>
      );
    }
    return <RenderMarkdown source={source} />;
  }
}

export default function NotePreview({ source, scroll, ...actions }: Actions & {
  source: string;
  scroll: RefObject<number>;
}) {
  const backlinks = actions.links.incoming(actions.noteId);
  const article = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = article.current!;
    el.scrollTop = scroll.current;
    return () => { scroll.current = el.scrollTop; };
  }, [scroll]);
  return (
    <article ref={article} className="paper-text" aria-label="Note preview" tabIndex={0}>
      <ActionsContext.Provider value={actions}>
        <SafePreview source={source} />
      </ActionsContext.Provider>
      {backlinks.length > 0 && (
        <aside className="paper-backlinks" aria-label="Backlinks">
          <h2>Backlinks <span>{backlinks.length}</span></h2>
          {backlinks.map(note => (
            <button key={note.id} disabled={actions.saving} onClick={() => actions.follow(note.id)}>
              {(note.previewText || note.text).split(/\r?\n/, 1)[0]}
            </button>
          ))}
        </aside>
      )}
    </article>
  );
}
