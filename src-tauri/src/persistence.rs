//! Authored Markdown and layout share a lock and conflict policy. The semantic
//! cache is disposable and never participates in these transactions.
use std::{
    collections::BTreeMap,
    fs,
    io::{ErrorKind, Write},
    path::Path,
};

pub type Files = BTreeMap<String, String>;
const LAYOUT: &str = "lattice-layout.json";

// Lock the directory itself so replacing a file does not invalidate the lock.
// All Lattice writers, including separate processes, cooperate on macOS.
// External editors may ignore advisory locks, hence the late content checks.
#[cfg(unix)]
fn lock_folder(folder: &Path, write: bool) -> Result<fs::File, String> {
    let file = fs::File::open(folder).map_err(|e| e.to_string())?;
    let result = if write {
        file.lock()
    } else {
        file.lock_shared()
    };
    result.map_err(|e| format!("Could not lock this Space: {e}"))?;
    Ok(file)
}

#[cfg(not(unix))]
fn lock_folder(_: &Path, _: bool) -> Result<std::sync::MutexGuard<'static, ()>, String> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    LOCK.lock().map_err(|e| e.to_string())
}

fn valid_day(s: &str) -> bool {
    s.len() == 10
        && s.bytes().enumerate().all(|(i, b)| {
            if i == 4 || i == 7 {
                b == b'-'
            } else {
                b.is_ascii_digit()
            }
        })
}

fn valid_file_stem(stem: &str) -> bool {
    let Some((date, id)) = stem.split_once('@') else {
        return valid_day(stem);
    };
    valid_day(date)
        && !id.is_empty()
        && id.len() <= 36
        && id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
}

