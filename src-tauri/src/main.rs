mod external;
mod persistence;
#[cfg(target_os = "macos")]
mod quit;

use persistence::Files;
use std::{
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

fn notes_path(app: &tauri::AppHandle, dir: &str) -> Result<PathBuf, String> {
    let path = if dir.is_empty() {
        app.path()
            .document_dir()
            .map_err(|e| e.to_string())?
            .join("SpatialNotes")
    } else {
        PathBuf::from(dir)
    };
    if !path.is_absolute() {
        return Err("Choose an absolute path for the notes folder.".into());
    }
    Ok(path)
}

fn existing_folder(path: PathBuf) -> Result<PathBuf, String> {
    if !path.is_dir() {
        return Err(format!(
            "The notes folder is unavailable: {}. Reconnect it or choose another folder.",
            path.display()
        ));
    }
    Ok(path)
}

fn directory(app: &tauri::AppHandle, dir: &str) -> Result<PathBuf, String> {
    existing_folder(notes_path(app, dir)?)
}

async fn on_disk<T: Send + 'static>(
    operation: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(operation)
        .await
        .map_err(|e| e.to_string())?
}

fn valid_space_name(name: &str) -> bool {
    !name.trim().is_empty()
        && !name.starts_with('.')
        && !name.contains(['/', '\\', ':'])
        && !name.chars().any(char::is_control)
        && name.len() <= 255
}

#[tauri::command]
async fn list_spaces(
    app: tauri::AppHandle,
    dir: String,
    bootstrap: bool,
) -> Result<Vec<(String, String)>, String> {
    on_disk(move || discover_spaces(notes_path(&app, &dir)?, bootstrap && dir.is_empty())).await
}

fn discover_spaces(root: PathBuf, bootstrap: bool) -> Result<Vec<(String, String)>, String> {
    // Bootstrap the default notebook only at discovery. Saving or loading a
    // missing Space or a disconnected custom root must never recreate it.
    if bootstrap {
        fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    }
    let spaces = existing_folder(root)?.join("Spaces");
    if spaces.is_symlink() {
        return Ok(vec![]);
    }
    let entries = match fs::read_dir(spaces) {
        Ok(entries) => entries,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(vec![]),
        Err(err) => return Err(err.to_string()),
    };
    let mut result = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        // A lossy replacement could silently point to a different folder.
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if valid_space_name(&name) && entry.file_type().map_err(|e| e.to_string())?.is_dir() {
            if let Some(path) = entry.path().to_str() {
                result.push((name, path.to_owned()));
            }
        }
    }
    Ok(result)
}

#[tauri::command]
async fn create_space(
    app: tauri::AppHandle,
    dir: String,
    active_dir: String,
    opened: String,
    name: String,
) -> Result<String, String> {
    on_disk(move || {
        let root = directory(&app, &dir)?;
        let active = directory(&app, &active_dir)?;
        create_in(&root, &active, &opened, &name)
    })
    .await
}

