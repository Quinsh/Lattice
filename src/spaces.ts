import { invoke, isTauri } from "@tauri-apps/api/core";

export type Space = { name: string; dir: string };
const defaultName = "Space";

function listKey(root: string) {
  return "lattice-spaces:" + root;
}

export async function listSpaces(root: string): Promise<Space[]> {
  const entries: [string, string][] = isTauri()
    ? await invoke("list_spaces", { dir: root })
    : JSON.parse(localStorage.getItem(listKey(root)) ?? "[]");
  return [
    { name: defaultName, dir: root },
    ...entries.map(([name, dir]) => ({ name, dir }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  ];
}

export async function createSpace(root: string, input: string): Promise<Space> {
  const name = input.trim().normalize();
  if (!name || name.startsWith(".") || /[\\/:\x00-\x1f]/.test(name) || name.length > 64) {
    throw new Error("Use 1–64 characters without slashes, colons or a leading dot.");
  }
  const spaces = await listSpaces(root);
  if (spaces.some((s) => s.name.normalize().toLowerCase() === name.toLowerCase())) {
    throw new Error("A Space with that name already exists.");
  }
  if (isTauri()) {
    const dir = await invoke<string>("create_space", { dir: root, name });
    return { name, dir };
  }
  const dir = crypto.randomUUID();
  const entries = spaces.slice(1).map((s) => [s.name, s.dir]);
  localStorage.setItem(listKey(root), JSON.stringify([...entries, [name, dir]]));
  return { name, dir };
}
