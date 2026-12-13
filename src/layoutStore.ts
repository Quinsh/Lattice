import { invoke, isTauri } from "@tauri-apps/api/core";
import { parseAuthoredJson } from "./authoredJson.ts";
import { browserFiles, hasLocalStorage, writeVerified } from "./browserFiles.ts";
import { waitForCache } from "./cacheQueue.ts";
import { unverifiedLine } from "./legacy.ts";
import { usableCoordinate } from "./engine/coordinates.ts";
import type {
  AtomicNote,
  NoteLayoutRecord,
  SemanticCacheFile,
  WorkspaceLayoutFile,
} from "./engine/types.ts";

const LAYOUT_KEY_PREFIX = "lattice-layout:";
const CACHE_KEY_PREFIX = "lattice-semantic-cache:";
const CACHE_DB_NAME = "lattice-cache";
const CACHE_STORE_NAME = "semantic-cache";
const LEGACY_ID_RE = /^\d{4}-\d{2}-\d{2}@(\d+)$/;

const memoryLayouts = new Map<string, string>();
const memoryCaches = new Map<string, string>();

function hasIndexedDb(): boolean {
  return typeof indexedDB !== "undefined" && typeof indexedDB.open === "function";
}

function layoutStorageKey(dir: string): string {
  return `${LAYOUT_KEY_PREFIX}${dir}`;
}

function cacheStorageKey(dir: string): string {
  return `${CACHE_KEY_PREFIX}${dir}`;
}

export function emptyLayout(): WorkspaceLayoutFile {
  return {
    version: 1,
    nextCaptureOrder: 1,
    notes: {},
  };
}

function maxCaptureOrder(notes: Record<string, NoteLayoutRecord>): number {
  let max = 0;
  for (const record of Object.values(notes)) {
    if (
      record &&
      typeof record.captureOrder === "number" &&
      Number.isFinite(record.captureOrder)
    ) {
      max = Math.max(max, Math.floor(record.captureOrder));
    }
  }
  return max;
}

function normalizeLayout(raw: unknown): WorkspaceLayoutFile {
  const invalid = () => new Error("The pin layout is damaged. Lattice left it unchanged.");
  if (!raw || typeof raw !== "object") throw invalid();
  const obj = raw as WorkspaceLayoutFile;
  if (obj.version !== 1) {
    throw new Error("Unsupported pin layout version. Lattice left it unchanged.");
  }
  if (!obj.notes || typeof obj.notes !== "object" || Array.isArray(obj.notes) ||
      !Number.isSafeInteger(obj.nextCaptureOrder) || obj.nextCaptureOrder < 1 ||
      obj.nextCaptureOrder >= Number.MAX_SAFE_INTEGER) {
    throw invalid();
  }
  const notes: Record<string, NoteLayoutRecord> = {};
  for (const [key, rec] of Object.entries(obj.notes)) {
    if (
      !rec || typeof rec !== "object" || key === "__proto__" ||
      rec.id !== key || typeof rec.date !== "string" ||
      typeof rec.pinned !== "boolean" ||
      !Number.isSafeInteger(rec.captureOrder) || rec.captureOrder < 0 ||
      rec.captureOrder >= Number.MAX_SAFE_INTEGER ||
      (rec.archivedAt !== undefined && (!Number.isSafeInteger(rec.archivedAt) || rec.archivedAt <= 0)) ||
      (rec.legacyLineHash !== undefined && (typeof rec.legacyLineHash !== "string" || !/^[a-f0-9]{16}$/.test(rec.legacyLineHash))) ||
      (rec.legacyOverride !== undefined && (rec.legacyOverride !== true || !rec.legacyLineHash)) ||
      (rec.createdAt !== undefined && !Number.isFinite(rec.createdAt)) ||
      (rec.updatedAt !== undefined && !Number.isFinite(rec.updatedAt)) ||
      ((rec.pinned || rec.x !== undefined || rec.y !== undefined) &&
        (!usableCoordinate(rec.x) || !usableCoordinate(rec.y)))
    ) {
      throw invalid();
    }
    // Keep other v1 metadata intact when editing a single record.
    const { z: _legacyDepth, ...record } = rec as NoteLayoutRecord & { z?: number };
    notes[key] = { ...record, createdAt: rec.createdAt ?? 0, updatedAt: rec.updatedAt ?? 0 };
  }
  return {
    ...obj,
    nextCaptureOrder: Math.max(maxCaptureOrder(notes) + 1, obj.nextCaptureOrder),
    notes,
  };
}

