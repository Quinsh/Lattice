import { hashContent } from "./engine/embedder.ts";
import type { AtomicNote, WorkspaceLayoutFile } from "./engine/types.ts";
import { day } from "./storage.ts";
import { parseAuthoredJson } from "./authoredJson.ts";

type Draft = {
  id: string;
  baseHash: string | null;
  journalHash?: string;
  folder?: string;
  // An attempted copy uses the new document ID and no prior text. Preserve
  // the source scope until success, even on a same-path folder replacement.
  copyTo?: string | null;
  text: string;
  updated: number;
};
type Recovery = { key: string; raw: string; draft: Draft; differentFolder: boolean; alternatePath: boolean };
type DraftScan = {
  occupied?: ReadonlySet<string>;
  deferred?: ReadonlyMap<string, number>;
  folder?: string;
  damaged?: () => void;
};

export const newNoteId = () => day() + "@" + crypto.randomUUID();
const draftPrefix = "lattice-draft:v1:";
const prefix = (dir: string) => draftPrefix + JSON.stringify(dir) + ":";

// A recovery record belongs to an open editor until that editor goes away.
// Browser-managed locks disappear after a crash and need no expiry timestamp.
export async function occupiedDrafts(dir: string, folder?: string) {
  const occupied = new Set<string>();
  if (typeof window === "undefined") return occupied;
  let timer: number | undefined;
  try {
    if (!navigator.locks?.query) return occupied;
    const locks = await Promise.race([
      navigator.locks.query(),
      new Promise<undefined>(resolve => { timer = window.setTimeout(resolve, 300); }),
    ]);
    for (const { name } of locks?.held ?? []) {
      if (name?.startsWith(folder ? draftPrefix : prefix(dir))) occupied.add(name);
    }
  } catch { /* The storage listener below also covers unavailable Web Locks. */ }
  finally { clearTimeout(timer); }
  return occupied;
}

// Every open editor owns a separate recovery record. Never overwrite or
// discard another window's newer copy, even if both reopened the same draft.
export class DraftBackup {
  private readonly dir: string;
  private readonly id: string;
  private baseHash: string | null;
  private key: string;
  private raw: string | null;
  private readonly folder?: string;
  private readonly journalHash?: string;
  private originalScope?: Pick<Draft, "folder" | "id" | "baseHash" | "copyTo" | "journalHash">;
  private copyId?: string;
  private release?: () => void;

  constructor(dir: string, id: string, original?: string, folder?: string,
              { journalHash, recovery }: { journalHash?: string; recovery?: Recovery } = {}) {
    this.dir = dir;
    this.id = id;
    this.folder = folder;
    this.journalHash = journalHash;
    if (recovery?.differentFolder) {
      // Editing a mismatched draft must not silently transfer it to the
      // replacement directory before the user has saved a separate copy.
      const { folder, id, baseHash, copyTo, journalHash } = recovery.draft;
      this.originalScope = { folder, id, baseHash, copyTo, journalHash };
    } else if (recovery?.draft.copyTo !== undefined) {
      this.copyId = id;
    }
    this.baseHash = original === undefined ? null : hashContent(original);
    this.key = recovery?.key ?? prefix(dir) + crypto.randomUUID();
    this.raw = recovery?.raw ?? null;
  }

  private reserve(): Promise<boolean> {
    if (this.release) return Promise.resolve(true);
    // No lock API in some WebViews. The storage listener and per-writer
    // record fork below remain active in those environments.
    if (!navigator.locks?.request) return Promise.resolve(true);
    const done = new Promise<void>(resolve => { this.release = resolve; });
    return new Promise(resolve => {
      const timer = window.setTimeout(() => resolve(false), 500);
      const ready = (available: boolean) => {
        clearTimeout(timer);
        resolve(available);
      };
      try {
        void navigator.locks.request(this.key, { ifAvailable: true }, lock => {
          ready(!!lock);
          if (lock) return done;
        }).catch(() => ready(true));
      } catch { ready(true); }
    });
  }

  releaseLock() {
    this.release?.();
    this.release = undefined;
  }

