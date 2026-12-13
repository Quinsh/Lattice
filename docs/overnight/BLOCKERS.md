# Constraints and open items

- Three concurrent subagent slots. Used multiple waves with separate reviewers.
- Orca CLI guide returned a single-instance message. Used the native computer interface for the isolated QA builds and Playwright for repeatable browser interaction.
- Never use real Trash in failure tests. Use dependency-injected fake Trash and ephemeral files. No user profile in integration testing.
- Physical input methods, hardware gestures, VoiceOver, power cuts, network drives, real Trash, OS handoff and notarization need separate validation. Local draft backups use persistent unencrypted storage. Legacy line shifts before the first recorded fingerprint cannot be reconstructed.

## Integrated review follow-up

- Resolved conflicting archive recovery, concurrent draft ownership, replaced folders, scratchpad line drift, duplicate authored keys, stale visible text, active drags during background updates, stalled IndexedDB, keyboard focus restoration, checklist status and reading a search hit in source.
- Resolved the macOS metadata and inherited-access issues, kept search selection by ID, and isolated large layout work. Cold graph computation remains quadratic.
- Pending. Rerun comparable benchmarks, inspect final screenshots, verify the integrated native variant, finish the report and check the local bundle.
