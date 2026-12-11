import { invoke, isTauri } from "@tauri-apps/api/core";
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

function hasLocalStorage(): boolean {
  return (
    typeof localStorage !== "undefined" &&
    typeof localStorage.getItem === "function" &&
    typeof localStorage.setItem === "function" &&
    typeof localStorage.removeItem === "function"
  );
}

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
  if (!raw || typeof raw !== "object") return emptyLayout();
  const obj = raw as Partial<WorkspaceLayoutFile>;
  const rawNotes =
    obj.notes && typeof obj.notes === "object" && !Array.isArray(obj.notes)
      ? obj.notes
      : {};
  const notes: Record<string, NoteLayoutRecord> = {};
  for (const [key, value] of Object.entries(rawNotes)) {
    if (!value || typeof value !== "object") continue;
    const rec = value as Partial<NoteLayoutRecord>;
    if (
      typeof rec.id !== "string" ||
      typeof rec.date !== "string" ||
      typeof rec.captureOrder !== "number" ||
      !Number.isFinite(rec.captureOrder)
    ) {
      continue;
    }
    notes[key] = {
      id: rec.id,
      date: rec.date,
      pinned: Boolean(rec.pinned),
      captureOrder: Math.floor(rec.captureOrder),
      createdAt:
        typeof rec.createdAt === "number" && Number.isFinite(rec.createdAt)
          ? rec.createdAt
          : 0,
      updatedAt:
        typeof rec.updatedAt === "number" && Number.isFinite(rec.updatedAt)
          ? rec.updatedAt
          : 0,
      ...(typeof rec.x === "number" && Number.isFinite(rec.x) ? { x: rec.x } : {}),
      ...(typeof rec.y === "number" && Number.isFinite(rec.y) ? { y: rec.y } : {}),
      ...(typeof rec.z === "number" && Number.isFinite(rec.z) ? { z: rec.z } : {}),
    };
  }
  const minNext = maxCaptureOrder(notes) + 1;
  const declaredNext =
    typeof obj.nextCaptureOrder === "number" &&
    Number.isFinite(obj.nextCaptureOrder)
      ? Math.floor(obj.nextCaptureOrder)
      : 1;
  return {
    version: 1,
    nextCaptureOrder: Math.max(1, minNext, declaredNext),
    notes,
  };
}

function parseLayoutJson(raw: string | null | undefined): WorkspaceLayoutFile {
  if (!raw) return emptyLayout();
  try {
    return normalizeLayout(JSON.parse(raw));
  } catch {
    return emptyLayout();
  }
}

export async function loadLayout(dir: string): Promise<WorkspaceLayoutFile> {
  if (isTauri()) {
    const raw = await invoke<string | null>("read_layout", { dir });
    return parseLayoutJson(raw);
  }
  const key = layoutStorageKey(dir);
  if (hasLocalStorage()) {
    return parseLayoutJson(localStorage.getItem(key));
  }
  return parseLayoutJson(memoryLayouts.get(key));
}

export async function saveLayout(
  dir: string,
  layout: WorkspaceLayoutFile,
): Promise<void> {
  const serialized = JSON.stringify(layout, null, 2);
  if (isTauri()) {
    await invoke("write_layout", { dir, body: serialized });
    return;
  }
  const key = layoutStorageKey(dir);
  if (hasLocalStorage()) {
    localStorage.setItem(key, serialized);
    return;
  }
  memoryLayouts.set(key, serialized);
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
            z: note.position.z,
          }
        : {}),
    };
  }

  return {
    layout: {
      version: 1,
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
  const existing = layout.notes[id];
  const now = Date.now();
  if (existing) {
    return {
      ...layout,
      notes: {
        ...layout.notes,
        [id]: {
          ...existing,
          date: existing.date || date,
          x,
          y,
          pinned: true,
          updatedAt: now,
        },
      },
    };
  }

  const nextOrder = Math.max(
    1,
    maxCaptureOrder(layout.notes) + 1,
    Number.isFinite(layout.nextCaptureOrder)
      ? Math.floor(layout.nextCaptureOrder)
      : 1,
  );
  return {
    version: 1,
    nextCaptureOrder: nextOrder + 1,
    notes: {
      ...layout.notes,
      [id]: {
        id,
        date,
        x,
        y,
        pinned: true,
        captureOrder: nextOrder,
        createdAt: now,
        updatedAt: now,
      },
    },
  };
}

export function pinNotesBatch(
  layout: WorkspaceLayoutFile,
  updates: Array<{ id: string; date: string; x: number; y: number }>,
): WorkspaceLayoutFile {
  if (!updates.length) return layout;
  let current = layout;
  for (const u of updates) {
    current = pinNote(current, u.id, u.date, u.x, u.y);
  }
  return current;
}

export function unpinNote(
  layout: WorkspaceLayoutFile,
  id: string,
): WorkspaceLayoutFile {
  const existing = layout.notes[id];
  if (!existing) return layout;

  const updated: NoteLayoutRecord = {
    id: existing.id,
    date: existing.date,
    pinned: false,
    captureOrder: existing.captureOrder,
    createdAt: existing.createdAt,
    updatedAt: Date.now(),
  };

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
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(CACHE_STORE_NAME)) {
        db.createObjectStore(CACHE_STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB open failed"));
  });
}

async function idbGet(key: string): Promise<string | null> {
  const db = await openCacheDb();
  try {
    return await new Promise<string | null>((resolve, reject) => {
      const tx = db.transaction(CACHE_STORE_NAME, "readonly");
      const store = tx.objectStore(CACHE_STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => {
        resolve(typeof req.result === "string" ? req.result : null);
      };
      req.onerror = () => reject(req.error ?? new Error("IndexedDB get failed"));
    });
  } finally {
    db.close();
  }
}

async function idbPut(key: string, value: string): Promise<void> {
  const db = await openCacheDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(CACHE_STORE_NAME, "readwrite");
      const store = tx.objectStore(CACHE_STORE_NAME);
      store.put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB put failed"));
      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB put aborted"));
    });
  } finally {
    db.close();
  }
}

async function idbDelete(key: string): Promise<void> {
  const db = await openCacheDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(CACHE_STORE_NAME, "readwrite");
      const store = tx.objectStore(CACHE_STORE_NAME);
      store.delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB delete failed"));
      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB delete aborted"));
    });
  } finally {
    db.close();
  }
}

export async function loadSemanticCache(
  dir: string,
): Promise<SemanticCacheFile | null> {
  if (isTauri()) {
    const raw = await invoke<string | null>("read_semantic_cache", { dir });
    return parseSemanticCache(raw);
  }
  const key = cacheStorageKey(dir);
  if (hasIndexedDb()) {
    try {
      const raw = await idbGet(key);
      if (raw !== null) return parseSemanticCache(raw);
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
      await idbPut(key, serialized);
      return;
    } catch {
      // Fall through to localStorage / memory fallback.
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
      await idbDelete(key);
    } catch {
      // Continue clearing fallback stores.
    }
  }
  if (hasLocalStorage()) {
    localStorage.removeItem(key);
  }
  memoryCaches.delete(key);
}
