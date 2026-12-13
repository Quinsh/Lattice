import { loadSpace, parse, save, eraseSpaceNotes, type Files } from "./storage.ts";
import type { SpaceIdentity } from "./spaces.ts";
import { emptyLayout, ensureCaptureOrders, loadLayoutSnapshot, saveLayout } from "./layoutStore.ts";
import type { AtomicNote, WorkspaceLayoutFile } from "./engine/types.ts";
import {
  bindChangedRows, bindLegacyLines, expectedLineHash, numberedRow, originalLines, reserveOverride,
  type LegacyConflict,
} from "./legacy.ts";

export function message(reason: unknown) {
  return reason instanceof Error ? reason.message : String(reason);
}

type SpaceData = {
  notes: AtomicNote[];
  active: AtomicNote[];
  archived: AtomicNote[];
  layout: WorkspaceLayoutFile;
  warnings: string[];
  legacyConflicts: LegacyConflict[];
  readOnlyLayout: boolean;
  layoutError: string;
  ready: boolean;
  loadError: string;
};

type Reservation = { id: string; result?: "saved" | "archived" };

// One instance per opened Space. Authored writes run in order, independently
// of indexing. Only a successful write advances the corresponding disk snapshot.
export class SpaceSession {
  readonly dir: string;
  private files: Files = {};
  private scratchpads: Files = {};
  private unavailable = new Set<string>();
  private changedRows = new Map<string, string>();
  private readonly identity: SpaceIdentity;
  private layoutRaw: string | null = null;
  private manualLayoutPending = false;
  private pending = Promise.resolve();
  private listeners = new Set<() => void>();
  private state: SpaceData = {
    notes: [], active: [], archived: [], layout: emptyLayout(), warnings: [], legacyConflicts: [], readOnlyLayout: false,
    layoutError: "", ready: false, loadError: "",
  };

  constructor(dir: string, root?: string) {
    this.dir = dir;
    this.identity = { root };
  }

  snapshot = () => this.state;
  get folderIdentity() { return this.identity.opened; }
  get originalLines() { return originalLines(this.scratchpads, this.files, this.unavailable); }
  get hasUnsavedLayout() { return this.manualLayoutPending; }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private publish(next: Partial<SpaceData>) {
    this.state = { ...this.state, ...next };
    if (next.notes) {
      // A successful save reparses the full Space. Keep older journal
      // lines out of the revision's slot until an explicit reload.
      if (this.unavailable.size) this.state.notes = next.notes.filter(n => !this.unavailable.has(n.id));
      const { notes, layout } = this.state;
      this.state.active = notes.filter(note => !layout.notes[note.id]?.archivedAt);
      this.state.archived = notes.filter(note => layout.notes[note.id]?.archivedAt)
        .sort((a, b) => layout.notes[b.id].archivedAt! - layout.notes[a.id].archivedAt!);
    }
    for (const listener of this.listeners) listener();
  }

  async open(signal?: AbortSignal) {
    try {
      const data = await loadSpace(this.dir);
      const snapshot = await loadLayoutSnapshot(this.dir, data.native).catch(reason => ({ error: message(reason) }));
      if (signal?.aborted) return;
      const damaged = "error" in snapshot;
      const notes = parse(data.files, undefined, damaged ? undefined : snapshot.layout);
      const ordered = ensureCaptureOrders(notes, damaged ? emptyLayout() : snapshot.layout);
      const bound = bindLegacyLines(data.files, ordered.layout);
      const readOnlyLayout = damaged || bound.conflicts.length > 0;
      this.scratchpads = bound.days;
      this.unavailable = bound.unavailable;
      if (this.unavailable.size) data.warnings.push(this.unavailable.size === 1
        ? "A numbered note is missing or unfinished. Restore the file and reload, or copy the original line."
        : this.unavailable.size + " numbered notes are missing or unfinished. Restore the files and reload, or copy the original lines.");
      this.changedRows = bound.changed;
      this.layoutRaw = damaged ? null : snapshot.raw;
      this.files = data.files;
      this.identity.opened = data.native?.opened;
      this.publish({
        notes, layout: bound.layout, warnings: data.warnings, readOnlyLayout, legacyConflicts: bound.conflicts,
        layoutError: damaged ? snapshot.error : bound.conflicts.length
          ? "A daily scratchpad changed. Check the affected lines before restoring the original layout." : "", ready: true,
      });
      if (!readOnlyLayout && (ordered.dirty || bound.layout !== ordered.layout)) this.persistLayout(bound.layout);
    } catch (reason) {
      this.publish({ loadError: message(reason) });
    }
  }

