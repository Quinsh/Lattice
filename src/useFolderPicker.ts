import { useLayoutEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { message } from "./spaceSession";

// Treat the entire lifetime of the OS panel as a transition. A slow reply
// must never replace an editor opened while waiting for the panel.
export function useFolderPicker(
  choose: (path: string) => void,
  report: (text: string) => void,
  prepare?: () => Promise<void>,
) {
  const [picking, setPicking] = useState(false);
  const pending = useRef(false);
  const opener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => () => { pending.current = false; }, []);
  useLayoutEffect(() => {
    if (picking || !opener.current) return;
    if (opener.current.isConnected) opener.current.focus({ preventScroll: true });
    opener.current = null;
  }, [picking]);

  async function pick() {
    if (pending.current) return;
    pending.current = true;
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setPicking(true);
    try {
      const path = await open({ directory: true });
      if (!path || !pending.current) return;
      await prepare?.();
      if (pending.current) choose(path);
    } catch (err) {
      if (pending.current) report(message(err));
    } finally {
      if (pending.current) {
        pending.current = false;
        setPicking(false);
      }
    }
  }
  return { picking, pick };
}
