import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AtomicNote } from "./engine/types";

export type Inspection = {
  id: string;
  card: HTMLButtonElement;
  keyboard: boolean;
};

// Keep the readable copy outside the camera transform. It never captures
// a click, moves the plane or contributes to the measured size of a card.
export default function CardPeek({ inspection, note }: {
  inspection: Inspection;
  note: AtomicNote;
}) {
  const { card, keyboard } = inspection;
  const [ready, setReady] = useState(false);
  const copy = useRef<HTMLDivElement>(null);
  const outline = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (keyboard) return;
    const timer = setTimeout(() => setReady(true), 400);
    return () => clearTimeout(timer);
  }, [keyboard]);

  // The live simulation can keep moving the target while the peek is open.
  useLayoutEffect(() => {
    const el = copy.current, ring = outline.current;
    if (!el || !ring) return;
    const area = el.parentElement?.getBoundingClientRect();
    if (!area || !card.isConnected) return;
    const rect = card.getBoundingClientRect();
    const x = rect.left - area.left, y = rect.top - area.top;
    const right = area.width - x - rect.width;
    const space = Math.max(x, right) - 26;
    if (space < 138 || x >= area.width || right >= area.width ||
        y >= area.height || y + rect.height <= 0) {
      ring.hidden = el.hidden = true;
      return;
    }
    ring.hidden = el.hidden = false;
    Object.assign(ring.style, {
      left: x - 3 + "px", top: y - 3 + "px",
      width: rect.width + 6 + "px", height: rect.height + 6 + "px",
    });
    el.style.maxWidth = Math.min(314, space) + "px";
    const left = x > right ? x - 12 - el.offsetWidth : x + rect.width + 12;
    const top = y + (rect.height - el.offsetHeight) / 2;
    el.style.left = Math.round(left) + "px";
    el.style.top = Math.round(Math.max(56, Math.min(area.height - el.offsetHeight - 76, top))) + "px";
  });

  if (!keyboard && !ready) return null;
  return (
    <>
      <div aria-hidden="true" className="peek-ring" ref={outline} />
      <div aria-hidden="true" className="card-peek" ref={copy}>
        {(note.pinned || note.isTask) && (
          <div className="peek-label">
            {[note.pinned && "Pinned", note.isTask && (note.isCompleted ? "Completed" : "Task")].filter(Boolean).join(" · ")}
          </div>
        )}
        <div className={"peek-text" + (note.isCompleted ? " struck" : "")}>
          {(note.previewText ?? note.text).slice(0, 1000)}
        </div>
      </div>
    </>
  );
}