pub fn read_regular(path: &Path) -> Result<Option<String>, String> {
    match path.symlink_metadata() {
        Ok(metadata) if metadata.is_file() => fs::read_to_string(path)
            .map(Some)
            .map_err(|e| e.to_string()),
        Ok(_) => Err("Expected a regular file, found a link or directory.".into()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

fn read_note_files(folder: &Path) -> Result<(Files, Vec<String>), String> {
    let mut files = Files::new();
    let mut warnings = Vec::new();
    for entry in fs::read_dir(folder).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if let Some(stem) = name.strip_suffix(".md").filter(|d| valid_file_stem(d)) {
            match read_regular(&entry.path()) {
                Ok(Some(body)) => {
                    files.insert(stem.to_owned(), body);
                }
                Ok(None) => warnings.push(format!("Skipped {name}. The file disappeared.")),
                Err(err) => warnings.push(format!("Skipped {name}. {err}")),
            }
        }
    }
    Ok((files, warnings))
}

pub fn read_space(folder: &Path) -> Result<(Files, Vec<String>), String> {
    let _lock = lock_folder(folder, false)?;
    read_note_files(folder)
}

pub fn read_layout(folder: &Path) -> Result<Option<String>, String> {
    let _lock = lock_folder(folder, false)?;
    read_regular(&folder.join(LAYOUT))
}

fn write_authored(
    folder: &Path,
    name: &str,
    body: &str,
    expected: Option<&str>,
    legacy: Option<(&str, Option<&str>)>,
) -> Result<(), String> {
    let mut tmp = tempfile::NamedTempFile::new_in(folder).map_err(|e| e.to_string())?;
    tmp.write_all(body.as_bytes()).map_err(|e| e.to_string())?;
    tmp.as_file().sync_all().map_err(|e| e.to_string())?;

    let _lock = lock_folder(folder, true)?;
    let target = folder.join(name);
    let conflict = || format!("{name} changed on disk. Reopen this Space to see the latest copy.");
    if let Some((day, snapshot)) = legacy {
        if read_regular(&folder.join(format!("{day}.md")))?.as_deref() != snapshot {
            return Err(format!(
                "{day}.md changed on disk. Reopen this Space before editing."
            ));
        }
    }
    if expected.is_some() {
        if read_regular(&target)?.as_deref() != expected {
            return Err(conflict());
        }
        if target
            .metadata()
            .map_err(|e| e.to_string())?
            .permissions()
            .readonly()
        {
            return Err(format!("{name} is read-only."));
        }
        tmp.persist(target).map_err(|e| e.to_string())?;
    } else {
        tmp.persist_noclobber(target).map_err(|err| {
            if err.error.kind() == ErrorKind::AlreadyExists {
                conflict()
            } else {
                err.to_string()
            }
        })?;
    }
    // The named replacement is already committed. Some filesystems cannot
    // flush directory metadata, which is not a reason to retry the edit.
    #[cfg(unix)]
    let _ = _lock.sync_all();
    Ok(())
}

pub fn write_note(
    folder: &Path,
    stem: &str,
    body: &str,
    expected: Option<&str>,
    expected_legacy: Option<&str>,
) -> Result<(), String> {
    if !valid_file_stem(stem) || !stem.contains('@') {
        return Err("Invalid document filename".into());
    }
    let legacy = stem
        .split_once('@')
        .filter(|(_, id)| expected.is_none() && id.bytes().all(|b| b.is_ascii_digit()))
        .map(|(day, _)| (day, expected_legacy));
    write_authored(folder, &format!("{stem}.md"), body, expected, legacy)
}

pub fn write_layout(folder: &Path, body: &str, expected: Option<&str>) -> Result<(), String> {
    write_authored(folder, LAYOUT, body, expected, None)
}

fn verify_space(
    folder: &Path,
    expected: &Files,
    expected_layout: Option<&str>,
) -> Result<(), String> {
    let (current, warnings) = read_note_files(folder)?;
    if !warnings.is_empty() {
        return Err("Some notes could not be read. Resolve the warnings before erasing.".into());
    }
    if current.is_empty()
        || current != *expected
        || read_regular(&folder.join(LAYOUT))?.as_deref() != expected_layout
    {
        return Err("Notes or pins changed on disk. Reopen this Space and try again.".into());
    }
    Ok(())
}

// Only move regular files recognized by the same reader that populates the Space.
// Keep the staging directory on failure so no user data is removed by a destructor.
pub fn erase_notes(
    folder: &Path,
    expected: &Files,
    expected_layout: Option<&str>,
    trash: impl FnOnce(&Path) -> Result<(), String>,
) -> Result<(), String> {
    let _lock = lock_folder(folder, true)?;
    verify_space(folder, expected, expected_layout)?;
    let mut names: Vec<_> = expected.keys().map(|id| format!("{id}.md")).collect();
    if expected_layout.is_some() {
        names.push(LAYOUT.into());
    }
    let staged = tempfile::Builder::new()
        .prefix("Lattice notes ")
        .tempdir_in(folder)
        .map_err(|e| e.to_string())?
        .keep();
    let mut moved = Vec::new();
    let result = names
        .iter()
        .try_for_each(|name| {
            fs::rename(folder.join(name), staged.join(name)).map_err(|e| e.to_string())?;
            moved.push(name);
            Ok(())
        })
        .and_then(|_| verify_space(&staged, expected, expected_layout))
        .and_then(|_| trash(&staged));
    if let Err(err) = result {
        for name in moved {
            // Never overwrite a file created by another app during rollback.
            if fs::hard_link(staged.join(name), folder.join(name)).is_ok() {
                let _ = fs::remove_file(staged.join(name));
            }
        }
        if fs::remove_dir(&staged).is_err() {
            return Err(format!(
                "{err}. Check remaining files in {}",
                staged.display()
            ));
        }
        return Err(err);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOTE: &str = "2026-12-11@abc";
    const FILE: &str = "2026-12-11@abc.md";

    #[test]
    fn stale_writes_cannot_replace_create_or_resurrect_markdown() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        for stem in [
            "../escape",
            "2026-12-11",
            "2026-12-11@",
            "2026-12-11@a/../b",
        ] {
            assert!(write_note(dir, stem, "bad", None, None).is_err());
        }
        write_note(dir, NOTE, "first", None, None).unwrap();
        assert!(write_note(dir, NOTE, "collision", None, None).is_err());
        assert_eq!(read_space(dir).unwrap().0[NOTE], "first");
        let markdown = "# 繁體中文\r\n- [ ] 회의 🇰🇷\n";
        write_note(dir, NOTE, markdown, Some("first"), None).unwrap();
        assert!(write_note(dir, NOTE, "stale", Some("first"), None).is_err());
        assert_eq!(fs::read(dir.join(FILE)).unwrap(), markdown.as_bytes());
        fs::remove_file(dir.join(FILE)).unwrap();
        assert!(write_note(dir, NOTE, "stale", Some(markdown), None).is_err());
        assert_eq!(fs::read_dir(dir).unwrap().count(), 0);
    }

    #[test]
    fn concurrent_changes_from_one_snapshot_have_one_winner() {
        use std::sync::Barrier;
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        fs::write(dir.join(FILE), "first").unwrap();
        let start = &Barrier::new(8);
        std::thread::scope(|scope| {
            let writes: Vec<_> = (0..8)
                .map(|i| {
                    scope.spawn(move || {
                        start.wait();
                        write_note(dir, NOTE, &format!("edit {i}"), Some("first"), None)
                    })
                })
                .collect();
            let wins: Vec<_> = writes
                .into_iter()
                .enumerate()
                .filter_map(|(i, handle)| handle.join().unwrap().ok().map(|_| i))
                .collect();
            assert_eq!(wins.len(), 1);
            assert_eq!(
                read_space(dir).unwrap().0[NOTE],
                format!("edit {}", wins[0])
            );
        });
        assert_eq!(fs::read_dir(dir).unwrap().count(), 1);
    }

    #[test]
    fn legacy_edits_guard_the_scratchpad_and_leave_it_intact() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let legacy = dir.join("2026-12-11.md");
        let line = "2026-12-11@1";
        let changed = "- First\n- Inserted\n- Original";
        fs::write(&legacy, changed).unwrap();
        assert!(write_note(dir, line, "edited", None, Some("- First\n- Original")).is_err());
        assert!(write_note(dir, line, "edited", None, None).is_err());
        write_note(dir, line, "edited", None, Some(changed)).unwrap();
        assert_eq!(fs::read_to_string(legacy).unwrap(), changed);
        assert_eq!(read_space(dir).unwrap().0[line], "edited");
    }

    #[test]
    fn unreadable_files_warn_and_block_erasure_without_hiding_other_notes() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        fs::write(dir.join(FILE), "safe").unwrap();
        let invalid = dir.join("2026-12-11@bad.md");
        fs::write(&invalid, [0xff]).unwrap();
        let (files, warnings) = read_space(dir).unwrap();
        assert_eq!(files[NOTE], "safe");
        assert_eq!(warnings.len(), 1);
        assert!(warnings[0].contains("2026-12-11@bad.md"));
        assert!(erase_notes(dir, &files, None, |_| panic!()).is_err());
        assert_eq!(fs::read(invalid).unwrap(), [0xff]);
        assert_eq!(fs::read_to_string(dir.join(FILE)).unwrap(), "safe");
    }

    #[cfg(unix)]
    #[test]
    fn symlinks_and_read_only_files_are_not_replaced() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let target = dir.join("not-a-note");
        fs::write(&target, "safe").unwrap();
        symlink(&target, dir.join(FILE)).unwrap();
        symlink(&target, dir.join(LAYOUT)).unwrap();
        assert_eq!(read_space(dir).unwrap().1.len(), 1);
        assert!(read_layout(dir).is_err());
        assert!(write_layout(dir, "unsafe", Some("safe")).is_err());
        assert!(write_note(dir, NOTE, "unsafe", Some("safe"), None).is_err());
        assert!(write_note(dir, NOTE, "unsafe", None, None).is_err());
        assert!(dir.join(FILE).is_symlink());
        assert_eq!(fs::read_to_string(&target).unwrap(), "safe");

        let read_only = dir.join("2026-12-11@a.md");
        fs::write(&read_only, "safe").unwrap();
        fs::set_permissions(&read_only, fs::Permissions::from_mode(0o400)).unwrap();
        assert!(write_note(dir, "2026-12-11@a", "unsafe", Some("safe"), None).is_err());
        assert_eq!(fs::read_to_string(read_only).unwrap(), "safe");
    }

    #[test]
    fn external_layout_changes_block_replacement_and_erasure() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        fs::write(dir.join(FILE), "safe").unwrap();
        let (files, _) = read_space(dir).unwrap();
        write_layout(dir, "first", None).unwrap();
        write_layout(dir, "second", Some("first")).unwrap();
        assert!(write_layout(dir, "third", Some("first")).is_err());
        assert!(write_layout(dir, "third", None).is_err());
        assert!(erase_notes(dir, &files, Some("first"), |_| panic!()).is_err());
        assert_eq!(read_layout(dir).unwrap().as_deref(), Some("second"));
        assert_eq!(read_space(dir).unwrap().0, files);

        fs::remove_file(dir.join(LAYOUT)).unwrap();
        assert!(write_layout(dir, "third", Some("second")).is_err());
        assert!(!dir.join(LAYOUT).exists());
    }

    #[test]
    fn rollback_keeps_both_copies_when_an_external_writer_intervenes() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        fs::write(dir.join(FILE), "original").unwrap();
        let (files, _) = read_space(dir).unwrap();
        let mut staged = None;
        let error = erase_notes(dir, &files, None, |path| {
            staged = Some(path.to_owned());
            fs::write(dir.join(FILE), "external").unwrap();
            Err("No Trash".into())
        })
        .unwrap_err();
        let staged = staged.unwrap();
        assert!(error.contains(&staged.display().to_string()));
        assert_eq!(fs::read_to_string(staged.join(FILE)).unwrap(), "original");
        assert_eq!(fs::read_to_string(dir.join(FILE)).unwrap(), "external");
    }

    #[test]
    fn erase_is_scoped_and_rolls_back_if_trash_fails() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let nested = dir.join("Spaces/Other");
        fs::create_dir_all(&nested).unwrap();
        let note = "2026-12-11@abc.md";
        let legacy = "2026-12-10.md";
        let layout = "lattice-layout.json";
        for file in [note, legacy, layout, "README.md"] {
            fs::write(dir.join(file), file).unwrap();
        }
        fs::write(nested.join(note), "other").unwrap();
        let snapshot = read_space(dir).unwrap().0;
        assert_eq!(snapshot.len(), 2);
        assert!(erase_notes(dir, &Files::new(), Some(layout), |_| panic!()).is_err());
        assert!(erase_notes(dir, &snapshot, Some(layout), |_| Err("No Trash".into())).is_err());
        assert_eq!(read_space(dir).unwrap().0, snapshot);
        assert!(dir.join(layout).exists());
        let trash = dir.join("mock-trash");
        erase_notes(dir, &snapshot, Some(layout), |path| {
            fs::rename(path, &trash).map_err(|e| e.to_string())
        })
        .unwrap();
        assert!(read_space(dir).unwrap().0.is_empty());
        for file in [note, legacy, layout] {
            assert_eq!(fs::read_to_string(trash.join(file)).unwrap(), file);
        }
        assert!(!dir.join(layout).exists());
        assert!(dir.join("README.md").exists());
        assert_eq!(fs::read_to_string(nested.join(note)).unwrap(), "other");
    }
}
