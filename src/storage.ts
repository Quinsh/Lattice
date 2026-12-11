import { fromMarkdown } from "mdast-util-from-markdown";
import { toString } from "mdast-util-to-string";
import type { Nodes } from "mdast";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { samples } from "./engine/semanticEngine.ts";
import type { AtomicNote } from "./engine/types.ts";

const memoryDays = new Map<string, string>();
export function day(offset = 0, base = new Date()) {
  const d = new Date(base);
  d.setDate(d.getDate() + offset);
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-");
}
export type Files = Record<string, string>;
export function seed() {
  const f: Files = {};
  for (let i = 0; i < 9; i++) {
    f[day(-i)] = samples
      .map(
        (s, c) => (c === 2 ? (i % 3 === 1 ? "- [x] " : "- [ ] ") : "- ") + s[i],
      )
      .join("\n");
  }
  f[day()] +=
    "\n- A slower start leaves room to think.\n- [ ] Outline tomorrow’s priorities";
  return f;
}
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
  const firstTask = /^\s*[-*+]\s+\[([ xX])\](?:\s+|$)/.exec(markdown);
  const document = fromMarkdown(markdown);
  const plain = document.children
    .map((block) => toString(block))
    .join(" ")
    .replace(/^\[[ xX]\](?:\s+|$)/, "")
    .replace(/\s+/g, " ")
    .trim();
  const fallback = markdown
    .replace(/^\s*[-*+]\s+\[[ xX]\](?:\s+|$)/, "")
    .trim();
  const preview = multilineText(document)
    .trim()
    .replace(/^\[[ xX]\](?:\s+|$)/, "")
    .trim();
  return {
    id,
    date: id.slice(0, 10),
    text: plain || fallback || "Untitled note",
    previewText: preview || undefined,
    markdown,
    isTask: !!firstTask,
    isCompleted: firstTask?.[1].toLowerCase() === "x",
  };
}
export function parse(files: Files): AtomicNote[] {
  const notes = new Map<string, AtomicNote>();
  // Keep old scratchpads intact. A document saved under its original line ID
  // supersedes just that entry, independent of filesystem enumeration order.
  for (const [date, body] of Object.entries(files)) {
    if (date.includes("@")) continue;
    body.split("\n").forEach((line, i) => {
      if (!line.trim()) return;
      const markdown = /^\s*[-*]\s+\[[ xX]\]/.test(line)
        ? line
        : line.replace(/^\s*[-*]\s+/, "");
      const id = date + "@" + i;
      notes.set(id, documentNote(id, markdown));
    });
  }
  for (const [id, markdown] of Object.entries(files)) {
    if (id.includes("@")) notes.set(id, documentNote(id, markdown));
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

export async function load(dir: string) {
  if (isTauri()) return invoke<Files>("read_days", { dir });
  const raw = hasLocalStorage()
    ? localStorage.getItem("lattice-days")
    : memoryDays.get(dir);
  return raw ? (JSON.parse(raw) as Files) : {};
}
export async function save(dir: string, date: string, body: string) {
  if (isTauri()) await invoke("write_day", { dir, date, body });
  else {
    const f = await load(dir);
    f[date] = body;
    const serialized = JSON.stringify(f);
    if (hasLocalStorage()) {
      localStorage.setItem("lattice-days", serialized);
    } else {
      memoryDays.set(dir, serialized);
    }
  }
}
