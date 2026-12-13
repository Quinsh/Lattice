//! Authored Markdown and layout share a lock and conflict policy. The semantic
//! cache is disposable and never participates in these transactions.
#[cfg(unix)]
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::{
    collections::BTreeMap,
    fs,
    io::{ErrorKind, Write},
    path::Path,
};

mod legacy;
#[cfg(target_os = "macos")]
mod macos;

pub type Files = BTreeMap<String, String>;
const LAYOUT: &str = "lattice-layout.json";
const ERASE_PREFIX: &str = "Lattice notes ";
const ERASE_SUFFIX_LEN: usize = 6;
const MOVED: &str = "The Space folder moved or was replaced. Reopen it before making changes.";

// A path can refer to an entirely different directory by the next save.
// Carry the identity as text so JavaScript never rounds a 64-bit inode.
#[cfg(unix)]
fn identity(metadata: &fs::Metadata) -> String {
    format!("{}:{}", metadata.dev(), metadata.ino())
}

fn folder_id(folder: &Path) -> Result<String, String> {
    let managed_parent = folder
        .parent()
        .filter(|p| p.file_name() == Some("Spaces".as_ref()));
    if managed_parent.is_some_and(|parent| parent.is_symlink() || folder.is_symlink()) {
        return Err("A managed Space cannot use a symbolic link. Reopen the notes folder.".into());
    }
    let metadata = fs::metadata(folder).map_err(|_| MOVED.to_string())?;
    if !metadata.is_dir() {
        return Err(MOVED.into());
    }
    #[cfg(unix)]
    return Ok(identity(&metadata));
    #[cfg(not(unix))]
    fs::canonicalize(folder)
        .map(|p| p.to_string_lossy().into_owned())
        .map_err(|e| e.to_string())
}

pub(super) fn check_folder(folder: &Path, expected: &str) -> Result<(), String> {
    if folder_id(folder)? != expected {
        return Err(MOVED.into());
    }
    Ok(())
}

// Lock the directory itself so replacing a file does not invalidate the lock.
// All Lattice writers, including separate processes, cooperate on macOS.
// External editors may ignore advisory locks, hence the late content checks.
#[cfg(unix)]
fn lock_folder(folder: &Path, write: bool) -> Result<fs::File, String> {
    let file = fs::File::open(folder).map_err(|e| e.to_string())?;
    // Bound acquisition here, before staging a write. A frontend timeout
    // could abandon an IPC request that later acquires the lock and commits.
    use std::time::{Duration, Instant};
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        if Instant::now() >= deadline {
            return Err(
                "This Space is busy in another window or app. Try again in a moment.".into(),
            );
        }
        let result = if write {
            file.try_lock()
        } else {
            file.try_lock_shared()
        };
        match result {
            Ok(()) => break,
            Err(fs::TryLockError::WouldBlock) => std::thread::sleep(Duration::from_millis(20)),
            Err(fs::TryLockError::Error(e)) => {
                return Err(format!("Could not lock this Space: {e}"))
            }
        }
    }
    check_folder(
        folder,
        &identity(&file.metadata().map_err(|e| e.to_string())?),
    )?;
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

// A process can stop between the first move and Trash. Match the existing
// tempfile naming convention and inspect just one level of filenames. Never
// merge a staged copy with a newer file that happens to have the same name.
fn recovery_warning(entry: &fs::DirEntry, name: &str, layout_only: bool) -> Option<String> {
    let suffix = name.strip_prefix(ERASE_PREFIX)?;
    if suffix.len() != ERASE_SUFFIX_LEN
        || !suffix.bytes().all(|c| c.is_ascii_alphanumeric())
        || !entry.file_type().ok()?.is_dir()
    {
        return None;
    }
    let staged = entry.path();
    let has_data = fs::read_dir(&staged).map_or(true, |mut entries| {
        entries.any(|item| {
            item.map_or(true, |file| {
                let name = file.file_name();
                name == LAYOUT
                    || (!layout_only
                        && name
                            .to_string_lossy()
                            .strip_suffix(".md")
                            .is_some_and(valid_file_stem))
            })
        })
    });
    has_data.then(|| {
        format!(
            "An erase may have been interrupted. Check {} for files to recover.",
            staged.display()
        )
    })
}

// A normal load or update of an existing layout needs no directory scan.
fn check_staged(folder: &Path, layout_only: bool) -> Result<(), String> {
    for entry in fs::read_dir(folder).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        if let Some(warning) =
            recovery_warning(&entry, &entry.file_name().to_string_lossy(), layout_only)
        {
            return Err(warning);
        }
    }
    Ok(())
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
        } else if let Some(warning) = recovery_warning(&entry, &name, false) {
            warnings.insert(0, warning);
        }
    }
    Ok((files, warnings))
}

pub type Snapshot = (Files, Vec<String>, String, Option<String>, Option<String>);

// Read authored files and layout under the same Space lock. A damaged layout
// must still allow editing the Markdown documents that loaded successfully.
pub fn read_snapshot(folder: &Path) -> Result<Snapshot, String> {
    let id = folder_id(folder)?;
    let _lock = lock_folder(folder, false)?;
    let (files, warnings) = read_note_files(folder)?;
    let (layout, error) = match read_layout_contents(folder) {
        Ok(raw) => (raw, None),
        Err(message) => (None, Some(message)),
    };
    check_folder(folder, &id)?;
    Ok((files, warnings, id, layout, error))
}

