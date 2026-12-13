import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { findDraft, occupiedDrafts, type RecoveredDraft } from "./drafts";
import type { SpaceSession } from "./spaceSession";

type Options = {
  session: SpaceSession;
  loaded: boolean;
  afterErase: boolean;
  pop: string;
  switching: boolean;
  eraseStarted: RefObject<boolean>;
  review: (draft?: RecoveredDraft) => void;
  warn: (damaged?: boolean) => void;
};

// Review one draft at a time. A slow folder read can outlive several other
// windows' editors, so even the first lock check follows the file snapshot.
export function useDraftRecovery({
  session, loaded, afterErase, pop, switching, eraseStarted, review, warn,
}: Options) {
  const [checked, setChecked] = useState(false);
  const [draftCount, setDraftCount] = useState(0);
  const generation = useRef(0);
  const deferred = useRef(new Map<string, number>());
  const sequence = useRef(0);
  const ready = loaded && checked;

  async function scan(reason: "launch" | "review" | "count") {
    const token = ++generation.current;
    const current = () => generation.current === token && !eraseStarted.current;
    const launch = reason === "launch";
    try {
      const occupied = await occupiedDrafts(session.dir, session.folderIdentity);
      if (!current()) return;
      const { notes, layout } = session.snapshot();
      let damaged = false;
      const next = findDraft(session.dir, notes, layout, {
        occupied, deferred: deferred.current, folder: session.folderIdentity, damaged: () => { damaged = true; },
      });
      if (damaged && reason !== "count") warn(true);
      const automatic = launch && !next?.differentFolder && !next?.alternatePath && !afterErase && !pop && !switching;
      if (next && (automatic || reason === "review")) {
        const claimed = await next.backup.claim();
        if (!current()) {
          next.backup.releaseLock();
          return;
        }
        setDraftCount(next.remaining);
        if (claimed) return review(next);
      } else {
        setDraftCount(next ? next.remaining + 1 : 0);
      }
      if (reason === "review") review();
    } catch {
      if (current() && reason !== "count") warn();
    } finally {
      if (launch && current()) setChecked(true);
    }
  }

  useLayoutEffect(() => {
    if (!loaded) return;
    const refresh = () => void scan("count");
    if (!checked) {
      void scan("launch");
    } else if (!switching && (!pop || pop === "options")) {
      if (pop === "options" || draftCount) refresh();
      window.addEventListener("focus", refresh);
    }
    return () => {
      // A late claim must never replace a newly opened editor.
      ++generation.current;
      window.removeEventListener("focus", refresh);
    };
  }, [session, loaded, checked, switching, pop]);

  return {
    ready, draftCount, reviewDraft: () => void scan("review"),
    // Closing the editor releases its Web Lock. Count again on return.
    keptDraft: (key: string) => {
      deferred.current.set(key, sequence.current++);
      setDraftCount(count => count + 1);
    },
  };
}
