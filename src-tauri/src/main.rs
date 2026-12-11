use std::{
    collections::BTreeMap,
    fs,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
};
use tauri::Manager;

fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

fn directory(app: &tauri::AppHandle, dir: &str) -> Result<PathBuf, String> {
    let path = if dir.is_empty() {
        app.path()
            .document_dir()
            .map_err(|e| e.to_string())?
            .join("SpatialNotes")
    } else {
        PathBuf::from(dir)
    };
    fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    Ok(path)
}

fn valid_space_name(name: &str) -> bool {
    !name.trim().is_empty()
        && !name.starts_with('.')
        && !name.contains(['/', '\\', ':'])
        && !name.chars().any(char::is_control)
        && name.len() <= 255
}

#[tauri::command]
fn list_spaces(app: tauri::AppHandle, dir: String) -> Result<Vec<(String, String)>, String> {
    let spaces = directory(&app, &dir)?.join("Spaces");
    let entries = match fs::read_dir(spaces) {
        Ok(entries) => entries,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(vec![]),
        Err(err) => return Err(err.to_string()),
    };
    let mut result = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if valid_space_name(&name) && entry.file_type().map_err(|e| e.to_string())?.is_dir() {
            result.push((name, entry.path().to_string_lossy().into_owned()));
        }
    }
    Ok(result)
}

#[tauri::command]
fn create_space(app: tauri::AppHandle, dir: String, name: String) -> Result<String, String> {
    if !valid_space_name(&name) {
        return Err("Invalid Space name".into());
    }
    let spaces = directory(&app, &dir)?.join("Spaces");
    fs::create_dir_all(&spaces).map_err(|e| e.to_string())?;
    let path = spaces.join(name);
    fs::create_dir(&path).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

fn semantic_cache_path(app: &tauri::AppHandle, dir: &str) -> Result<(PathBuf, PathBuf), String> {
    let folder = directory(app, dir)?;
    let canonical = fs::canonicalize(&folder).unwrap_or(folder);
    let cache_dir = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&cache_dir).map_err(|e| e.to_string())?;
    let hash = fnv1a_64(canonical.to_string_lossy().as_bytes());
    let cache_path = cache_dir.join(format!("semantic-cache-{hash:016x}.json"));
    Ok((cache_dir, cache_path))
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

#[tauri::command]
fn read_days(app: tauri::AppHandle, dir: String) -> Result<BTreeMap<String, String>, String> {
    read_note_files(&directory(&app, &dir)?)
}

fn read_note_files(folder: &Path) -> Result<BTreeMap<String, String>, String> {
    let mut days = BTreeMap::new();
    for entry in fs::read_dir(folder).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if let Some(day) = name.strip_suffix(".md").filter(|d| valid_file_stem(d)) {
            if entry.file_type().map_err(|e| e.to_string())?.is_file() {
                days.insert(
                    day.to_owned(),
                    fs::read_to_string(entry.path()).map_err(|e| e.to_string())?,
                );
            }
        }
    }
    Ok(days)
}