pub fn read_layout(folder: &Path) -> Result<Option<String>, String> {
    let _lock = lock_folder(folder, false)?;
    read_layout_contents(folder)
}

fn read_layout_contents(folder: &Path) -> Result<Option<String>, String> {
    let raw = read_regular(&folder.join(LAYOUT))?;
    if raw.is_none() {
        check_staged(folder, true)?;
    }
    Ok(raw)
}

// A Finder tag, ACL change or a second hard link may leave the bytes unchanged.
#[cfg(unix)]
fn same_revision(original: &fs::Metadata, current: &fs::Metadata) -> bool {
    original.dev() == current.dev()
        && original.ino() == current.ino()
        && original.len() == current.len()
        && original.mode() == current.mode()
        && original.uid() == current.uid()
        && original.gid() == current.gid()
        && original.ctime() == current.ctime()
        && original.ctime_nsec() == current.ctime_nsec()
        && current.nlink() == 1
}

// NamedTempFile defaults to 0600. Apply the original sharing rules only to the
// replacement, without taking ownership of another user's file or copying setid.
#[cfg(unix)]
fn preserve_access(
    original: &fs::Metadata,
    source: &fs::File,
    replacement: &fs::File,
) -> std::io::Result<()> {
    let new = replacement.metadata()?;
    if original.uid() != new.uid() {
        return Err(std::io::Error::other("The file has a different owner."));
    }
    if original.gid() != new.gid() {
        std::os::unix::fs::fchown(replacement, None, Some(original.gid()))?;
        if replacement.metadata()?.gid() != original.gid() {
            return Err(std::io::Error::other(
                "The file's group could not be preserved.",
            ));
        }
    }
    #[cfg(target_os = "macos")]
    macos::preserve(source, replacement)?;
    #[cfg(not(target_os = "macos"))]
    let _ = source;
    let mode = original.mode() & 0o777;
    if mode != new.mode() & 0o777 {
        replacement.set_permissions(fs::Permissions::from_mode(mode))?;
    }
    Ok(())
}

// A shared directory can add inherited ACL entries even when the requested
// creation mode is 0600. Keep staged bytes owner-only, including on failure.
// Only replacements regain the original document's explicit sharing rules.
pub fn private_temp(folder: &Path) -> Result<tempfile::NamedTempFile, String> {
    let tmp = tempfile::NamedTempFile::new_in(folder).map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    macos::prepare_private_temp(tmp.as_file())
        .map_err(|e| format!("Cannot create a private temporary file. {e}"))?;
    Ok(tmp)
}

// A layout is optional and can be damaged. Only an actual archive marker
// on the target document should block an otherwise valid Markdown edit.
// This runs under the same lock as the content check and replacement.
fn is_archived(folder: &Path, stem: &str) -> bool {
    let Ok(Some(raw)) = read_regular(&folder.join(LAYOUT)) else {
        return false;
    };
    if !raw.contains("archivedAt") && !raw.contains("\\u") {
        return false;
    }
    serde_json::from_str::<serde_json::Value>(&raw)
        .ok()
        .and_then(|layout| layout["notes"][stem]["archivedAt"].as_f64())
        .is_some_and(|archived| archived > 0.0)
}

// APFS can still resolve the old spelling after a case-only rename. The
// exact Markdown stem is also the key for archive state and pins. Comparing
// bytes or the inode alone would allow the old ID to write the new one.
fn same_filename(path: &Path) -> bool {
    fs::canonicalize(path).is_ok_and(|actual| actual.file_name() == path.file_name())
}

