import { loadSpace, parse, save, eraseSpaceNotes, type Files } from "./storage.ts";
import { emptyLayout, ensureCaptureOrders, loadLayoutSnapshot, saveLayout } from "./layoutStore.ts";
import type { AtomicNote, WorkspaceLayoutFile } from "./engine/types.ts";
import { bindLegacyLines, numberedRow, unverifiedLine, type LegacyConflict } from "./legacy.ts";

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

// One instance per opened Space. Authored writes run in order, independently
// of indexing. Only a successful write advances the corresponding disk snapshot.
export class SpaceSession {
  readonly dir: string;
  private files: Files = {};
  private scratchpads: Files = {};
  private opened?: string;
  private layoutRaw: string | null = null;
  private manualLayoutPending = false;
  private pending = Promise.resolve();
  private listeners = new Set<() => void>();
  private state: SpaceData = {
    notes: [], active: [], archived: [], layout: emptyLayout(), warnings: [], legacyConflicts: [], readOnlyLayout: false,
    layoutError: "", ready: false, loadError: "",
  };

  constructor(dir: string) {
    this.dir = dir;
  }

  snapshot = () => this.state;
  get folderIdentity() { return this.opened; }
  get hasUnsavedLayout() { return this.manualLayoutPending; }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private publish(next: Partial<SpaceData>) {
    this.state = { ...this.state, ...next };
    if (next.notes) {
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
      const notes = parse(data.files);
      const damaged = "error" in snapshot;
      const ordered = ensureCaptureOrders(notes, damaged ? emptyLayout() : snapshot.layout);
      const bound = bindLegacyLines(data.files, ordered.layout);
      const readOnlyLayout = damaged || bound.conflicts.length > 0;
      this.scratchpads = bound.days;
      this.layoutRaw = damaged ? null : snapshot.raw;
      this.files = data.files;
      this.opened = data.native?.opened;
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
    const snapshot = this.files;
    const firstOverride = !Object.hasOwn(snapshot, id) && numberedRow(id) !== undefined;
    // A recovered standalone draft can predate its journal. Reserve the empty
    // row before creating the document, so a failed write or crash cannot
    // leave an untracked override for a future journal entry.
    if (firstOverride && this.state.ready && !this.state.readOnlyLayout &&
        !this.state.layoutError && !this.state.layout.notes[id]) {
      const ordered = ensureCaptureOrders(parse({ [id]: value }), this.state.layout);
      const reserved = bindLegacyLines({ ...snapshot, [id]: value }, ordered.layout).layout;
      this.publish({ layout: reserved });
      this.persistLayout(reserved, true);
    }
    const writing = this.pending.then(async () => {
      if (!this.state.ready) throw new Error("This Space is unavailable.");
      if (this.state.layout.notes[id]?.archivedAt) {
        throw new Error("This note is archived. Restore it before editing or save a separate copy.");
      }
      if (this.state.legacyConflicts.some(c => !c.document && c.date + "@" + (c.line - 1) === id)) {
        throw new Error("This scratchpad line moved. Save a copy to protect the original.");
      }
      if (firstOverride && !this.layoutRaw) throw new Error(unverifiedLine);
      const files = { ...this.files, [id]: value };
      const notes = parse(files, this.state.notes);
      await save(this.dir, id, value, snapshot, this.opened);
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
    this.manualLayoutPending = true;
    this.publish({ layout });
    this.persistLayout(layout);
  }

  archive(id: string, hidden: boolean) {
    const { layout, notes, readOnlyLayout, ready } = this.state;
    const record = layout.notes[id];
    if (!ready || readOnlyLayout || !record || Boolean(record.archivedAt) === hidden) return false;
    const now = Date.now();
    const updated = { ...record, updatedAt: now };
    if (hidden) updated.archivedAt = now;
    else delete updated.archivedAt;
    const next = { ...layout, notes: { ...layout.notes, [id]: updated } };
    this.manualLayoutPending = true;
    this.publish({ notes, layout: next });
    this.persistLayout(next);
    return true;
  }

  retryLayout = () => {
    if (!this.state.readOnlyLayout && this.state.layoutError) this.persistLayout(this.state.layout);
  };

  private persistLayout(layout: WorkspaceLayoutFile, beforeOverride = false) {
    this.pending = this.pending.then(async () => {
      // A newer snapshot includes these changes, but may be queued *after*
      // the numbered document that needs its reservation first.
      if (!beforeOverride && layout !== this.state.layout) return;
      try {
        this.layoutRaw = await saveLayout(this.dir, layout, this.layoutRaw, this.opened, this.scratchpads);
        const completed = layout === this.state.layout && this.manualLayoutPending;
        if (completed) this.manualLayoutPending = false;
        if (completed || this.state.layoutError) this.publish({ layoutError: "", readOnlyLayout: false });
      } catch (reason) {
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
    await eraseSpaceNotes(this.dir, this.files, this.layoutRaw, this.opened);
  }
}