  get reviewKey() { return this.key; }

  // A lock query is only a snapshot. Two windows may both have selected
  // this record. Claim it and check that it still exists before showing it.
  async claim() {
    if (await this.reserve()) {
      try {
        if (this.raw !== null && localStorage.getItem(this.key) === this.raw) return true;
      } catch { /* Never display a record we can no longer verify. */ }
    }
    this.releaseLock();
    return false;
  }

  watch(current: () => string, failed: (error: boolean) => void) {
    void this.reserve();
    // Cover simultaneous opens and browsers without Web Locks. If another
    // window replaced or discarded our live record, fork before it is lost.
    const verify = () => {
      if (this.raw === null) return;
      try {
        if (localStorage.getItem(this.key) !== this.raw) failed(!this.store(current()));
      } catch { failed(true); }
    };
    const changed = (e: StorageEvent) => {
      if (e.key === null || e.key === this.key) verify();
    };
    const hide = () => { verify(); this.releaseLock(); };
    const show = () => { void this.reserve(); verify(); };
    window.addEventListener("storage", changed);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", show);
    return () => {
      window.removeEventListener("storage", changed);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", show);
      this.releaseLock();
    };
  }

  store(text: string): boolean {
    try {
      if (localStorage.getItem(this.key) !== this.raw) {
        this.key = prefix(this.dir) + crypto.randomUUID();
        this.raw = null;
        if (this.release) {
          this.releaseLock();
          void this.reserve();
        }
      }
      const draft: Draft = {
        id: this.id, baseHash: this.baseHash, folder: this.folder, journalHash: this.journalHash,
        ...this.originalScope,
        ...(this.copyId && { id: this.copyId, baseHash: null, journalHash: undefined, copyTo: this.folder ?? null }),
        text, updated: Date.now(),
      };
      const raw = JSON.stringify(draft);
      localStorage.setItem(this.key, raw);
      if (localStorage.getItem(this.key) !== raw) return false;
      this.raw = raw;
      return true;
    } catch {
      return false;
    }
  }

  // A failed file write must never send a user back to the map with
  // an unverified or older backup. Avoid rewriting an intact record when
  // the WebView has run out of space.
  retain(text: string): boolean {
    const intact = () => this.raw !== null && localStorage.getItem(this.key) === this.raw;
    try {
      if (this.raw && intact()) {
        const saved: Draft = JSON.parse(this.raw);
        if (saved.text === text && (!this.copyId ||
            (saved.id === this.copyId && saved.copyTo === (this.folder ?? null)))) return true;
      }
      return this.store(text);
    } catch {
      return false;
    }
  }

  // Save as copy changes the destination of every subsequent retry. Record
  // that decision before sending the write, even if its reply never arrives.
  prepareCopy(id: string, text: string) {
    this.copyId = id;
    return this.retain(text);
  }

  // While an in-place save awaits disk, the editor can already contain a
  // later revision. Rebase that draft only once its predecessor is durable.
  committed(saved: string, current: string, pending = false): boolean {
    this.originalScope = undefined;
    this.copyId = undefined;
    this.baseHash = hashContent(saved);
    return saved === current && !pending ? this.clear() : this.store(current);
  }

  clear(): boolean {
    try {
      if (this.raw !== null && localStorage.getItem(this.key) === this.raw) {
        localStorage.removeItem(this.key);
        if (localStorage.getItem(this.key) === this.raw) return false;
      }
      this.raw = null;
      return true;
    } catch {
      return false;
    }
  }
}

