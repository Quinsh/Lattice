mod external;
mod persistence;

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
fn list_spaces(app: tauri::AppHandle, dir: String) -> Result<Vec<(String, String)>, String> {
    let root = notes_path(&app, &dir)?;
    // Bootstrap the default notebook only at discovery. Saving or loading a
    // missing Space or a disconnected custom root must never recreate it.
    if dir.is_empty() {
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
    if spaces.is_symlink() {
        return Err("The Spaces folder cannot be a symbolic link.".into());
    }
    if !spaces.is_dir() {
        fs::create_dir(&spaces).map_err(|e| e.to_string())?;
    }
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

#[tauri::command]
async fn read_space(app: tauri::AppHandle, dir: String) -> Result<(Files, Vec<String>), String> {
    on_disk(move || persistence::read_space(&directory(&app, &dir)?)).await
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
    expected: Files,
    expected_raw: Option<String>,
) -> Result<(), String> {
    on_disk(move || {
        persistence::erase_notes(
            &directory(&app, &dir)?,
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
    date: String,
    body: String,
    expected: Option<String>,
    expected_legacy: Option<String>,
) -> Result<(), String> {
    on_disk(move || {
        persistence::write_note(
            &directory(&app, &dir)?,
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
    body: String,
    expected_raw: Option<String>,
) -> Result<(), String> {
    on_disk(move || {
        persistence::write_layout(&directory(&app, &dir)?, &body, expected_raw.as_deref())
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
        let mut tmp = tempfile::NamedTempFile::new_in(&cache_dir).map_err(|e| e.to_string())?;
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
        .build(tauri::generate_context!())
        .expect("Unable to start Lattice")
        .run(|app, event| {
            // Run Quit through the same close request as the title-bar button.
            // Once the window is gone there is no work left to flush.
            if let tauri::RunEvent::ExitRequested {
                code: None, api, ..
            } = event
            {
                if let Some(window) = app.get_webview_window("main") {
                    if window.close().is_ok() {
                        api.prevent_exit();
                    }
                }
            }
        });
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