  write(id: string, value: string) {
    if (this.unavailable.has(id)) {
      return Promise.reject(new Error("The numbered note is unavailable. Reload or save a separate copy."));
    }
    const snapshot = this.files;
    const claim: Reservation | undefined = !Object.hasOwn(snapshot, id) && numberedRow(id) !== undefined
      ? { id } : undefined;
    // Reserve the row before creating an override. A fingerprint alone
    // cannot distinguish a normal row edit from a missing separate file.
    if (claim && this.state.ready && !this.state.readOnlyLayout &&
        !this.state.layoutError && !this.state.layout.notes[id]?.archivedAt) {
      const layout = this.state.layout.notes[id] ? this.state.layout
        : ensureCaptureOrders(parse({ [id]: value }), this.state.layout).layout;
      const row = layout.notes[id];
      const hash = expectedLineHash(id, snapshot[id.slice(0, 10)] ?? null);
      if (row.date === id.slice(0, 10) && (!row.legacyOverride || row.legacyLineHash === hash)) {
        const reserved = reserveOverride(layout, id, hash);
        this.publish({ layout: reserved });
        this.persistLayout(reserved, claim);
      }
    }
    const writing = this.pending.then(async () => {
      if (!this.state.ready) throw new Error("This Space is unavailable.");
      if (this.state.layout.notes[id]?.archivedAt) {
        throw new Error("This note is archived. Restore it before editing or save a separate copy.");
      }
      if (this.state.legacyConflicts.some(c => !c.document && c.date + "@" + (c.line - 1) === id)) {
        throw new Error("This scratchpad line moved. Save a copy to protect the original.");
      }
      // Another editor can reserve this same row and finish a revision
      // which subsequently goes offline. Matching its hash is insufficient.
      if (claim && claim.result !== "saved") {
        if (claim.result === "archived") throw new Error("This note was archived in another window. Save as copy or reload this Space.");
        throw new Error("The scratchpad line changed or couldn’t be verified. Reload this Space or use Save as copy.");
      }
      const files = { ...this.files, [id]: value };
      const notes = parse(files, this.state.notes, this.state.layout);
      await save(this.dir, id, value, snapshot, this.identity);
      // A pin may have moved while the native write was in progress.
      const ordered = ensureCaptureOrders(notes, this.state.layout);
      this.files = files;
      this.publish({ notes, layout: ordered.layout });
      if (ordered.dirty && !this.state.readOnlyLayout) this.persistLayout(ordered.layout);
    });
    // Paper presents any error and keeps its draft open for retry.
    this.pending = writing.catch(() => {});
    return writing;
  }

  updateLayout(layout: WorkspaceLayoutFile) {
    if (!this.state.ready || this.state.readOnlyLayout || layout === this.state.layout) return;
    for (const id of this.unavailable) {
      if (layout.notes[id] !== this.state.layout.notes[id]) return;
    }
    layout = bindChangedRows(layout, this.changedRows);
    this.manualLayoutPending = true;
    this.publish({ layout });
    this.persistLayout(layout);
  }

