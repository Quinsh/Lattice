// Only complete, replaceable semantic snapshots and cache removal belong
// here. Markdown, drafts and authored layout writes must always finish.
type Update = () => Promise<void>;
type Slot = { idle: Promise<void>; next?: Update };
const slots = new Map<string, Slot>();

// A Space can be closed and reopened before a slow native write returns.
// Keep one writer and only the latest waiting snapshot for that folder.
export function queueCacheUpdate(folder: string, update: Update): Promise<void> {
  let slot = slots.get(folder);
  if (!slot) {
    const entry: Slot = {
      idle: Promise.resolve().then(async () => {
        try {
          while (entry.next) {
            const run = entry.next;
            entry.next = undefined;
            // Callers report failures. A failed update cannot skip the next one.
            try { await run(); } catch { /* The cache is rebuildable. */ }
          }
        } finally {
          slots.delete(folder);
        }
      }),
    };
    slots.set(folder, entry);
    slot = entry;
  }
  slot.next = update;
  return slot.idle;
}

// Reaching the deadline stops the UI from waiting. A pending write retains
// its queue position, so its eventual completion cannot undo a newer write.
export async function waitForCache<T>(task: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), ms); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
