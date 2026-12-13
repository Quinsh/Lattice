# Constraints and open items

- Three concurrent subagent slots. Use multiple waves with separate reviewers.
- Orca CLI guide returned a single-instance message. Use the available native computer interface for the isolated QA build and Playwright for reproducible browser interaction.
- Never use real Trash in failure tests. Use dependency-injected fake Trash and ephemeral files.

## Integrated review follow-up

- High. Recovery overwriting an archived ID and simultaneous tabs claiming one backup. Reproduced and resolved. Check native folder identity on writes after replacement, legacy scratchpad line drift and duplicate authored JSON keys.
- Engine. Reconcile the visible saved snapshot with pending inference, preserve active drags through background refreshes and bound IndexedDB transactions. Recheck literal selection as results change and internal links which resemble addresses.
- Writing. Fix completion status for checklists, focus after transient actions, opening a highlighted phrase in source, and short excerpts. Check first-use and small-window screenshots.
- Scale. Measure large collection responsiveness and prioritize main-thread stalls after reliability findings.