fn write_authored<'a>(
    folder: &Path,
    opened: &str,
    name: &str,
    body: &str,
    expected: Option<&str>,
    legacy: impl IntoIterator<Item = (&'a str, Option<&'a str>)>,
    absent_overrides: &[String],
) -> Result<(), String> {
    check_folder(folder, opened)?;
    // A different writer may hold this lock for a while. Do not leave
    // staged text in the old directory if the path changes during that wait.
    let _lock = lock_folder(folder, true)?;
    check_folder(folder, opened)?;
    if let Some(stem) = name.strip_suffix(".md") {
        if is_archived(folder, stem) {
            return Err("This note was archived in another window. Save a copy or reload the Space to restore it.".into());
        }
    }
    let mut tmp = private_temp(folder)?;
    let recovery = if name == LAYOUT {
        ""
    } else {
        " Use Save as copy to keep the edit."
    };
    #[cfg(unix)]
    let metadata_error =
        |e| format!("Cannot preserve permissions or metadata for {name}. {e}{recovery}");
    tmp.write_all(body.as_bytes()).map_err(|e| e.to_string())?;
    if expected.is_none() {
        tmp.as_file().sync_all().map_err(|e| e.to_string())?;
    }

    check_folder(folder, opened)?;
    let target = folder.join(name);
    let conflict = || format!("{name} changed on disk. Reopen this Space to see the latest copy.");
    for (day, snapshot) in legacy {
        let journal = folder.join(format!("{day}.md"));
        if !valid_day(day)
            || read_regular(&journal)?.as_deref() != snapshot
            || (snapshot.is_some() && !same_filename(&journal))
        {
            return Err(format!(
                "{day}.md changed on disk. Reopen this Space before editing."
            ));
        }
        if let Some(stem) = name.strip_suffix(".md") {
            // Only first numbered overrides have a journal precondition.
            // This lock also protects the layout from competing writers.
            legacy::verify_row(folder, stem, snapshot)?;
        }
    }
    // A formerly hidden numbered document may have returned since the
    // journal was read. Never reassign its fingerprint, even if unreadable.
    if !absent_overrides.is_empty() {
        check_staged(folder, false)?;
        for id in absent_overrides {
            if !valid_file_stem(id)
                || !id.contains('@')
                || !matches!(folder.join(format!("{id}.md")).symlink_metadata(),
                    Err(e) if e.kind() == ErrorKind::NotFound)
            {
                return Err(format!(
                    "{id}.md may override this scratchpad line. Reload this Space."
                ));
            }
        }
    }
    if let Some(expected) = expected {
        let original = target.symlink_metadata().map_err(|e| match e.kind() {
            ErrorKind::NotFound => conflict(),
            _ => e.to_string(),
        })?;
        if !original.is_file() {
            return Err(conflict());
        }
        #[cfg(unix)]
        if original.nlink() != 1 {
            return Err(format!(
                "Replacing {name} would break a hard link.{recovery}"
            ));
        }
        if original.permissions().readonly() {
            return Err(format!("{name} is read-only.{recovery}"));
        }
        // Replacement needs only directory access. Check effective file access
        // too, without truncating the file. A group write bit alone can make
        // readonly() false even when this user is denied a write.
        #[cfg(target_os = "macos")]
        let source = macos::open_for_replacement(&_lock, name, &target);
        #[cfg(not(target_os = "macos"))]
        let source = fs::File::options().read(true).write(true).open(&target);
        let source = source.map_err(|e| format!("Cannot write {name}. {e}{recovery}"))?;
        #[cfg(unix)]
        if !same_revision(&original, &source.metadata().map_err(|e| e.to_string())?) {
            return Err(conflict());
        }
        if std::io::read_to_string(&source).map_err(|e| e.to_string())? != expected {
            return Err(conflict());
        }
        #[cfg(unix)]
        preserve_access(&original, &source, tmp.as_file()).map_err(metadata_error)?;
        tmp.as_file().sync_all().map_err(|e| e.to_string())?;
        check_folder(folder, opened)?;
        #[cfg(unix)]
        if !same_revision(
            &original,
            &target.symlink_metadata().map_err(|_| conflict())?,
        ) {
            return Err(conflict());
        }
        if name != LAYOUT && !same_filename(&target) {
            return Err(conflict());
        }
        tmp.persist(target).map_err(|e| e.to_string())?;
    } else {
        if name == LAYOUT {
            check_staged(folder, true)?;
        }
        check_folder(folder, opened)?;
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
    opened: &str,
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
    write_authored(
        folder,
        opened,
        &format!("{stem}.md"),
        body,
        expected,
        legacy,
        &[],
    )
}

pub fn write_layout(
    folder: &Path,
    opened: &str,
    body: &str,
    expected: Option<&str>,
    scratchpads: &Files,
    absent_overrides: &[String],
) -> Result<(), String> {
    let days = scratchpads
        .iter()
        .map(|(day, content)| (day.as_str(), Some(content.as_str())));
    write_authored(
        folder,
        opened,
        LAYOUT,
        body,
        expected,
        days,
        absent_overrides,
    )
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
    opened: &str,
    expected: &Files,
    expected_layout: Option<&str>,
    trash: impl FnOnce(&Path) -> Result<(), String>,
) -> Result<(), String> {
    let _lock = lock_folder(folder, true)?;
    check_folder(folder, opened)?;
    verify_space(folder, expected, expected_layout)?;
    check_folder(folder, opened)?;
    let mut names: Vec<_> = expected.keys().map(|id| format!("{id}.md")).collect();
    if expected_layout.is_some() {
        names.push(LAYOUT.into());
    }
    let staged = tempfile::Builder::new()
        .prefix(ERASE_PREFIX)
        .rand_bytes(ERASE_SUFFIX_LEN)
        .tempdir_in(folder)
        .map_err(|e| e.to_string())?
        .keep();
    let mut moved = Vec::new();
    let result = names
        .iter()
        .try_for_each(|name| {
            check_folder(folder, opened)?;
            fs::rename(folder.join(name), staged.join(name)).map_err(|e| e.to_string())?;
            moved.push(name);
            Ok(())
        })
        .and_then(|_| verify_space(&staged, expected, expected_layout))
        .and_then(|_| check_folder(folder, opened))
        .and_then(|_| trash(&staged));
    if let Err(err) = result {
        if check_folder(folder, opened).is_err() {
            return Err(format!(
                "{err}. Check the original Space for the recovery folder {}.",
                staged.file_name().unwrap_or_default().to_string_lossy()
            ));
        }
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
    const LINE: &str = "2026-12-11@1";

    fn line_layout(hash: &str) -> serde_json::Value {
        serde_json::json!({
            "version": 1, "nextCaptureOrder": 2,
            "notes": { (LINE): {
                "id": LINE, "date": "2026-12-11", "captureOrder": 1,
                "pinned": false, "legacyLineHash": hash, "legacyOverride": true
            }}
        })
    }

    fn read_space(dir: &Path) -> Result<(Files, Vec<String>), String> {
        read_snapshot(dir).map(|(files, warnings, ..)| (files, warnings))
    }

    fn write_note(
        dir: &Path,
        stem: &str,
        body: &str,
        old: Option<&str>,
        day: Option<&str>,
    ) -> Result<(), String> {
        super::write_note(dir, &folder_id(dir)?, stem, body, old, day)
    }

    fn write_layout(dir: &Path, body: &str, old: Option<&str>) -> Result<(), String> {
        super::write_layout(dir, &folder_id(dir)?, body, old, &Files::new(), &[])
    }

    fn erase_notes(
        dir: &Path,
        files: &Files,
        layout: Option<&str>,
        trash: impl FnOnce(&Path) -> Result<(), String>,
    ) -> Result<(), String> {
        super::erase_notes(dir, &folder_id(dir)?, files, layout, trash)
    }

    #[cfg(unix)]
    #[test]
    fn replaced_folders_never_receive_a_stale_write_or_erase_even_with_identical_files() {
        use std::os::unix::fs::symlink;
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("Spaces/A");
        let other = root.path().join("Spaces/B");
        fs::create_dir_all(&path).unwrap();
        fs::create_dir_all(&other).unwrap();
        for dir in [&path, &other] {
            fs::write(dir.join(FILE), "original").unwrap();
            fs::write(dir.join(LAYOUT), "layout").unwrap();
        }
        let (files, _, opened, layout, error) = read_snapshot(&path).unwrap();
        assert_eq!(layout.as_deref(), Some("layout"));
        assert_eq!(error, None);
        let verify = || {
            assert!(
                super::write_note(&path, &opened, NOTE, "edit", Some("original"), None).is_err()
            );
            assert!(super::write_note(&path, &opened, "2026-12-11@de", "new", None, None).is_err());
            assert!(super::write_layout(
                &path,
                &opened,
                "edit",
                Some("layout"),
                &Files::new(),
                &[]
            )
            .is_err());
            assert!(
                super::erase_notes(&path, &opened, &files, layout.as_deref(), |_| panic!(
                    "No Trash"
                ))
                .is_err()
            );
            assert_eq!(fs::read_to_string(path.join(FILE)).unwrap(), "original");
            assert_eq!(fs::read_to_string(path.join(LAYOUT)).unwrap(), "layout");
            assert_eq!(fs::read_dir(&path).unwrap().count(), 2);
        };
        fs::rename(&path, root.path().join("Original")).unwrap();
        symlink(&other, &path).unwrap();
        assert!(read_snapshot(&path).is_err());
        verify();
        fs::remove_file(&path).unwrap();
        fs::rename(&other, &path).unwrap();
        verify();
        let reopened = read_snapshot(&path).unwrap().2;
        assert_ne!(opened, reopened);
        super::write_note(&path, &reopened, NOTE, "deliberate", Some("original"), None).unwrap();
        assert_eq!(
            fs::read_to_string(root.path().join("Original").join(FILE)).unwrap(),
            "original"
        );
    }

    #[test]
    fn a_case_only_rename_cannot_redirect_a_stale_save_to_another_document_id() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        fs::write(dir.join(FILE), "old").unwrap();
        let opened = read_snapshot(dir).unwrap().2;
        let renamed = "2026-12-11@ABC.md";
        fs::rename(dir.join(FILE), dir.join(renamed)).unwrap();
        let layout = r#"{"notes":{"2026-12-11@ABC":{"archivedAt":12}}}"#;
        fs::write(dir.join(LAYOUT), layout).unwrap();
        let edit = |id: &str| super::write_note(dir, &opened, id, "new", Some("old"), None);
        assert!(edit("2026-12-11@ABC").unwrap_err().contains("archived"));
        assert!(edit(NOTE).unwrap_err().contains("changed on disk"));
        assert_eq!(fs::read_to_string(dir.join(renamed)).unwrap(), "old");
        assert_eq!(fs::read_to_string(dir.join(LAYOUT)).unwrap(), layout);
        assert_eq!(fs::read_dir(dir).unwrap().count(), 2);
        // Explicitly reopening the unarchived spelling still works.
        fs::write(dir.join(LAYOUT), "{}").unwrap();
        edit("2026-12-11@ABC").unwrap();
        assert_eq!(fs::read_to_string(dir.join(renamed)).unwrap(), "new");
    }

    #[test]
    fn a_renamed_journal_cannot_supply_a_stale_layout_binding() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let day = "2026-12-11";
        let days = Files::from([(day.to_string(), "journal".to_string())]);
        fs::write(dir.join("2026-12-11.md"), "journal").unwrap();
        let opened = read_snapshot(dir).unwrap().2;
        fs::rename(dir.join("2026-12-11.md"), dir.join("2026-12-11.MD")).unwrap();
        let result = super::write_layout(dir, &opened, "new", None, &days, &[]);
        assert!(result.unwrap_err().contains("changed on disk"));
        assert!(!dir.join(LAYOUT).exists());
        assert_eq!(fs::read_dir(dir).unwrap().count(), 1);
    }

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

    #[cfg(unix)]
    #[test]
    fn contended_reads_and_writes_time_out_before_staging_and_can_retry() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        fs::write(dir.join(FILE), "original").unwrap();
        let lock = lock_folder(dir, true).unwrap();
        std::thread::scope(|scope| {
            let read = scope.spawn(|| read_snapshot(dir));
            let write = scope.spawn(|| write_note(dir, NOTE, "pending", Some("original"), None));
            assert!(read.join().unwrap().unwrap_err().contains("busy"));
            assert!(write.join().unwrap().unwrap_err().contains("busy"));
        });
        assert_eq!(fs::read_dir(dir).unwrap().count(), 1);
        drop(lock);
        assert_eq!(read_space(dir).unwrap().0[NOTE], "original");
        write_note(dir, NOTE, "retry", Some("original"), None).unwrap();
        assert_eq!(read_space(dir).unwrap().0[NOTE], "retry");
    }

    #[cfg(unix)]
    #[test]
    fn a_waiting_writer_does_not_stage_text_before_locking_the_folder() {
        use std::{sync::mpsc, thread, time::Duration};
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("Current");
        let moved = root.path().join("Moved");
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join(FILE), "original").unwrap();
        let opened = folder_id(&dir).unwrap();
        let lock = lock_folder(&dir, true).unwrap();
        let (started, ready) = mpsc::sync_channel(0);
        let target = dir.clone();
        let writer = thread::spawn(move || {
            started.send(()).unwrap();
            super::write_note(&target, &opened, NOTE, "pending", Some("original"), None)
        });
        ready.recv().unwrap();
        // Let the concurrent save reach a held lock, then simulate a move.
        thread::sleep(Duration::from_millis(80));
        fs::rename(&dir, &moved).unwrap();
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join(FILE), "replacement").unwrap();
        drop(lock);
        assert!(writer.join().unwrap().is_err());
        for (path, text) in [(moved, "original"), (dir, "replacement")] {
            assert_eq!(fs::read_dir(&path).unwrap().count(), 1);
            assert_eq!(fs::read_to_string(path.join(FILE)).unwrap(), text);
        }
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
        assert!(write_note(dir, line, "edited", None, Some(changed)).is_err());
        fs::write(
            dir.join(LAYOUT),
            line_layout("df6b0c7430785b94").to_string(),
        )
        .unwrap();
        write_note(dir, line, "edited", None, Some(changed)).unwrap();
        assert_eq!(fs::read_to_string(legacy).unwrap(), changed);
        assert_eq!(read_space(dir).unwrap().0[line], "edited");
    }

    #[test]
    fn first_override_checks_the_saved_row_and_rejects_ambiguous_layouts() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let day = "- First\r\n  - [ ] 臺北 🍃\t\r\n";
        fs::write(dir.join("2026-12-11.md"), day).unwrap();
        // Shared with the browser test. Hash the raw line excluding its CR.
        let mut valid = line_layout("f73ca79c10c0b2ab");
        valid["extra"] = serde_json::json!([{"example": "a:b\\\"c"}]);
        let raw = valid.to_string();
        for invalid in [
            "{".to_owned(),
            r#"{"version":1,"nextCaptureOrder":1,"notes":{}}"#.to_owned(),
            line_layout("cbf29ce484222325").to_string(),
            raw.replace("\"version\":1", "\"version\":2"),
            raw.replace("\"legacyOverride\":true,", ""),
            raw.replace("\"legacyOverride\":true", "\"legacyOverride\":false"),
            raw.replace("\"pinned\":false", "\"pinned\":true"),
            raw.replace("\"date\":\"2026-12-11\"", "\"date\":\"2026-12-10\""),
            raw.replace("\"notes\":", r#""not\u0065s":{},"notes":"#),
            raw.replace(
                "\"legacyLineHash\":",
                r#""legacyLineHash":"bad","legacyLineHash":"#,
            ),
        ] {
            fs::write(dir.join(LAYOUT), &invalid).unwrap();
            let err = write_note(dir, LINE, "override", None, Some(day)).unwrap_err();
            assert!(err.contains("Save as copy"), "{invalid}");
            assert_eq!(fs::read_to_string(dir.join(LAYOUT)).unwrap(), invalid);
            assert_eq!(fs::read_dir(dir).unwrap().count(), 2);
        }
        fs::write(dir.join(LAYOUT), &raw).unwrap();
        write_note(dir, LINE, "override", None, Some(day)).unwrap();
        assert_eq!(fs::read_to_string(dir.join(LAYOUT)).unwrap(), raw);
        assert_eq!(fs::read_to_string(dir.join("2026-12-11.md")).unwrap(), day);
    }

    #[test]
    fn recovered_numbered_documents_need_a_durable_empty_row_before_creation_only() {
        for day in [
            None,
            Some("First"),
            Some("First\n  \t\r\nThird"),
            Some("First\n\u{feff}"),
        ] {
            let root = tempfile::tempdir().unwrap();
            let dir = root.path();
            if let Some(content) = day {
                fs::write(dir.join("2026-12-11.md"), content).unwrap();
            }
            assert!(write_note(dir, LINE, "recovery", None, day).is_err());
            fs::write(
                dir.join(LAYOUT),
                line_layout("cbf29ce484222325").to_string(),
            )
            .unwrap();
            write_note(dir, LINE, "recovery", None, day).unwrap();
            fs::write(dir.join(LAYOUT), "{").unwrap();
            write_note(dir, LINE, "edited", Some("recovery"), None).unwrap();
            write_note(dir, NOTE, "independent", None, None).unwrap();
            assert_eq!(read_space(dir).unwrap().0[LINE], "edited");
            assert_eq!(fs::read_to_string(dir.join(LAYOUT)).unwrap(), "{");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_layout_reset_while_waiting_for_the_writer_lock_blocks_the_override() {
        use std::{sync::mpsc, thread, time::Duration};
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let day = "- First\n- Original";
        fs::write(dir.join("2026-12-11.md"), day).unwrap();
        fs::write(
            dir.join(LAYOUT),
            line_layout("474390f274f431c7").to_string(),
        )
        .unwrap();
        let opened = folder_id(dir).unwrap();
        let lock = lock_folder(dir, true).unwrap();
        let (started, ready) = mpsc::sync_channel(0);
        thread::scope(|scope| {
            let writer = scope.spawn(|| {
                started.send(()).unwrap();
                super::write_note(dir, &opened, LINE, "override", None, Some(day))
            });
            ready.recv().unwrap();
            thread::sleep(Duration::from_millis(60));
            fs::remove_file(dir.join(LAYOUT)).unwrap();
            drop(lock);
            assert!(writer.join().unwrap().unwrap_err().contains("Save as copy"));
        });
        assert_eq!(fs::read_dir(dir).unwrap().count(), 1);
        assert_eq!(fs::read_to_string(dir.join("2026-12-11.md")).unwrap(), day);
    }

    #[test]
    fn an_archive_protects_its_document_and_daily_row_under_the_writer_lock() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let line = "2026-12-11@1";
        let day = "One\nTwo";
        fs::write(dir.join("2026-12-11.md"), day).unwrap();
        write_note(dir, NOTE, "original", None, None).unwrap();
        let layout = r#"{"version":1,"notes":{"2026-12-11@abc":{"archivedAt":3},"2026-12-11@1":{"archivedAt":4}}}"#;
        write_layout(dir, layout, None).unwrap();
        assert!(write_note(dir, NOTE, "replacement", Some("original"), None)
            .unwrap_err()
            .contains("archived"));
        assert!(write_note(dir, line, "override", None, Some(day))
            .unwrap_err()
            .contains("archived"));
        write_note(dir, "2026-12-11@def", "copy", None, None).unwrap();
        assert_eq!(fs::read_to_string(dir.join(FILE)).unwrap(), "original");
        assert!(!dir.join("2026-12-11@1.md").exists());
        assert_eq!(read_layout(dir).unwrap().as_deref(), Some(layout));
        write_layout(dir, "{", Some(layout)).unwrap();
        write_note(dir, NOTE, "edited", Some("original"), None).unwrap();
    }

    #[test]
    fn archived_line_changes_require_the_original_daily_document() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let opened = folder_id(dir).unwrap();
        let date = "2026-12-11";
        let days = Files::from([(date.to_string(), "- One\n- Two".to_string())]);
        let path = dir.join(format!("{date}.md"));
        fs::write(&path, &days[date]).unwrap();
        super::write_layout(dir, &opened, "pins", None, &days, &[]).unwrap();
        fs::write(&path, "- Added\n- One\n- Two").unwrap();
        assert!(super::write_layout(dir, &opened, "archived", Some("pins"), &days, &[]).is_err());
        assert_eq!(read_layout(dir).unwrap().as_deref(), Some("pins"));
        assert_eq!(fs::read_to_string(&path).unwrap(), "- Added\n- One\n- Two");
    }

    #[test]
    fn changing_a_journal_binding_checks_for_unreadable_returned_or_staged_overrides() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let opened = folder_id(dir).unwrap();
        let file = dir.join(format!("{LINE}.md"));
        fs::write(dir.join(LAYOUT), "original").unwrap();
        let rebind = || {
            super::write_layout(
                dir,
                &opened,
                "new",
                Some("original"),
                &Files::new(),
                &[LINE.into()],
            )
        };
        fs::write(&file, [0xff]).unwrap();
        assert!(rebind().is_err());
        fs::write(&file, "restored").unwrap();
        assert!(rebind().is_err());
        let staged = dir.join("Lattice notes abc123");
        fs::create_dir(&staged).unwrap();
        fs::rename(&file, staged.join(file.file_name().unwrap())).unwrap();
        assert!(rebind().is_err());
        assert_eq!(read_layout(dir).unwrap().as_deref(), Some("original"));
        fs::rename(&staged, dir.join("Backup")).unwrap();
        rebind().unwrap();
        assert_eq!(read_layout(dir).unwrap().as_deref(), Some("new"));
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
        fs::set_permissions(&read_only, fs::Permissions::from_mode(0o460)).unwrap();
        if fs::OpenOptions::new().write(true).open(&read_only).is_err() {
            assert!(write_note(dir, "2026-12-11@a", "unsafe", Some("safe"), None).is_err());
        }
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

    #[cfg(unix)]
    #[test]
    fn replacement_does_not_split_hard_linked_notes_or_layouts() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        for name in [FILE, LAYOUT] {
            let path = dir.join(name);
            let link = dir.join(format!("linked-{name}"));
            fs::write(&path, "old").unwrap();
            fs::hard_link(&path, &link).unwrap();
            let error = if name == LAYOUT {
                write_layout(dir, "new", Some("old"))
            } else {
                write_note(dir, NOTE, "new", Some("old"), None)
            }
            .unwrap_err();
            assert!(error.contains("hard link"));
            assert_eq!(error.contains("Save as copy"), name == FILE);
            assert_eq!(fs::read_to_string(&path).unwrap(), "old");
            assert_eq!(
                path.metadata().unwrap().ino(),
                link.metadata().unwrap().ino()
            );
        }
        assert_eq!(fs::read_dir(dir).unwrap().count(), 4);
    }

    #[cfg(target_os = "macos")]
    fn mac_tool(tool: &str, args: &[&str], path: &Path) -> String {
        let result = std::process::Command::new(tool)
            .args(args)
            .arg(path)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        String::from_utf8(result.stdout).unwrap()
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_preserves_finder_tags_and_binary_attributes_but_not_stale_checksums() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let path = dir.join(FILE);
        fs::write(&path, "old").unwrap();
        let attr = |args: &[&str]| mac_tool("/usr/bin/xattr", args, &path);
        let tags = "com.apple.metadata:_kMDItemUserTags";
        let plist = "<plist version=\"1.0\"><array><string>Blue\n4</string></array></plist>";
        attr(&["-w", tags, plist]);
        let quarantine = "0081;00000001;LatticeTests;";
        attr(&["-w", "com.apple.quarantine", quarantine]);
        // Preserve legacy Finder type/creator codes along with tag colors.
        let finder = "5445585474747874000000000000000000000000000000000000000000000000";
        attr(&["-wx", "com.apple.FinderInfo", finder]);
        let original_finder = attr(&["-px", "com.apple.FinderInfo"]);
        attr(&["-wx", "org.example.binary", "00ff4200"]);
        attr(&["-w", "org.example.empty", ""]);
        attr(&["-w", "org.example.checksum#C", "stale"]);
        attr(&["-w", "org.example.transient#N", "temporary"]);
        let binary = attr(&["-px", "org.example.binary"]);
        let original = path.metadata().unwrap();
        write_note(dir, NOTE, "new", Some("old"), None).unwrap();
        let new = path.metadata().unwrap();
        assert_ne!(new.ino(), original.ino());
        assert_eq!((new.uid(), new.gid()), (original.uid(), original.gid()));
        assert_eq!(fs::read_to_string(&path).unwrap(), "new");
        assert_eq!(attr(&["-p", tags]).trim_end(), plist);
        assert_eq!(attr(&["-p", "com.apple.quarantine"]).trim_end(), quarantine);
        assert_eq!(attr(&["-px", "com.apple.FinderInfo"]), original_finder);
        assert_eq!(attr(&["-px", "org.example.binary"]), binary);
        assert!(attr(&["-px", "org.example.empty"]).trim().is_empty());
        let names = attr(&[]);
        assert!(!names.contains("org.example.checksum#C"));
        assert!(!names.contains("org.example.transient#N"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_edit_preserves_finder_visibility_and_date_created() {
        use std::os::macos::fs::MetadataExt as MacMetadata;
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let path = dir.join(FILE);
        fs::write(&path, "old").unwrap();
        mac_tool("/usr/bin/touch", &["-t", "202105060708.09"], &path);
        mac_tool("/usr/bin/chflags", &["hidden,nodump"], &path);
        let old = path.metadata().unwrap();
        write_note(dir, NOTE, "edited", Some("old"), None).unwrap();
        let updated = path.metadata().unwrap();
        assert_eq!(updated.st_flags() & 0x8001, 0x8001);
        assert_eq!(updated.created().unwrap(), old.created().unwrap());
        assert!(updated.modified().unwrap() > old.modified().unwrap());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_keeps_a_document_with_a_resource_fork_intact() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let path = dir.join(FILE);
        let fork = path.join("..namedfork/rsrc");
        fs::write(&path, "old").unwrap();
        fs::write(&fork, b"custom icon or legacy content").unwrap();
        let error = write_note(dir, NOTE, "edit", Some("old"), None).unwrap_err();
        assert!(error.contains("resource fork") && error.contains("Save as copy"));
        assert_eq!(fs::read_to_string(&path).unwrap(), "old");
        assert_eq!(fs::read(fork).unwrap(), b"custom icon or legacy content");
        assert_eq!(fs::read_dir(dir).unwrap().count(), 1);
        write_note(dir, "2026-12-11@abc1", "edit", None, None).unwrap();
        assert_eq!(
            fs::read_to_string(dir.join("2026-12-11@abc1.md")).unwrap(),
            "edit"
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_new_notes_and_layout_are_readable_and_private_under_inherited_rules() {
        for rule in ["allow read", "deny read", "deny delete"] {
            let root = tempfile::tempdir().unwrap();
            let dir = root.path();
            mac_tool(
                "/bin/chmod",
                &["+a", &format!("everyone {rule},file_inherit,only_inherit")],
                dir,
            );
            write_note(dir, NOTE, "private", None, None).unwrap();
            write_layout(dir, "private", None).unwrap();
            assert!(write_note(dir, NOTE, "competing", None, None).is_err());
            assert_eq!(fs::read_dir(dir).unwrap().count(), 2);
            for name in [FILE, LAYOUT] {
                let path = dir.join(name);
                assert_eq!(fs::read_to_string(&path).unwrap(), "private");
                assert_eq!(path.metadata().unwrap().mode() & 0o077, 0);
                assert_eq!(mac_tool("/bin/ls", &["-lne"], &path).lines().count(), 1);
            }
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_preserves_exact_acl_even_when_the_folder_adds_new_rules() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let path = dir.join(FILE);
        write_note(dir, NOTE, "old", None, None).unwrap();
        // The built-in everyone group differs from the parent on a typical Mac.
        // Keep the fixture owner-only while exercising the group transfer.
        let original_file = fs::File::open(&path).unwrap();
        const EVERYONE: u32 = 12;
        std::os::unix::fs::fchown(&original_file, None, Some(EVERYONE)).unwrap();
        mac_tool("/bin/chmod", &["+a", "everyone deny append"], &path);
        let acl = || {
            mac_tool("/bin/ls", &["-lne"], &path)
                .lines()
                .skip(1)
                .collect::<String>()
        };
        let original = acl();
        assert!(!original.is_empty());
        mac_tool(
            "/bin/chmod",
            &["+a", "everyone deny execute,file_inherit,only_inherit"],
            dir,
        );
        write_note(dir, NOTE, "new", Some("old"), None).unwrap();
        assert_eq!(acl(), original);
        assert_eq!(path.metadata().unwrap().gid(), EVERYONE);
        assert_eq!(fs::read_to_string(&path).unwrap(), "new");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_denied_metadata_or_replacement_does_not_leave_a_temporary_copy() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let path = dir.join(FILE);
        fs::write(&path, "old").unwrap();
        mac_tool(
            "/usr/bin/xattr",
            &["-w", "org.example.tag", "original"],
            &path,
        );
        for restriction in ["everyone deny readextattr", "everyone deny delete"] {
            mac_tool("/bin/chmod", &["+a", restriction], &path);
            let original = path.metadata().unwrap();
            let result = write_note(dir, NOTE, "new", Some("old"), None);
            for file in fs::read_dir(dir).unwrap() {
                mac_tool("/bin/chmod", &["-N"], &file.unwrap().path());
            }
            let error = result.unwrap_err();
            if restriction.ends_with("readextattr") {
                assert!(error.contains("metadata") && error.contains("Save as copy"));
            }
            assert_eq!(original.ino(), path.metadata().unwrap().ino());
            assert_eq!(fs::read_to_string(&path).unwrap(), "old");
            assert_eq!(fs::read_dir(dir).unwrap().count(), 1);
        }
        assert_eq!(
            mac_tool("/usr/bin/xattr", &["-p", "org.example.tag"], &path).trim(),
            "original"
        );
    }

    #[cfg(unix)]
    #[test]
    fn same_owner_writes_preserve_access_modes_on_notes_and_layouts() {
        use std::os::unix::fs::PermissionsExt;
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        for (name, mode) in [(FILE, 0o640), (LAYOUT, 0o644)] {
            fs::write(dir.join(name), "old").unwrap();
            fs::set_permissions(dir.join(name), fs::Permissions::from_mode(mode)).unwrap();
        }
        write_note(dir, NOTE, "new", Some("old"), None).unwrap();
        write_layout(dir, "new", Some("old")).unwrap();
        for (name, mode) in [(FILE, 0o640), (LAYOUT, 0o644)] {
            let path = dir.join(name);
            assert_eq!(fs::read_to_string(&path).unwrap(), "new");
            assert_eq!(path.metadata().unwrap().permissions().mode() & 0o777, mode);
        }
        let new_note = "2026-12-11@abc1";
        write_note(dir, new_note, "new", None, None).unwrap();
        let path = dir.join(format!("{new_note}.md"));
        assert_eq!(path.metadata().unwrap().permissions().mode() & 0o077, 0);
    }

    #[test]
    fn interrupted_erase_reports_recovery_location_and_blocks_another_erase() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let staged = dir.join("Lattice notes h1k2z3");
        fs::create_dir(&staged).unwrap();
        fs::write(staged.join(FILE), "first").unwrap();
        fs::write(dir.join("2026-12-10.md"), "- Second").unwrap();
        let (files, warnings) = read_space(dir).unwrap();
        assert_eq!(files.len(), 1);
        assert_eq!(files["2026-12-10"], "- Second");
        assert_eq!(warnings.len(), 1);
        assert!(warnings[0].contains(&staged.display().to_string()));
        assert!(erase_notes(dir, &files, None, |_| panic!()).is_err());
        assert_eq!(fs::read_to_string(staged.join(FILE)).unwrap(), "first");
        fs::rename(staged.join(FILE), dir.join(FILE)).unwrap();
        assert!(read_space(dir).unwrap().1.is_empty());
        fs::write(staged.join(LAYOUT), "pins").unwrap();
        assert_eq!(read_space(dir).unwrap().1.len(), 1);
        assert!(read_layout(dir).is_err());
        assert!(write_layout(dir, "replacement", None).is_err());
        assert!(!dir.join(LAYOUT).exists());
        fs::rename(staged.join(LAYOUT), dir.join(LAYOUT)).unwrap();
        assert_eq!(read_layout(dir).unwrap().as_deref(), Some("pins"));
        assert!(read_space(dir).unwrap().1.is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn recovery_scan_skips_unrelated_directories_and_links() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let unrelated = dir.join("Lattice notes about travel");
        fs::create_dir(&unrelated).unwrap();
        fs::write(unrelated.join(LAYOUT), "private").unwrap();
        std::os::unix::fs::symlink(&unrelated, dir.join("Lattice notes abc123")).unwrap();
        let other = dir.join("Lattice notes def456");
        fs::create_dir(&other).unwrap();
        fs::write(other.join("README.md"), "unrelated").unwrap();
        assert!(read_space(dir).unwrap().1.is_empty());
        assert_eq!(read_layout(dir).unwrap(), None);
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
        let (current, warnings) = read_space(dir).unwrap();
        assert_eq!(current[NOTE], "external");
        assert_eq!(warnings.len(), 1);
        assert!(warnings[0].contains(&staged.display().to_string()));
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
