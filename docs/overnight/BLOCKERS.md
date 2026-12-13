# Constraints and open items

- Three concurrent subagent slots. Used multiple waves with separate reviewers.
- Orca CLI guide returned a single-instance message. Used the native computer interface for the isolated QA builds and Playwright for repeatable browser interaction.
- Never use real Trash in failure tests. Use dependency-injected fake Trash and ephemeral files. No user profile in integration testing.
- Physical input methods, hardware gestures, VoiceOver, power cuts, network drives, real Trash, OS handoff and notarization need separate validation. Local draft backups use persistent unencrypted storage. Legacy line shifts before the first recorded fingerprint cannot be reconstructed.

## Integrated review follow-up

- Resolved conflicting archive recovery, concurrent draft ownership, replaced folders, scratchpad line drift, duplicate authored keys, stale visible text, active drags during background updates, stalled IndexedDB, keyboard focus restoration, checklist status and reading a search hit in source.
- Resolved the macOS metadata and inherited-access issues, kept search selection by ID, and isolated large layout work. Cold graph computation remains quadratic.
- Completed the paired native and browser comparisons, screenshot inspection, isolated Mac interactions, clean-archive checks and local bundle verification. See the [engineering report](FINAL_REPORT.md) for the limitations of the actual trials.
- Clippy was unavailable. Rust tests, compiler checks and formatting passed. A concurrent Vite build initially replaced assets mid-package. Serial packaging succeeded. The linker signature needed a local ad hoc bundle signature for strict verification.
- A hard browser reload that bypasses the unload guard during a pending restore can retain the prior archive state. Wait for **Note restored**. A regression test now covers a new draft opened during this interval.
- No release signing, installation, deployment, remote changes or tests against the regular user profile. Slower small-Space editor closure, mixed high-cardinality heap samples, imperfect search and other open work are recorded in the report.