fn create_in(root: &Path, active: &Path, opened: &str, name: &str) -> Result<String, String> {
    if !valid_space_name(name) {
        return Err("Invalid Space name".into());
    }
    // The current Space can be the notes root itself or a direct child
    // of Spaces. Its path may now point to an unrelated notebook.
    let spaces = root.join("Spaces");
    if active != root && active.parent() != Some(spaces.as_path()) {
        return Err("Reopen the notes folder before creating another Space.".into());
    }
    persistence::check_folder(active, opened)?;
    if spaces.is_symlink() {
        return Err("The Spaces folder cannot be a symbolic link.".into());
    }
    if !spaces.is_dir() {
        fs::create_dir(&spaces).map_err(|e| e.to_string())?;
    }
    let path = spaces.join(name);
    let value = path.to_str().ok_or("Unsupported folder name.")?;
    persistence::check_folder(active, opened)?;
    fs::create_dir(&path).map_err(|e| e.to_string())?;
    persistence::check_folder(active, opened)?;
    Ok(value.to_owned())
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

#[tauri::command]
async fn read_space(app: tauri::AppHandle, dir: String) -> Result<persistence::Snapshot, String> {
    on_disk(move || persistence::read_snapshot(&directory(&app, &dir)?)).await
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
async fn erase_space_notes(
    app: tauri::AppHandle,
    dir: String,
    opened: String,
    expected: Files,
    expected_raw: Option<String>,
) -> Result<(), String> {
    on_disk(move || {
        persistence::erase_notes(
            &directory(&app, &dir)?,
            &opened,
            &expected,
            expected_raw.as_deref(),
            trash_notes,
        )
    })
    .await
}

#[tauri::command]
async fn write_day(
    app: tauri::AppHandle,
    dir: String,
    opened: String,
    date: String,
    body: String,
    expected: Option<String>,
    expected_legacy: Option<String>,
) -> Result<(), String> {
    on_disk(move || {
        persistence::write_note(
            &directory(&app, &dir)?,
            &opened,
            &date,
            &body,
            expected.as_deref(),
            expected_legacy.as_deref(),
        )
    })
    .await
}

#[tauri::command]
async fn read_layout(app: tauri::AppHandle, dir: String) -> Result<Option<String>, String> {
    on_disk(move || persistence::read_layout(&directory(&app, &dir)?)).await
}

#[tauri::command]
async fn write_layout(
    app: tauri::AppHandle,
    dir: String,
    opened: String,
    body: String,
    expected_raw: Option<String>,
    scratchpads: Files,
    absent_overrides: Vec<String>,
) -> Result<(), String> {
    on_disk(move || {
        persistence::write_layout(
            &directory(&app, &dir)?,
            &opened,
            &body,
            expected_raw.as_deref(),
            &scratchpads,
            &absent_overrides,
        )
    })
    .await
}

#[tauri::command]
async fn read_semantic_cache(app: tauri::AppHandle, dir: String) -> Result<Option<String>, String> {
    on_disk(move || {
        let (_, cache_path) = semantic_cache_path(&app, &dir)?;
        persistence::read_regular(&cache_path)
    })
    .await
}

#[tauri::command]
async fn write_semantic_cache(
    app: tauri::AppHandle,
    dir: String,
    body: String,
) -> Result<(), String> {
    on_disk(move || {
        let (cache_dir, cache_path) = semantic_cache_path(&app, &dir)?;
        let mut tmp = persistence::private_temp(&cache_dir)?;
        tmp.write_all(body.as_bytes()).map_err(|e| e.to_string())?;
        tmp.persist(&cache_path).map_err(|e| e.to_string())?;
        Ok(())
    })
    .await
}

#[tauri::command]
async fn clear_semantic_cache(app: tauri::AppHandle, dir: String) -> Result<(), String> {
    on_disk(move || {
        let (_, cache_path) = semantic_cache_path(&app, &dir)?;
        match fs::remove_file(cache_path) {
            Ok(()) => Ok(()),
            Err(err) if err.kind() == ErrorKind::NotFound => Ok(()),
            Err(err) => Err(err.to_string()),
        }
    })
    .await
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            #[cfg(target_os = "macos")]
            quit::install(app.handle())?;
            Ok(())
        })
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            external::open_confirmed_link,
            list_spaces,
            create_space,
            read_space,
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
    fn discovery_bootstraps_only_the_default_and_lists_real_spaces() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("Root");
        assert!(discover_spaces(root.clone(), false).is_err());
        assert!(!root.exists());
        assert!(discover_spaces(root.clone(), true).unwrap().is_empty());
        let opened = persistence::read_snapshot(&root).unwrap().2;
        let path = create_in(&root, &root, &opened, "Research 研究").unwrap();
        assert!(create_in(&root, &root, &opened, "Research 研究").is_err());
        assert!(create_in(&root, &root, &opened, "../Wrong").is_err());
        fs::create_dir(root.join("Spaces/.hidden")).unwrap();
        fs::write(root.join("Spaces/Regular"), "file").unwrap();
        let entries = discover_spaces(root, false).unwrap();
        assert_eq!(entries.len(), 1);
        // macOS may enumerate the name in decomposed Unicode.
        assert_eq!(
            Path::new(&entries[0].1).canonicalize().unwrap(),
            Path::new(&path).canonicalize().unwrap()
        );
    }

    #[cfg(unix)]
    #[test]
    fn discovery_ignores_folder_aliases_and_never_creates_through_a_spaces_link() {
        use std::os::unix::fs::symlink;
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("Root");
        let spaces = root.join("Spaces");
        let other = tmp.path().join("Other");
        fs::create_dir_all(&spaces).unwrap();
        fs::create_dir(&other).unwrap();
        symlink(&other, spaces.join("Shortcut")).unwrap();
        assert!(discover_spaces(root.clone(), false).unwrap().is_empty());
        fs::rename(&spaces, root.join("Original")).unwrap();
        symlink(&other, &spaces).unwrap();
        assert!(discover_spaces(root.clone(), false).unwrap().is_empty());
        let opened = persistence::read_snapshot(&root).unwrap().2;
        assert!(create_in(&root, &root, &opened, "Wrong").is_err());
        assert!(!other.join("Wrong").exists());
    }

    #[test]
    fn creation_checks_the_opened_root_and_child_before_using_a_replaced_path() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("Root");
        let child = root.join("Spaces/First");
        fs::create_dir_all(&child).unwrap();
        let opened = persistence::read_snapshot(&root).unwrap().2;
        let first = persistence::read_snapshot(&child).unwrap().2;
        create_in(&root, &child, &first, "Sibling").unwrap();
        let old = tmp.path().join("Old");
        fs::rename(&root, &old).unwrap();
        fs::create_dir(&root).unwrap();
        assert!(create_in(&root, &root, &opened, "Wrong").is_err());
        assert!(!root.join("Spaces").exists());
        fs::create_dir_all(&child).unwrap();
        assert!(create_in(&root, &child, &first, "Wrong").is_err());
        assert!(create_in(&root, &old, &opened, "Other").is_err());
        assert_eq!(fs::read_dir(root.join("Spaces")).unwrap().count(), 1);
        let new = persistence::read_snapshot(&child).unwrap().2;
        create_in(&root, &child, &new, "New").unwrap();
        assert!(root.join("Spaces/New").is_dir());
        assert!(old.join("Spaces/Sibling").is_dir());
    }

    #[cfg(unix)]
    #[test]
    fn creation_does_not_follow_a_replacement_root_alias() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("Root");
        let other = tmp.path().join("Other");
        fs::create_dir(&root).unwrap();
        fs::create_dir(&other).unwrap();
        let opened = persistence::read_snapshot(&root).unwrap().2;
        fs::rename(&root, tmp.path().join("Old")).unwrap();
        std::os::unix::fs::symlink(&other, &root).unwrap();
        assert!(create_in(&root, &root, &opened, "Wrong").is_err());
        assert!(!other.join("Spaces").exists());
    }

    #[test]
    fn missing_custom_folder_is_not_recreated() {
        let root = tempfile::tempdir().unwrap();
        let missing = root.path().join("Disconnected");
        assert!(existing_folder(missing.clone()).is_err());
        assert!(!missing.exists());
        assert_eq!(
            existing_folder(root.path().to_owned()).unwrap(),
            root.path()
        );
    }
}
