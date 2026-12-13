import { checklistState } from "./markdownTasks.ts";
import { needsPlainText } from "./markdownSafety.ts";
import { fromMarkdown } from "mdast-util-from-markdown";
import { toString } from "mdast-util-to-string";
import type { Nodes } from "mdast";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { parseAuthoredJson } from "./authoredJson.ts";
import type { AtomicNote } from "./engine/types.ts";
import {
  clearBrowserLayout,
  withBrowserWriteLock,
} from "./layoutStore.ts";

const memoryFiles = new Map<string, string>();
export function day() {
  const d = new Date();
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-");
}
export type Files = Record<string, string>;
function multilineText(node: Nodes): string {
  if (node.type === "break") return "\n";
  if (!("children" in node)) return toString(node);
  return node.children
    .map((child, i, siblings) => {
      const previous = siblings[i - 1]?.position;
      const gap = previous && child.position
        ? Math.max(0, child.position.start.line - previous.end.line)
        : 0;
      return "\n".repeat(gap) + multilineText(child);
    })
    .join("");
}

function documentNote(id: string, markdown: string): AtomicNote {
  const raw = markdown.trim() || "Untitled note";
  const source = { id, date: id.slice(0, 10), markdown };
  const fallbackNote = () => ({ ...source, isTask: false, isCompleted: false,
    text: raw.replace(/\s+/g, " "), previewText: raw });
  if (needsPlainText(markdown)) return fallbackNote();
  try {
    const tree = fromMarkdown(markdown);
    const task = checklistState(markdown, tree);
    return { ...source, isTask: !!task, isCompleted: task?.completed ?? false,
      ...documentText(markdown, !!task, tree) };
  } catch {
    return fallbackNote();
  }
}

function documentText(markdown: string, isTask: boolean, tree: Nodes) {
  // Preserve word boundaries across list items and paragraph breaks. Flattening
  // a list with toString(list) concatenates the end of one item with the next.
  const text = multilineText(tree).trim();
  const preview = isTask ? text.replace(/^\[[ \txX]\](?:\s+|$)/, "").trim() : text;
  const fallback = isTask
    ? markdown.replace(/^\s*(?:[-*+]|\d+[.)])\s+\[[ \txX]\](?:\s+|$)/, "").trim()
    : markdown.trim();
  return {
    text: preview.replace(/\s+/g, " ") || fallback || "Untitled note",
    previewText: preview || undefined,
  };
}

export function parse(files: Files, previous?: readonly AtomicNote[]): AtomicNote[] {
  const prior = new Map(previous?.map((note) => [note.id, note]));
  const notes = new Map<string, AtomicNote>();
  function add(id: string, markdown: string) {
    const existing = prior.get(id);
    notes.set(id, existing?.markdown === markdown ? existing : documentNote(id, markdown));
  }
  // Keep old scratchpads intact. A document saved under its original line ID
  // supersedes just that entry, independent of filesystem enumeration order.
  for (const [date, body] of Object.entries(files)) {
    if (date.includes("@")) continue;
    body.split("\n").forEach((line, i) => {
      if (!line.trim()) return;
      const markdown = /^\s*[-*]\s+\[[ \txX]\]/.test(line)
        ? line
        : line.replace(/^\s*[-*]\s+/, "");
      const id = date + "@" + i;
      add(id, files[id] ?? markdown);
    });
  }
  for (const [id, markdown] of Object.entries(files)) {
    if (id.includes("@") && !notes.has(id)) add(id, markdown);
  }
  return [...notes.values()];
}
export function excerpt(text: string) {
  return text.length <= 140 ? text : text.slice(0, 137).trimEnd() + "…";
}
function hasLocalStorage(): boolean {
  return (
    typeof localStorage !== "undefined" &&
    typeof localStorage.getItem === "function" &&
    typeof localStorage.setItem === "function"
  );
}

function notesKey(dir: string) {
  return dir ? "lattice-notes:" + dir : "lattice-days";
}

function browserFiles(dir: string): Files {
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

type SpaceFiles = {
  files: Files;
  warnings: string[];
  native?: { opened: string; raw: string | null; error: string | null };
};

export async function loadSpace(dir: string): Promise<SpaceFiles> {
  if (!isTauri()) return { files: browserFiles(dir), warnings: [] };
  const [files, warnings, opened, raw, error] =
    await invoke<[Files, string[], string, string | null, string | null]>("read_space", { dir });
  if (!opened) throw new Error("Reopen this Space to verify its folder.");
  return { files, warnings, native: { opened, raw, error } };
}

export async function load(dir: string) {
  return (await loadSpace(dir)).files;
}

// A scratchpad line is saved as its own file. Guard both the absent destination
// and the original scratchpad so an external line insertion cannot change its ID.
export async function save(dir: string, date: string, body: string, snapshot?: Files, opened?: string) {
  const expected = snapshot?.[date] ?? null;
  const legacy = expected === null && /^\d{4}-\d{2}-\d{2}@\d+$/.test(date)
    ? date.slice(0, 10) : null;
  const expectedLegacy = legacy ? snapshot?.[legacy] ?? null : null;
  if (isTauri()) {
    await invoke("write_day", { dir, date, body, expected, expectedLegacy, opened });
    return;
  }
  await withBrowserWriteLock(dir, () => {
    const files = browserFiles(dir);
    if (snapshot && ((files[date] ?? null) !== expected ||
        (legacy && (files[legacy] ?? null) !== expectedLegacy))) {
      throw new Error("This note changed outside Lattice. Reopen the Space to see the latest copy.");
    }
    const serialized = JSON.stringify({ ...files, [date]: body });
    if (hasLocalStorage()) {
      localStorage.setItem(notesKey(dir), serialized);
    } else {
      memoryFiles.set(dir, serialized);
    }
  });
}

export async function eraseSpaceNotes(dir: string, expected: Files, expectedRaw?: string | null, opened?: string) {
  if (isTauri()) {
    await invoke("erase_space_notes", { dir, expected, expectedRaw: expectedRaw ?? null, opened });
    return;
  }
  await withBrowserWriteLock(dir, () => {
    const current = browserFiles(dir);
    const ids = Object.keys(current);
    if (!ids.length || ids.length !== Object.keys(expected).length ||
        ids.some((id) => current[id] !== expected[id])) {
      throw new Error("Notes changed. Reopen this Space and try again.");
    }
    clearBrowserLayout(dir, expectedRaw, () => {
      if (hasLocalStorage()) localStorage.removeItem(notesKey(dir));
      else memoryFiles.delete(dir);
    });
  });
}