// Serialize read/compare/write across tabs where Web Locks is available.
// Without it the callback still runs synchronously within a single turn.
export async function withBrowserWriteLock(dir: string, write: () => void): Promise<void> {
  if (typeof window !== "undefined" && navigator.locks) {
    await navigator.locks.request("lattice-space:" + dir, write);
  } else {
    write();
  }
}

function readBrowserLayout(dir: string): string | null {
  const key = layoutStorageKey(dir);
  return hasLocalStorage() ? localStorage.getItem(key) : memoryLayouts.get(key) ?? null;
}

function writeBrowserLayout(dir: string, raw: string | null) {
  const key = layoutStorageKey(dir);
  if (hasLocalStorage()) {
    writeVerified(key, raw, "the layout");
  } else if (raw === null) {
    memoryLayouts.delete(key);
  } else {
    memoryLayouts.set(key, raw);
  }
}

function ensureCurrentLayout(actual: string | null, expected: string | null) {
  if (actual !== expected) {
    throw new Error("The pin layout changed. Reopen this Space before changing pins.");
  }
}

// Called inside the write lock. A concurrent archive protects its own
// document without making edits depend on unrelated pin or ordering changes.
export function assertActiveDocument(dir: string, id: string, lineHash?: string) {
  const raw = readBrowserLayout(dir);
  let archivedAt: unknown;
  if (lineHash !== undefined) {
    // A first override hides the journal row. Verify its *durable* identity,
    // even if the in-memory projection already contains a generated hash.
    let row: NoteLayoutRecord | undefined;
    try { if (raw) row = normalizeLayout(parseAuthoredJson(raw)).notes[id]; }
    catch { /* Missing and damaged bindings require the same recovery. */ }
    if (row?.date !== id.slice(0, 10) || row.legacyLineHash !== lineHash ||
        (!row.legacyOverride && !row.archivedAt)) throw new Error(unverifiedLine);
    archivedAt = row.archivedAt;
  } else {
    if (!raw || (!raw.includes("archivedAt") && !raw.includes("\\u"))) return;
    try { archivedAt = JSON.parse(raw)?.notes?.[id]?.archivedAt; }
    catch { return; } // Existing documents remain editable with a damaged layout.
  }
  if (typeof archivedAt === "number" && archivedAt > 0) {
    throw new Error("This note was archived in another window. Save a copy or reload the Space to restore it.");
  }
}

// Called inside the same browser write lock as the note snapshot check.
export function clearBrowserLayout(
  dir: string,
  expected: string | null | undefined,
  eraseNotes: () => void,
) {
  const raw = readBrowserLayout(dir);
  if (expected !== undefined) ensureCurrentLayout(raw, expected);
  writeBrowserLayout(dir, null);
  try {
    eraseNotes();
  } catch (err) {
    if (raw !== null) writeBrowserLayout(dir, raw);
    throw err;
  }
}

export async function loadLayoutSnapshot(dir: string, native?: {raw: string | null; error: string | null}) {
  if (native?.error) throw new Error(native.error);
  const raw = native ? native.raw : isTauri()
    ? await invoke<string | null>("read_layout", { dir })
    : readBrowserLayout(dir);
  if (raw === null) return { layout: emptyLayout(), raw };
  let parsed: unknown;
  try {
    parsed = parseAuthoredJson(raw);
  } catch {
    throw new Error("The pin layout is unreadable or has duplicate keys. Lattice left it unchanged.");
  }
  return { layout: normalizeLayout(parsed), raw };
}

export async function loadLayout(dir: string): Promise<WorkspaceLayoutFile> {
  return (await loadLayoutSnapshot(dir)).layout;
}

