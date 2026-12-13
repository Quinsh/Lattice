import { hasLocalStorage } from "./browserFiles.ts";

// Only the browser preview stores a whole Space in a localStorage entry. Each
// read/compare/write must run synchronously while the writer owns the lock.
const timeoutMs = 4_000;
const unavailable = () => new Error("Couldn’t lock browser storage. Check this browser’s storage settings and try again.");

export async function withBrowserWriteLock(dir: string, write: () => void): Promise<void> {
  if (typeof window === "undefined") return write(); // in-memory tests
  const commit = () => {
    if (!hasLocalStorage()) throw new Error("Browser storage is unavailable. Check your storage settings and try again.");
    write();
  };
  if (!navigator.locks?.request) return withDatabaseLock(commit);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(unavailable()), timeoutMs);
  try {
    await navigator.locks.request("lattice-space:" + dir, { signal: controller.signal }, commit);
  } finally {
    clearTimeout(timer);
  }
}

// A readwrite transaction excludes other writers on the same store across
// tabs. The store stays empty. The request callback runs under that lock,
// independently of the derived cache, and never after an acquisition timeout.
function withDatabaseLock(write: () => void): Promise<void> {
  return new Promise((resolve, reject) => {
    let db: IDBDatabase | undefined;
    let done = false;
    const finish = (error?: unknown) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      db?.close();
      if (error) reject(error);
      else resolve();
    };
    const fail = () => finish(unavailable());
    const timer = setTimeout(fail, timeoutMs);
    try {
      const open = indexedDB.open("lattice-writes", 1);
      open.onblocked = open.onerror = fail;
      open.onupgradeneeded = () => open.result.createObjectStore("writers");
      open.onsuccess = () => {
        db = open.result;
        if (done) return db.close();
        try {
          const tx = db.transaction("writers", "readwrite");
          tx.onabort = fail;
          tx.objectStore("writers").get(0).onsuccess = () => {
            if (done) return;
            // localStorage is the actual commit. A subsequent IDB abort
            // cannot undo it and must not cause a duplicate retry.
            try {
              write();
              finish();
            } catch (error) {
              finish(error || unavailable());
            }
          };
        } catch {
          fail();
        }
      };
    } catch {
      fail();
    }
  });
}
