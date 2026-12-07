use std::{collections::BTreeMap, fs, io::Write, path::PathBuf};
use tauri::Manager;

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
fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![read_days, write_day])
        .run(tauri::generate_context!())
        .expect("Unable to start Lattice")
}