// Only move regular files recognized by the same reader that populates the Space.
// Keep the staging directory on failure so no user data is removed by a destructor.
fn erase_notes(
    folder: &Path,
    expected: &BTreeMap<String, String>,
    trash: impl FnOnce(&Path) -> Result<(), String>,
) -> Result<(), String> {
    let current = read_note_files(folder)?;
    if current.is_empty() || current != *expected {
        return Err("Notes changed on disk. Reopen this Space and try again.".into());
    }
    let mut names: Vec<_> = current.keys().map(|id| format!("{id}.md")).collect();
    let layout = "lattice-layout.json";
    if folder.join(layout).is_file() && !folder.join(layout).is_symlink() {
        names.push(layout.into());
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
        .and_then(|_| trash(&staged));
    if let Err(err) = result {
        for name in moved {
            let original = folder.join(name);
            if !original.exists() {
                let _ = fs::rename(staged.join(name), original);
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

#[cfg(target_os = "macos")]
fn trash_notes(path: &Path) -> Result<(), String> {
    use objc2_foundation::{NSFileManager, NSURL};
    let url = NSURL::from_file_path(path).ok_or("Invalid notes folder")?;
    NSFileManager::defaultManager()
        .trashItemAtURL_resultingItemURL_error(&url, None)
        .map_err(|e| e.to_string())
}

#[cfg(not(target_os = "macos"))]
fn trash_notes(path: &Path) -> Result<(), String> {
    fs::remove_dir_all(path).map_err(|e| e.to_string())
}

#[tauri::command]
fn erase_space_notes(
    app: tauri::AppHandle,
    dir: String,
    expected: BTreeMap<String, String>,
) -> Result<(), String> {
    erase_notes(&directory(&app, &dir)?, &expected, trash_notes)
}

#[tauri::command]
fn write_day(app: tauri::AppHandle, dir: String, date: String, body: String) -> Result<(), String> {
    if !valid_file_stem(&date) {
        return Err("Invalid daily filename".into());
    }
    let folder = directory(&app, &dir)?;
    let mut tmp = tempfile::NamedTempFile::new_in(&folder).map_err(|e| e.to_string())?;
    tmp.write_all(body.as_bytes()).map_err(|e| e.to_string())?;
    tmp.persist(folder.join(format!("{date}.md")))
        .map_err(|e| e.to_string())?;
    Ok(())
}
#[tauri::command]
fn read_layout(app: tauri::AppHandle, dir: String) -> Result<Option<String>, String> {
    let path = directory(&app, &dir)?.join("lattice-layout.json");
    match fs::read_to_string(path) {
        Ok(body) => Ok(Some(body)),
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err.to_string()),
    }
}

#[tauri::command]
fn write_layout(app: tauri::AppHandle, dir: String, body: String) -> Result<(), String> {
    let folder = directory(&app, &dir)?;
    let mut tmp = tempfile::NamedTempFile::new_in(&folder).map_err(|e| e.to_string())?;
    tmp.write_all(body.as_bytes()).map_err(|e| e.to_string())?;
    tmp.persist(folder.join("lattice-layout.json"))
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn read_semantic_cache(app: tauri::AppHandle, dir: String) -> Result<Option<String>, String> {
    let (_, cache_path) = semantic_cache_path(&app, &dir)?;
    match fs::read_to_string(cache_path) {
        Ok(body) => Ok(Some(body)),
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err.to_string()),
    }
}

#[tauri::command]
fn write_semantic_cache(app: tauri::AppHandle, dir: String, body: String) -> Result<(), String> {
    let (cache_dir, cache_path) = semantic_cache_path(&app, &dir)?;
    let mut tmp = tempfile::NamedTempFile::new_in(&cache_dir).map_err(|e| e.to_string())?;
    tmp.write_all(body.as_bytes()).map_err(|e| e.to_string())?;
    tmp.persist(&cache_path).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn clear_semantic_cache(app: tauri::AppHandle, dir: String) -> Result<(), String> {
    let (_, cache_path) = semantic_cache_path(&app, &dir)?;
    match fs::remove_file(cache_path) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err.to_string()),
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            list_spaces,
            create_space,
            read_days,
            erase_space_notes,
            write_day,
            read_layout,
            write_layout,
            read_semantic_cache,
            write_semantic_cache,
            clear_semantic_cache
        ])
        .run(tauri::generate_context!())
        .expect("Unable to start Lattice")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn space_names_are_single_folder_names() {
        for name in ["", ".", "..", ".hidden", "../test", "/test", "a:b", "a\\b"] {
            assert!(!valid_space_name(name));
        }
        assert!(valid_space_name("Research notes"));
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
        let snapshot = read_note_files(dir).unwrap();
        assert_eq!(snapshot.len(), 2);
        assert!(erase_notes(dir, &BTreeMap::new(), |_| panic!()).is_err());
        assert!(erase_notes(dir, &snapshot, |_| Err("No Trash".into())).is_err());
        assert_eq!(read_note_files(dir).unwrap(), snapshot);
        assert!(dir.join(layout).exists());
        let trash = dir.join("mock-trash");
        erase_notes(dir, &snapshot, |path| {
            fs::rename(path, &trash).map_err(|e| e.to_string())
        })
        .unwrap();
        assert!(read_note_files(dir).unwrap().is_empty());
        for file in [note, legacy, layout] {
            assert_eq!(fs::read_to_string(trash.join(file)).unwrap(), file);
        }
        assert!(!dir.join(layout).exists());
        assert!(dir.join("README.md").exists());
        assert_eq!(fs::read_to_string(nested.join(note)).unwrap(), "other");
    }
}
