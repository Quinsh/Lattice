//! A numbered document hides one physical line of a daily journal. Its
//! fingerprint must already be durable before installing the first override.
use super::{read_regular, LAYOUT};
use serde_json::Value;
use std::path::Path;

const UNVERIFIED: &str =
    "Couldn’t verify the saved scratchpad line. Reload this Space or use Save as copy.";

// serde_json keeps the last occurrence of a key. In valid JSON, each colon
// outside a string corresponds to one member. A smaller parsed object tree
// means at least one member was lost, including differently escaped keys.
fn unique_keys(raw: &str, layout: &Value) -> bool {
    fn members(value: &Value) -> usize {
        match value {
            Value::Object(map) => map.len() + map.values().map(members).sum::<usize>(),
            Value::Array(array) => array.iter().map(members).sum(),
            _ => 0,
        }
    }
    let mut fields = 0;
    let mut quoted = false;
    let mut bytes = raw.bytes();
    while let Some(byte) = bytes.next() {
        match byte {
            b'"' => quoted = !quoted,
            b'\\' if quoted => {
                bytes.next();
            }
            b':' if !quoted => fields += 1,
            _ => {}
        }
    }
    fields == members(layout)
}

// Match the v1 reader in layoutStore.ts. A layout the reader would reject
// cannot protect a journal line on the next launch.
fn valid_layout(layout: &Value) -> bool {
    let order = |number: &Value, min: f64| {
        number
            .as_f64()
            .is_some_and(|n| n.fract() == 0.0 && n >= min && n < 9_007_199_254_740_991.0)
    };
    let coordinate = |v: &Value| v.as_f64().is_some_and(|n| n.abs() <= 16_777_216.0);
    let Some(notes) = layout["notes"].as_object() else {
        return false;
    };
    layout["version"].as_f64() == Some(1.0)
        && order(&layout["nextCaptureOrder"], 1.0)
        && notes.iter().all(|(id, row)| {
            id != "__proto__"
                && row["id"].as_str() == Some(id.as_str())
                && row["date"].is_string()
                && row["pinned"].is_boolean()
                && order(&row["captureOrder"], 0.0)
                && row.get("archivedAt").is_none_or(|v| {
                    v.as_f64().is_some_and(|n| {
                        n.fract() == 0.0 && n > 0.0 && n <= 9_007_199_254_740_991.0
                    })
                })
                && row.get("legacyLineHash").is_none_or(|v| {
                    v.as_str().is_some_and(|s| {
                        s.len() == 16 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
                    })
                })
                && row
                    .get("legacyOverride")
                    .is_none_or(|v| v == true && row.get("legacyLineHash").is_some())
                && row.get("createdAt").is_none_or(Value::is_number)
                && row.get("updatedAt").is_none_or(Value::is_number)
                && ((row["pinned"] == false && row.get("x").is_none() && row.get("y").is_none())
                    || (coordinate(&row["x"]) && coordinate(&row["y"])))
        })
}

pub(super) fn verify_row(folder: &Path, stem: &str, journal: Option<&str>) -> Result<(), String> {
    let (day, ordinal) = stem.split_once('@').ok_or(UNVERIFIED)?;
    let index = ordinal.parse::<usize>().map_err(|_| UNVERIFIED)?;
    if index.to_string() != ordinal || index as u64 > 9_007_199_254_740_991 {
        return Err(UNVERIFIED.into());
    }
    // Match JS trim() when deciding whether this is a blank row. Otherwise
    // hash the full UTF-8 source, dropping only a CR from a CRLF terminator.
    let line = journal
        .and_then(|day| day.split('\n').nth(index))
        .unwrap_or("");
    let line = if line
        .chars()
        .all(|c| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}')
    {
        ""
    } else {
        line.strip_suffix('\r').unwrap_or(line)
    };
    let hash = format!("{:016x}", crate::fnv1a_64(line.as_bytes()));
    let raw = read_regular(&folder.join(LAYOUT))
        .map_err(|_| UNVERIFIED)?
        .ok_or(UNVERIFIED)?;
    let layout: Value = serde_json::from_str(&raw).map_err(|_| UNVERIFIED)?;
    let row = &layout["notes"][stem];
    if !valid_layout(&layout)
        || !unique_keys(&raw, &layout)
        || row["date"].as_str() != Some(day)
        || row["legacyLineHash"].as_str() != Some(hash.as_str())
        || row["legacyOverride"] != true
        || row.get("archivedAt").is_some()
    {
        return Err(UNVERIFIED.into());
    }
    Ok(())
}