// Compare the exact source bytes, not a normalized or reserialized version.
// Callers advance their snapshot only after the write succeeds.
export async function saveLayout(
  dir: string,
  layout: WorkspaceLayoutFile,
  expectedRaw: string | null = null,
  opened?: string,
  scratchpads: Record<string, string> = {},
  absentOverrides: string[] = [],
): Promise<string> {
  const serialized = JSON.stringify(normalizeLayout(layout), null, 2);
  if (isTauri()) {
    await invoke("write_layout", { dir, body: serialized, expectedRaw, opened, scratchpads, absentOverrides });
  } else {
    await withBrowserWriteLock(dir, () => {
      ensureCurrentLayout(readBrowserLayout(dir), expectedRaw);
      const dates = Object.keys(scratchpads);
      if (dates.length || absentOverrides.length) {
        const files = browserFiles(dir);
        for (const id of absentOverrides) {
          if (Object.hasOwn(files, id)) throw new Error(id + ".md may override this scratchpad line. Reload this Space.");
        }
        for (const date of dates) {
          if (files[date] !== scratchpads[date]) throw new Error(date + ".md changed. Reload this Space to check its lines.");
        }
      }
      writeBrowserLayout(dir, serialized);
    });
  }
  return serialized;
}

function parseLegacyIndex(id: string): number | null {
  const match = LEGACY_ID_RE.exec(id);
  return match ? Number(match[1]) : null;
}

function compareNewNotes(a: AtomicNote, b: AtomicNote): number {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  const idxA = parseLegacyIndex(a.id);
  const idxB = parseLegacyIndex(b.id);
  if (idxA !== null && idxB !== null) return idxA - idxB;
  if (idxA !== null) return -1;
  if (idxB !== null) return 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function ensureCaptureOrders(
  notes: AtomicNote[],
  layout: WorkspaceLayoutFile,
): { layout: WorkspaceLayoutFile; dirty: boolean } {
  const missing = notes.filter(
    (note) => !Object.prototype.hasOwnProperty.call(layout.notes, note.id),
  );
  if (missing.length === 0) {
    return { layout, dirty: false };
  }

  const nextNotes: Record<string, NoteLayoutRecord> = { ...layout.notes };
  let nextOrder = Math.max(
    1,
    maxCaptureOrder(nextNotes) + 1,
    Number.isFinite(layout.nextCaptureOrder)
      ? Math.floor(layout.nextCaptureOrder)
      : 1,
  );

  const sortedMissing = [...missing].sort(compareNewNotes);
  const now = Date.now();
  for (const note of sortedMissing) {
    nextNotes[note.id] = {
      id: note.id,
      date: note.date,
      pinned: Boolean(note.pinned),
      captureOrder: nextOrder++,
      createdAt: now,
      updatedAt: now,
      ...(note.position
        ? {
            x: note.position.x,
            y: note.position.y,
          }
        : {}),
    };
  }

  return {
    layout: {
      ...layout,
      nextCaptureOrder: nextOrder,
      notes: nextNotes,
    },
    dirty: true,
  };
}

export function pinNote(
  layout: WorkspaceLayoutFile,
  id: string,
  date: string,
  x: number,
  y: number,
): WorkspaceLayoutFile {
  return pinNotesBatch(layout, [{ id, date, x, y }]);
}

export function pinNotesBatch(
  layout: WorkspaceLayoutFile,
  updates: Array<{ id: string; date: string; x: number; y: number }>,
): WorkspaceLayoutFile {
  if (!updates.length) return layout;
  const notes = { ...layout.notes };
  const now = Date.now();
  let nextCaptureOrder = layout.nextCaptureOrder;
  let checkedOrder = false;
  for (const { id, date, x, y } of updates) {
    const existing = notes[id];
    if (!existing && !checkedOrder) {
      nextCaptureOrder = Math.max(nextCaptureOrder, maxCaptureOrder(notes) + 1);
      checkedOrder = true;
    }
    notes[id] = {
      ...existing,
      id,
      date: existing?.date || date,
      x,
      y,
      pinned: true,
      captureOrder: existing?.captureOrder ?? nextCaptureOrder++,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
  }
  return { ...layout, nextCaptureOrder, notes };
}

export function unpinNote(
  layout: WorkspaceLayoutFile,
  id: string,
): WorkspaceLayoutFile {
  const existing = layout.notes[id];
  if (!existing) return layout;

  const { x: _x, y: _y, ...record } = existing;
  const updated = { ...record, pinned: false, updatedAt: Date.now() };

  return {
    ...layout,
    notes: {
      ...layout.notes,
      [id]: updated,
    },
  };
}

function parseSemanticCache(raw: string | null | undefined): SemanticCacheFile | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<SemanticCacheFile> | null;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      parsed.version !== 1 ||
      typeof parsed.modelRevision !== "string" ||
      typeof parsed.dimension !== "number" ||
      !parsed.entries ||
      typeof parsed.entries !== "object" ||
      Array.isArray(parsed.entries)
    ) {
      return null;
    }
    return parsed as SemanticCacheFile;
  } catch {
    return null;
  }
}

function openCacheDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(CACHE_DB_NAME, 1);
    let expired = false;
    const unavailable = () => {
      expired = true;
      clearTimeout(timer);
      reject(new Error("IndexedDB unavailable"));
    };
    const timer = setTimeout(unavailable, 1800);
    request.onblocked = unavailable;
    request.onerror = unavailable;
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(CACHE_STORE_NAME)) {
        db.createObjectStore(CACHE_STORE_NAME);
      }
    };
    request.onsuccess = () => {
      clearTimeout(timer);
      if (expired) return request.result.close();
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
  });
}

// Opening a database can succeed while another connection holds a conflicting
// transaction indefinitely. Bound reads, writes and deletes independently of
// the open timeout. Abort expired writes so they cannot overwrite a newer one.
async function cacheTransaction<T>(
  mode: IDBTransactionMode,
  operate: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openCacheDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(CACHE_STORE_NAME, mode);
      const request = operate(tx.objectStore(CACHE_STORE_NAME));
      const timer = setTimeout(() => {
        try { tx.abort(); } catch { /* Transaction already ended. */ }
        reject(new Error("Search cache transaction timed out."));
      }, 1800);
      tx.oncomplete = () => {
        clearTimeout(timer);
        resolve(request.result);
      };
      tx.onerror = tx.onabort = () => {
        clearTimeout(timer);
        reject(tx.error ?? new Error("Search cache transaction failed."));
      };
    });
  } finally {
    db.close();
  }
}

export async function loadSemanticCache(
  dir: string,
): Promise<SemanticCacheFile | null> {
  if (isTauri()) {
    const raw = await waitForCache(invoke<string | null>("read_semantic_cache", { dir }), 1800);
    return parseSemanticCache(raw ?? null);
  }
  const key = cacheStorageKey(dir);
  if (hasIndexedDb()) {
    try {
      const raw = await cacheTransaction("readonly", store => store.get(key));
      if (typeof raw === "string") return parseSemanticCache(raw);
    } catch {
      // Fall through to localStorage / memory fallback.
    }
  }
  if (hasLocalStorage()) {
    return parseSemanticCache(localStorage.getItem(key));
  }
  return parseSemanticCache(memoryCaches.get(key));
}

export async function saveSemanticCache(
  dir: string,
  cache: SemanticCacheFile,
): Promise<void> {
  const serialized = JSON.stringify(cache);
  if (isTauri()) {
    await invoke("write_semantic_cache", { dir, body: serialized });
    return;
  }
  const key = cacheStorageKey(dir);
  if (hasIndexedDb()) {
    try {
      await cacheTransaction("readwrite", store => store.put(serialized, key));
      if (hasLocalStorage()) localStorage.removeItem(key);
      return;
    } catch {
      // Keep limited localStorage space for authored documents and drafts.
      // A missing derived cache is safe to rebuild on the next open.
      throw new Error("Unable to save the local search cache.");
    }
  }
  if (hasLocalStorage()) {
    localStorage.setItem(key, serialized);
    return;
  }
  memoryCaches.set(key, serialized);
}

export async function clearSemanticCache(dir: string): Promise<void> {
  if (isTauri()) {
    await invoke("clear_semantic_cache", { dir });
    return;
  }
  const key = cacheStorageKey(dir);
  if (hasIndexedDb()) {
    try {
      await cacheTransaction("readwrite", store => store.delete(key));
    } catch {
      // Continue clearing fallback stores.
    }
  }
  if (hasLocalStorage()) {
    localStorage.removeItem(key);
  }
  memoryCaches.delete(key);
}
