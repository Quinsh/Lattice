use std::{
    collections::BTreeMap,
    fs,
    io::{ErrorKind, Write},
    path::PathBuf,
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
    let mut days = BTreeMap::new();
    for entry in fs::read_dir(directory(&app, &dir)?).map_err(|e| e.to_string())? {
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
            read_days,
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