  archive(id: string, hidden: boolean) {
    const { layout, notes, readOnlyLayout, ready } = this.state;
    const record = layout.notes[id];
    if (!ready || readOnlyLayout || !record || this.unavailable.has(id) || Boolean(record.archivedAt) === hidden) return false;
    const now = Date.now();
    const updated = { ...record, updatedAt: now };
    if (hidden) updated.archivedAt = now;
    else delete updated.archivedAt;
    const next = bindChangedRows({ ...layout, notes: { ...layout.notes, [id]: updated } }, this.changedRows);
    this.manualLayoutPending = true;
    this.publish({ notes, layout: next });
    this.persistLayout(next);
    return true;
  }

  retryLayout = () => {
    if (!this.state.readOnlyLayout && this.state.layoutError) this.persistLayout(this.state.layout);
  };

  // A different window may have moved an unrelated pin. Only mark the
  // currently verified row. Keep our snapshot stale so a later local pin
  // cannot overwrite the other window's changes.
  private async reserveOnNewerLayout(claim: Reservation, hash: string) {
    const { id } = claim;
    const { raw, layout } = await loadLayoutSnapshot(this.dir);
    if (raw === this.layoutRaw) return false;
    const row = layout.notes[id];
    if (row?.archivedAt) claim.result = "archived";
    if (row && !row.archivedAt && !row.legacyOverride && row.date === id.slice(0, 10) && row.legacyLineHash === hash) {
      await saveLayout(this.dir, reserveOverride(layout, id, hash), raw, this.identity, this.scratchpads, [id]);
      claim.result = "saved";
    }
    return true;
  }

  private persistLayout(layout: WorkspaceLayoutFile, beforeOverride?: Reservation) {
    this.pending = this.pending.then(async () => {
      // A newer snapshot includes these changes, but may be queued *after*
      // the numbered document that needs its reservation first.
      if (!beforeOverride && layout !== this.state.layout) return;
      try {
        const absent = [];
        for (const [id, hash] of this.changedRows) {
          if (layout.notes[id]?.legacyLineHash === hash && !Object.hasOwn(this.files, id)) absent.push(id);
        }
        if (beforeOverride && !absent.includes(beforeOverride.id)) absent.push(beforeOverride.id);
        this.layoutRaw = await saveLayout(this.dir, layout, this.layoutRaw, this.identity, this.scratchpads, absent);
        if (beforeOverride) beforeOverride.result = "saved";
        for (const id of absent) this.changedRows.delete(id);
        const completed = layout === this.state.layout && this.manualLayoutPending;
        if (completed) this.manualLayoutPending = false;
        if (completed || this.state.layoutError) this.publish({ layoutError: "", readOnlyLayout: false });
      } catch (reason) {
        if (beforeOverride && this.layoutRaw && !this.manualLayoutPending) {
          try {
            if (await this.reserveOnNewerLayout(beforeOverride, layout.notes[beforeOverride.id].legacyLineHash!)) return;
          } catch {
            // Leave this claim unverified. The editor can save a copy.
            return;
          }
        }
        // Generating capture order can fail on first open of a read-only
        // folder. Never trap the user here for automatic metadata alone.
        // An intervening drag or archive still needs Retry or explicit Reload.
        this.publish({ layoutError: message(reason), readOnlyLayout: !this.manualLayoutPending });
      }
    });
  }

  async flush() {
    // A note write may enqueue the capture-order write before it resolves.
    let last;
    do {
      last = this.pending;
      await last;
    } while (last !== this.pending);
    if (this.state.layoutError && !this.state.readOnlyLayout) {
      throw new Error("Unsaved layout. Retry saving or reload this Space before switching.");
    }
  }

  async erase() {
    await this.flush();
    if (!this.state.ready || this.state.warnings.length || this.state.readOnlyLayout) {
      throw new Error("Reload the complete Space before erasing.");
    }
    await eraseSpaceNotes(this.dir, this.files, this.layoutRaw, this.identity);
  }
}
