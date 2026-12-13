# ![Lattice](docs/images/lattice.png)

**Lattice is a local-first Markdown notebook for macOS.** Pin a note on an infinite canvas and related notes gather around it. Search by meaning or exact text, follow links between ideas, and keep your files on your Mac.

[Download for Apple silicon](https://github.com/Quinsh/Lattice/releases/download/v0.1.0/Lattice-Apple-Silicon.dmg) · [Website](https://quinsh.github.io/Lattice/) · [Release notes](https://github.com/Quinsh/Lattice/releases) · [User guide](docs/USER_GUIDE.md)

## Install

On an **Apple silicon Mac**, open the DMG and drag **Lattice** into **Applications**. The search model is bundled, so you can work offline without an account or API key.

Apple hasn’t notarized [v0.1.0](https://github.com/Quinsh/Lattice/releases/tag/v0.1.0). If macOS blocks the first launch, see [Apple’s guidance](https://support.apple.com/en-us/102445).

## Capture and explore

![Lattice’s Kyoto Space with a pinned weekend plan connected to an itinerary, budget, market note and booking checklist](docs/images/kyoto-space.png)

Each **Space** is a separate notebook. Choose its name at the top left to switch Spaces or create one. Drag a card to pin it. Hover to reveal connections, or open the card to edit Markdown and check off tasks.

These shortcuts cover the current source. Some features are newer than the [published release](https://github.com/Quinsh/Lattice/releases/latest).

| Action | Shortcut |
| --- | --- |
| Write a note | ⌘N |
| Save and keep writing | ⌘S |
| Save and return to the canvas | ⇧Return or ⌘Return |
| Switch between Markdown and Preview | ⌘E |
| Link another note | Type `[[` and part of its title |
| Search the Space | ⌘F on the canvas or ⌘K in a note |
| Pin or release a focused card | P |
| Fit all visible cards | ⌘0 |
| Show all shortcuts | ? on the canvas |

## Your files

Lattice saves Markdown in `~/Documents/SpatialNotes` by default. Back up the entire folder, including `Spaces/` and each `lattice-layout.json`, to keep your notes, pins and archive state together. Unsaved drafts live separately in unencrypted local storage. [Files and recovery](docs/USER_GUIDE.md#files-and-recovery)

## Build from source

Use a recent Node.js version with native TypeScript support (24+ recommended), stable Rust and Xcode Command Line Tools. Quit any running copy of Lattice first. The development app uses your usual notes folder.

```sh
git clone https://github.com/Quinsh/Lattice.git
cd Lattice
npm ci
node scripts/download-model.mjs
npm run tauri dev
```

The optional `download-model.mjs` script downloads MiniLM and verifies its files against pinned hashes. Skip it to use the built-in local fallback.

## Contributing

[Report a bug](https://github.com/Quinsh/Lattice/issues/new) with steps to reproduce it and your macOS version. Use sample notes in reports and tests. For code changes, run `npm test` and `npm run build` before opening a pull request.

[Developer checks](docs/DEVELOPMENT.md) · [Semantic engine](docs/SEMANTIC_ENGINE.md) · [Benchmarks](docs/DEVELOPMENT.md#benchmarks) · [MIT license](LICENSE)
