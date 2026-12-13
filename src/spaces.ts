import { invoke, isTauri } from "@tauri-apps/api/core";
import { withBrowserWriteLock } from "./browserWriteLock.ts";
import { writeVerified } from "./browserFiles.ts";

export type Space = { name: string; dir: string };
// The Mac writer checks the open folder's identity. Browser subspaces
// instead depend on an entry in their parent notebook for discovery.
export type SpaceIdentity = { opened?: string; root?: string };
const defaultName = "Space";

function listKey(root: string) {
  return "lattice-spaces:" + root;
}

function validName(name: string) {
  return name.length > 0 && !name.startsWith(".") && !/[\\/:\x00-\x1f\x7f]/.test(name) && name.length <= 64;
}

function browserEntries(root: string): [string, string][] {
  const entries: unknown = JSON.parse(localStorage.getItem(listKey(root)) ?? "[]");
  const dirs = new Set(["", root]);
  const names = new Set([defaultName.toLowerCase()]);
  const invalid = () => new Error("The list of Spaces is damaged. Your saved notes have not been changed.");
  if (!Array.isArray(entries)) throw invalid();
  for (const entry of entries) {
    if (!Array.isArray(entry) || entry.length !== 2) throw invalid();
    const [name, dir] = entry;
    if (typeof name !== "string" || name !== name.trim() || !validName(name) ||
        typeof dir !== "string" || !dir.trim() || dirs.has(dir) ||
        names.has(name.normalize().toLowerCase())) throw invalid();
    dirs.add(dir);
    names.add(name.normalize().toLowerCase());
  }
  return entries;
}

export function writeBrowserSpace(dir: string, { root }: SpaceIdentity, write: () => void) {
  return withBrowserWriteLock(dir, () => {
    if (root !== undefined && dir !== root && !browserEntries(root).some(([, id]) => id === dir)) {
      throw new Error("This Space is no longer listed. Copy any unsaved text before closing, or restore the Space and retry.");
    }
    write();
  });
}

export async function listSpaces(root: string, bootstrap = false): Promise<Space[]> {
  const entries: [string, string][] = isTauri()
    ? await invoke("list_spaces", { dir: root, bootstrap })
    : browserEntries(root);
  return [
    { name: defaultName, dir: root },
    ...entries.map(([name, dir]) => ({ name, dir }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  ];
}

// Only the last read-only name check has a deadline. An actual creation
// must settle before the picker can be dismissed or another write started.
async function existingNames(root: string): Promise<string[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const spaces = await Promise.race([
      listSpaces(root),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Couldn’t check existing Space names. Check the folder connection and retry.")), 4000);
      }),
    ]);
    return spaces.map(s => s.name);
  } finally {
    clearTimeout(timer);
  }
}

export async function createSpace(
  root: string, input: string, active?: { dir: string; opened?: string },
): Promise<Space> {
  const name = input.trim().normalize();
  if (!validName(name)) throw new Error("Use 1–64 characters without slashes, colons or a leading dot.");
  const check = (names: string[]) => {
    if (names.some(n => n.normalize().toLowerCase() === name.toLowerCase())) {
      throw new Error("A Space with that name already exists.");
    }
  };
  if (isTauri()) {
    if (!active?.opened) throw new Error("Reopen the notes folder before creating another Space.");
    check(await existingNames(root));
    const dir = await invoke<string>("create_space", {
      dir: root, name, activeDir: active.dir, opened: active.opened,
    });
    return { name, dir };
  }
  const dir = crypto.randomUUID();
  await withBrowserWriteLock(root, () => {
    const entries = browserEntries(root);
    check([defaultName, ...entries.map(([n]) => n)]);
    writeVerified(listKey(root), JSON.stringify([...entries, [name, dir]]), "the list of Spaces");
  });
  return { name, dir };
}