export function findDraft(dir: string, notes: readonly AtomicNote[], layout?: WorkspaceLayoutFile,
                          { occupied, deferred, folder, damaged }: DraftScan = {}) {
  const start = prefix(dir);
  let newest: Recovery | undefined;
  let priority = Infinity;
  let count = 0;
  let byId: Map<string, AtomicNote> | undefined;
  // Discovery is read-only. Even a preexisting match can be an Undo while
  // another editor is saving. A slow folder snapshot cannot prove durability.
  const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
  for (const key of keys) {
    if (!key?.startsWith(folder ? draftPrefix : start) || occupied?.has(key)) continue;
    const alternatePath = !key.startsWith(start);
    const raw = localStorage.getItem(key);
    if (raw === null) continue;
    try {
      const draft = parseAuthoredJson(raw) as Draft;
      // A Mac folder selected by its absolute path can be the same default
      // Space previously addressed by "". Never cross paths on name alone.
      if (alternatePath && draft?.folder !== folder && draft?.copyTo !== folder) continue;
      if (!draft || typeof draft.text !== "string" ||
          typeof draft.id !== "string" || !draft.id ||
          (draft.folder !== undefined && typeof draft.folder !== "string") ||
          (draft.journalHash !== undefined && typeof draft.journalHash !== "string") ||
          (draft.copyTo !== undefined && draft.copyTo !== null && typeof draft.copyTo !== "string") ||
          !Number.isFinite(draft.updated) ||
          (draft.baseHash !== null && typeof draft.baseHash !== "string")) {
        if (!alternatePath) damaged?.();
        continue;
      }
      if (!draft.text.trim()) continue;
      byId ??= new Map(notes.map(n => [n.id, n]));
      // Older backups have no native folder identity. Keep their existing
      // recovery path. A same-named replacement must never prune a scoped one.
      const attemptedCopy = draft.copyTo !== undefined;
      const sameTarget = draft.copyTo === (folder ?? null);
      const differentFolder = (draft.folder !== undefined && folder !== draft.folder) ||
        (attemptedCopy && !sameTarget);
      // After a failed write the loaded text can be older than the file.
      // Honor an explicit Keep draft even if Undo returned to that snapshot.
      const order = deferred?.get(key);
      const target = byId.get(draft.id);
      if (order === undefined && (attemptedCopy ? sameTarget : !differentFolder) &&
          target?.markdown === draft.text && target.journalHash === draft.journalHash) continue;
      ++count;
      // Explicitly deferred records go to the end of this session's queue.
      // Keep the original order and ownership rules for all other drafts.
      const rank = order !== undefined ? 3 + order : differentFolder ? 2 : alternatePath ? 1 : 0;
      if (!newest || rank < priority || (rank === priority && draft.updated > newest.draft.updated)) {
        newest = { key, raw, draft, differentFolder, alternatePath };
        priority = rank;
      }
    } catch {
      // Preserve malformed records and report only the selected path.
      if (!alternatePath) damaged?.();
    }
  }
  if (!newest) return;
  const { draft } = newest;
  const target = byId?.get(draft.id);
  const current = target?.markdown;
  // Archived notes still own their files. Recover a differing draft outside
  // the archive, even when it was authored against that same base text.
  // An equal-text recovery must stay dirty until explicitly saved or
  // discarded. Never let it overwrite the file that failed validation.
  const copy = draft.copyTo !== undefined || (deferred?.has(newest.key) === true && current === draft.text);
  const changed = (newest.differentFolder && draft.copyTo !== (folder ?? null)) ||
    // A raw bullet and indentation disappear in the editor. A matching
    // editor body cannot authenticate a row, including on older backups.
    draft.journalHash !== target?.journalHash ||
    !/^\d{4}-\d\d-\d\d@[\da-f-]{1,36}$/i.test(draft.id) ||
    !!layout?.notes[draft.id]?.archivedAt ||
    (current === undefined && !!layout?.notes[draft.id]?.legacyOverride) ||
    (copy ? current !== undefined : draft.baseHash !== (current === undefined ? null : hashContent(current)));
  const id = changed ? newNoteId() : draft.id;
  return {
    id, text: draft.text, changed, copy, differentFolder: newest.differentFolder,
    alternatePath: newest.alternatePath, remaining: count - 1,
    backup: new DraftBackup(dir, id, changed ? undefined : current, folder, {
      recovery: newest, journalHash: changed ? undefined : target?.journalHash,
    }),
  };
}

export type RecoveredDraft = NonNullable<ReturnType<typeof findDraft>>;
