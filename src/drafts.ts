import { hashContent } from "./engine/embedder.ts";
import type { AtomicNote, WorkspaceLayoutFile } from "./engine/types.ts";
import { day } from "./storage.ts";

type Draft = {
  id: string;
  baseHash: string | null;
  text: string;
  updated: number;
};
type Recovery = { key: string; raw: string; draft: Draft };

export const newNoteId = () => day() + "@" + crypto.randomUUID();
const prefix = (dir: string) => "lattice-draft:v1:" + JSON.stringify(dir) + ":";

// Every open editor owns a separate recovery record. Never overwrite or
// discard another window's newer copy, even if both reopened the same draft.
export class DraftBackup {
  private readonly dir: string;
  private readonly id: string;
  private baseHash: string | null;
  private key: string;
  private raw: string | null;

  constructor(dir: string, id: string, original?: string, recovery?: Recovery) {
    this.dir = dir;
    this.id = id;
    this.baseHash = original === undefined ? null : hashContent(original);
    this.key = recovery?.key ?? prefix(dir) + crypto.randomUUID();
    this.raw = recovery?.raw ?? null;
  }

  store(text: string): boolean {
    try {
      if (localStorage.getItem(this.key) !== this.raw) {
        this.key = prefix(this.dir) + crypto.randomUUID();
        this.raw = null;
      }
      const draft: Draft = { id: this.id, baseHash: this.baseHash, text, updated: Date.now() };
      const raw = JSON.stringify(draft);
      localStorage.setItem(this.key, raw);
      this.raw = raw;
      return true;
    } catch {
      return false;
    }
  }

  // While an in-place save awaits disk, the editor can already contain a
  // later revision. Rebase that draft only once its predecessor is durable.
  committed(saved: string, current: string, pending = false): boolean {
    this.baseHash = hashContent(saved);
    return saved === current && !pending ? this.clear() : this.store(current);
  }

  clear(): boolean {
    try {
      if (this.raw !== null && localStorage.getItem(this.key) === this.raw) {
        localStorage.removeItem(this.key);
      }
      this.raw = null;
      return true;
    } catch {
      return false;
    }
  }
}

export function findDraft(dir: string, notes: readonly AtomicNote[], layout?: WorkspaceLayoutFile) {
  const start = prefix(dir);
  let newest: Recovery | undefined;
  const byId = new Map(notes.map(n => [n.id, n.markdown]));
  for (let i = localStorage.length - 1; i >= 0; --i) {
    const key = localStorage.key(i);
    if (!key?.startsWith(start)) continue;
    const raw = localStorage.getItem(key);
    if (!raw) continue;
    try {
      const draft = JSON.parse(raw) as Draft;
      if (!draft || typeof draft.text !== "string" || !draft.text.trim() ||
          typeof draft.id !== "string" || !/^\d{4}-\d\d-\d\d@[\da-f-]{1,36}$/i.test(draft.id) ||
          !Number.isFinite(draft.updated) ||
          (draft.baseHash !== null && typeof draft.baseHash !== "string")) continue;
      if (byId.get(draft.id) === draft.text) {
        // A successful write may have reached disk just before a crash.
        if (localStorage.getItem(key) === raw) localStorage.removeItem(key);
        continue;
      }
      if (!newest || draft.updated > newest.draft.updated) newest = { key, raw, draft };
    } catch {
      // Preserve malformed records for manual recovery.
    }
  }
  if (!newest) return;
  const { draft } = newest;
  const current = byId.get(draft.id);
  // Archived notes still own their files. Recover a differing draft outside
  // the archive, even when it was authored against that same base text.
  const changed = !!layout?.notes[draft.id]?.archivedAt ||
    draft.baseHash !== (current === undefined ? null : hashContent(current));
  const id = changed ? newNoteId() : draft.id;
  return {
    id, text: draft.text, changed,
    backup: new DraftBackup(dir, id, changed ? undefined : current, newest),
  };
}

export type RecoveredDraft = NonNullable<ReturnType<typeof findDraft>>;
