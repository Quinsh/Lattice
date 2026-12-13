import { parseAuthoredJson } from "./authoredJson.ts";
import type { Files } from "./storage.ts";

const memoryFiles = new Map<string, string>();
export function hasLocalStorage(): boolean {
  return (
    typeof localStorage !== "undefined" &&
    typeof localStorage.getItem === "function" &&
    typeof localStorage.setItem === "function" &&
    typeof localStorage.removeItem === "function"
  );
}

function notesKey(dir: string) {
  return dir ? "lattice-notes:" + dir : "lattice-days";
}

// The editor clears a recovery draft after an acknowledged save. A storage
// adapter that silently drops a write must not count as an acknowledgement.
export function writeVerified(key: string, value: string | null, label: string) {
  if (value === null) localStorage.removeItem(key);
  else localStorage.setItem(key, value);
  if (localStorage.getItem(key) !== value) {
    throw new Error("Couldn’t verify " + label + " in browser storage. Check available space and try again.");
  }
}

export function writeBrowserFiles(dir: string, serialized: string | null) {
  if (hasLocalStorage()) {
    writeVerified(notesKey(dir), serialized, "the notes");
  } else if (serialized === null) memoryFiles.delete(dir);
  else memoryFiles.set(dir, serialized);
}

export function browserFiles(dir: string): Files {
  const raw = hasLocalStorage()
    ? localStorage.getItem(notesKey(dir))
    : memoryFiles.get(dir);
  if (raw == null) return {};
  const files = parseAuthoredJson(raw);
  if (!files || typeof files !== "object" || Array.isArray(files) ||
      Object.values(files).some((value) => typeof value !== "string")) {
    throw new Error("The notes in browser storage are damaged. No changes were made.");
  }
  return files as Files;
}
