# Using Lattice

[Back to the README](../README.md) · [Files and recovery](#files-and-recovery)

## Start a Space

Choose the Space name at the top left to switch notebooks or create a new one. Each Space has its own files, canvas and search results. Choosing the current Space reloads its files. If Lattice cannot open the last Space at launch, reconnect its folder and try again or select another Space.

Press **?** on the canvas for the shortcut guide. Lattice respects the macOS Reduce Motion setting.

## Write and edit

- Press **⌘N**, click **Write a note** or press **Return** on the background to start a note.
- **⌘S** saves while you keep writing. **⇧Return** or **⌘Return** saves and returns to the map. **Escape** asks before discarding unsaved text.
- While the map loads, **Open saved note** returns to the latest capture. If the new card is outside your view, choose **Show** to center it.
- Click a card to open it. **⌘E** switches between Markdown and Preview. **⌘B** and **⌘I** wrap selected text. Press **Return** to continue a list or press it on an empty item to end the list.

The Markdown editor disables automatic spelling and punctuation replacements. Preview blocks remote images. When you follow a supported web or email link, Lattice asks for confirmation before opening the default app.

### Checklists

Start a task with `- [ ]`. A checklist stays incomplete until every task is checked. In Preview, checking an item in a saved note saves that change immediately. If the note has unsaved edits, the check stays with the draft. Use **⌘Z** and **⇧⌘Z** to undo or redo checks. In Markdown, **⌘Z** changes the text and **⌘S** saves it.

### Links and backlinks

Type `[[` and part of a title. Select a suggestion with the arrow keys and accept it with **Tab** or **Return**. In Preview, follow links and backlinks, then use **⌘[** and **⌘]** to go back and forward.

Handwritten links such as `[[Nishiki Market]]` work. Selecting a suggestion stores a document ID and a readable alias so a title change cannot redirect the link. If you type an ID yourself, match the filename’s capitalization. Links to archived notes become plain text until you restore the note.

For a daily journal line, Lattice also stores a fingerprint. If that line moves or changes, the alias stays inactive until the original returns.

## Find a note

| Where | Shortcut | What happens |
| --- | --- | --- |
| Canvas | ⌘F | Search the current Space |
| Open note | ⌘K | Search the Space, with **Save and search** for unsaved edits |
| Open note | ⌘F | Find rendered text in Preview or literal Markdown in the editor |

Space search opens with recent captures. Type a query, use **↑** or **↓**, and press **Return** to open a result in Preview. **Results** returns to the last search. **Escape** returns to the canvas or the saved note you started from. Within a note, **Return** and **⇧Return** cycle through matches.

Search combines exact matches, keywords and meaning. A unique title can outrank mentions of that title in other notes. Use straight or curly double quotes for literal text. If a code like `GR-772` is absent, **No exact match** separates suggestions from literal hits. Scores describe relevance to the current query. Literal search works while the index warms up or rebuilds.

Generated link labels may use fullwidth punctuation to preserve Markdown symbols. Unquoted search treats those forms as equivalent. Use the displayed spelling for quoted searches and Find. Search and reading history last for the current session. Archived notes have their own view.

## Arrange the canvas

- **Navigate.** Drag the background to pan. Scroll to zoom at the pointer, use **⌘+** or **⌘−**, or press **⌘0** to fit visible cards. Each Space remembers its last manual view.
- **Explore.** Arrow keys focus a card near the center and move between neighbors. Use **[** and **]** to cycle through visible cards. Hover or focus to reveal relationship threads. At low zoom, pause over a card for a full-size preview. Click the center of a tiny pin to open it.
- **Pin.** Drag a card or press **P** on a focused card. Each floating note follows its strongest relevant pin. Drag a settled pin through open space to move its group. Press **Escape** to cancel a drag.
- **Release.** Press **P**, click the pin dot, Option-click the card or choose **Let float**.
- **Rearrange.** **Auto place** arranges visible pins by similarity. **⌘,** opens spacing controls for this Space. Changing pin distance can move two or more visible pins. While the control is visible, **Undo** or **⌘Z** restores both the positions and the setting.
- **Filter.** The **⋯** filters change visibility. Hidden cards keep their places and still affect gravity and search. Card previews wrap at 40 characters and show up to ten lines.
- **Archive.** Open a note and choose **Archive**. Use **Undo** immediately or **⋯ → Archived notes** later. The Markdown stays on disk. Wait for **Note restored** before reloading.

## Files and recovery

**Back up the entire notes folder.** The default is `~/Documents/SpatialNotes`. Use **⋯ → Choose notes folder…** to select another location. Additional notebooks live in `Spaces/<name>/` under that folder.

| Data | Location and purpose |
| --- | --- |
| Notes | UTF-8 files named `YYYY-MM-DD@<id>.md`. All dates in a Space share one canvas. |
| Layout | Each Space’s `lattice-layout.json` keeps capture order, pins, archive state and legacy line fingerprints. |
| Drafts | Unsaved text lives in unencrypted local app storage on this device. Keep separate backups of saved notes. |
| Search cache | The app cache holds embeddings, fingerprints and floating positions in `semantic-cache-<hash>.json`. **⋯ → Rebuild semantic cache** regenerates it without changing your Markdown or pins. |

### External edits and failed saves

Use **⋯ → Reload from disk** after editing a file elsewhere. Lattice checks the folder and prior contents before writing. New files are private to the current user. Replacing files on macOS preserves existing permissions and Finder tags. Hard links, resource forks and ownership conflicts can require a separate copy.

If a save fails, the editor keeps your text. Retry after reconnecting the folder, or choose **Save as copy** to preserve both versions. A failed copy keeps its destination for retry. If the folder stays unavailable, **Keep draft and close** verifies the local draft first. If you kept an undo after a failed save and the map still shows the old text, reviewing the draft offers a separate copy until you reload.

A damaged layout can temporarily disable pinning and archiving while readable documents remain accessible.

### Recover a draft

Reopen the Space to review, save or discard a recovered draft. **⋯ → Review next draft** cycles through additional entries. Only the editor that owns a draft clears it on save or discard. A crash just after a save can leave an identical hidden draft that reappears as a copy if the file changes.

A different folder at the same path requires review and a separate copy. If you reopen the same Mac folder through another path, try **Review next draft**. Older drafts may require the original path. A journal draft without a matching line fingerprint also opens as a separate copy.

### Older daily journals

Each nonempty line in a `YYYY-MM-DD.md` scratchpad opens as a card. Editing creates a numbered Markdown file that takes the place of the line. The original journal stays intact. Keep the journal, numbered files and layout together.

- **Review a line.** Choose **⋯ → Original scratchpad lines** to see original rows, including those behind archived notes. **New draft** copies a row with its Markdown.
- **A line moved.** Restore the original order and reload to recover the layout. If Lattice cannot verify the row fingerprint, choose **Save as copy** to preserve your edit separately.
- **A numbered file is missing.** Lattice reserves its ID so the original line cannot inherit the missing note’s pin or archive state. An interrupted first save can leave the same reservation. **Review originals** shows the expected filename and can start a draft. Restore the missing file from backup or finish syncing and reload. If the file never existed, confirm the destination is empty before saving the recovered Markdown under that exact filename. Erasing the Space is disabled while a missing revision warning remains.

### Erase a Space’s notes

**Settings → Erase all notes in this Space…** includes archived and filtered notes. On macOS, recognized Markdown files and the layout move to Trash together. In the browser preview, erasure is permanent. Other Spaces, unrelated files and unsaved drafts remain.
