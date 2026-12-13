type WorkspaceGuard = {
  blocked: () => boolean;
  flushCache: () => Promise<void>;
  flushWrites: () => Promise<void>;
};

// Only one native close listener should be able to authorize destroying the
// window. Its target changes when React mounts a different Space.
export class CloseGuard {
  private workspace?: WorkspaceGuard;
  private checking = false;

  attach(workspace: WorkspaceGuard) {
    this.workspace = workspace;
    return () => {
      if (this.workspace === workspace) this.workspace = undefined;
    };
  }

  async allowClose() {
    const current = this.workspace;
    if (this.checking) return false;
    if (!current) return true;
    if (current.blocked()) return false;
    this.checking = true;
    try {
      // Authored work must be checked last. A pin or note can still change
      // while waiting for an earlier cache write to finish.
      await current.flushCache();
      await current.flushWrites();
      return this.workspace === current && !current.blocked();
    } catch {
      return false;
    } finally {
      this.checking = false;
    }
  }
}
