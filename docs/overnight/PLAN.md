# Lattice improvement plan

Start 2026-12-13 07:14 UTC, user budget ends 15:14 UTC. Baseline e02461bc57afafb24dcff47b2388347512785b87 on main. Work on improvement/overnight-lattice only. No user profile, notes, publishing, release, remote writes or destructive tests. Use disposable local data and separate native bundle IDs. Keep strongest-pin semantics, Markdown compatibility, privacy and a quiet 2D canvas.

1. Establish baseline tests, web/native builds and screenshots, and independent architecture, product, retrieval, spatial, performance and reliability reviews in waves of three.
2. Prevent stale overwrites, recover unsaved drafts, preserve bad layouts, separate derived cache failures and guard Space transitions.
3. Measure neural and fallback retrieval against frozen synthetic judgments. Fix backend mixing and spurious links. Test spatial memory, overlaps, responsiveness and scaling.
4. Improve editing, links, tasks, search and keyboard access. Check empty, filtered and error states including minimum window sizes.
5. Review integrated changes independently for engineering, reliability, product and ML. Repair findings. Repeat tests, measurements, isolated native and browser workflows, verify commits and report.

## Priority evidence

| Risk | Observed | Approach |
| --- | --- | --- |
| Critical, destructive | Changed Markdown lost on blind save, unreadable layout overwritten | Reject stale snapshots, preserve originals, isolate read failures, test rollback |
| High, common writing | Reload loses draft, blank overwrites, preview loses selection | Local recovery with conflict handling, preserve editor, guard dismissal |
| High, engine | Fallback mixed with neural cache, ambiguous prefix forces links, repeated pair scans | Validate/cache by backend, index context, evaluate independently |
| High, canvas | Two settlement passes, very small nine-card framing, interruption races | Benchmark first, honor pinned and cached positions, measure in browser |
| Medium, navigation | Modal focus escapes, saved notes can stay filtered, missing exact matches | Focus restoration, explain filters, retrieval and excerpts |
