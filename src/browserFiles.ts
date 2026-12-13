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

export function writeBrowserFiles(dir: string, serialized: string | null) {
  if (hasLocalStorage()) {
    if (serialized === null) localStorage.removeItem(notesKey(dir));
    else localStorage.setItem(notesKey(dir), serialized);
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
