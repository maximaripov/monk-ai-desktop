// What the redesigned pages need beyond the chat (ported from the phone, 2026-12-22): edits to synced memories, notes
// and reminders, the usage count, news for the Daily Memo, and deleting the voice files.
use std::{io::Write, path::Path, sync::Arc};

use serde_json::{json, Map, Value};

use crate::{chat, keys, now_ms, put, store, voice, web, web_conf, Shared};

const GONE: &str = "That is gone.";
const BUSY: &str = "The synced data is not available.";

// The columns the window may write, per table. Anything else in `data` is dropped, so a record stays one the phone
// can store.
fn allowed(table: &str) -> &'static [&'static str] {
    match table {
        "notes" => &["title", "body", "pinned", "checklist"],
        "memories" => &["fact", "category"],
        "reminders" => &["done"],
        "events" => &[],
        _ => &[],
    }
}

fn known(table: &str) -> Result<(), String> {
    if ["notes", "memories", "reminders", "events"].contains(&table) { Ok(()) } else { Err("Unknown list.".into()) }
}

// The fields of a new or changed record: what was there, with the allowed changes over it.
fn merged(table: &str, old: Option<&Value>, change: &Value, now: i64) -> Value {
    let mut data: Map<String, Value> = match old.and_then(Value::as_object) {
        Some(o) => o.clone(),
        None => match table {
            "notes" => json!({ "title": "", "body": "", "pinned": 0, "checklist": 0, "created_at": now }),
            "memories" => json!({ "fact": "", "category": "other", "created_at": now, "assistant_id": null, "source_conversation_id": null }),
            _ => json!({}),
        }
        .as_object()
        .cloned()
        .unwrap_or_default(),
    };
    for k in allowed(table) {
        if let Some(v) = change.get(k) {
            data.insert((*k).into(), v.clone());
        }
    }
    Value::Object(data)
}

#[tauri::command]
pub fn synced_list(shared: tauri::State<'_, Arc<Shared>>, table: String) -> Result<Vec<Value>, String> {
    // Messages are only read, for the Daily Memo's unfinished chat; save and delete stay closed to them.
    if table != "messages" {
        known(&table)?;
    }
    let st = shared.store.lock().map_err(|_| BUSY)?;
    Ok(st
        .list(&table)
        .into_iter()
        .map(|r| {
            let mut d = r.data;
            if let Some(o) = d.as_object_mut() {
                o.insert("id".into(), json!(r.id));
                o.insert("updated_at".into(), json!(r.updated_at));
            }
            d
        })
        .collect())
}

// A new memory or note (no id), or a change to one that exists. Reminders can only be ticked off.
#[tauri::command]
pub fn synced_save(shared: tauri::State<'_, Arc<Shared>>, table: String, id: Option<String>, data: Value) -> Result<(), String> {
    known(&table)?;
    let now = now_ms();
    let old = match &id {
        Some(id) => Some(shared.store.lock().map_err(|_| BUSY)?.get(&table, id).filter(|r| r.deleted == 0).ok_or(GONE)?),
        None if table == "notes" || table == "memories" => None,
        None => return Err(GONE.into()),
    };
    let fields = merged(&table, old.as_ref().map(|r| &r.data), &data, now);
    let updated_at = old.as_ref().map_or(now, |r| now.max(r.updated_at + 1));
    put(&shared, store::Record { table, id: id.unwrap_or_else(|| chat::new_id(now)), updated_at, deleted: 0, data: fields })
}

// Same as the phone's delete: marked deleted with its words wiped, and the change syncs back.
#[tauri::command]
pub fn synced_delete(shared: tauri::State<'_, Arc<Shared>>, table: String, id: String) -> Result<(), String> {
    known(&table)?;
    let mut r = shared.store.lock().map_err(|_| BUSY)?.get(&table, &id).ok_or(GONE)?;
    for k in ["title", "body", "fact", "text"] {
        if r.data.get(k).is_some() {
            r.data[k] = json!("");
        }
    }
    r.deleted = 1;
    r.updated_at = now_ms().max(r.updated_at + 1);
    put(&shared, r)
}

// Tokens of every reply made here, one line each. It stays on this computer and is not synced, like the phone's own.
pub fn count_usage(data_dir: &Path, at: i64, model: &str, tokens: usize) {
    if tokens == 0 {
        return;
    }
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(data_dir.join("usage.jsonl")) {
        let _ = writeln!(f, "{}", json!({ "at": at, "model": model, "tokens": tokens }));
    }
}

fn read_usage(data_dir: &Path) -> Vec<Value> {
    std::fs::read_to_string(data_dir.join("usage.jsonl")).unwrap_or_default().lines().filter_map(|l| serde_json::from_str(l).ok()).collect()
}

#[tauri::command]
pub fn usage_list(shared: tauri::State<'_, Arc<Shared>>) -> Vec<Value> {
    read_usage(&shared.data_dir)
}

// News for the Daily Memo, with the user's own search service and key. Only the topic words and the date go out.
#[tauri::command]
pub async fn news_search(shared: tauri::State<'_, Arc<Shared>>, topic: String, date: String) -> Result<Vec<Value>, String> {
    let (id, key) = web_conf(&shared).ok_or("News needs a web search key. Add one in Settings > Web search.")?;
    let words = |s: &str, max: usize| s.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(max).collect::<String>();
    let found = web::search(&id, &key, &format!("{} news {}", words(&topic, 60), words(&date, 30))).await?;
    Ok(found.into_iter().map(|r| json!({ "title": r.title, "url": r.url })).collect())
}

// The end of the saved search key, so its card can say which one it is. The key itself never reaches the window.
#[tauri::command]
pub fn web_key_tail(shared: tauri::State<'_, Arc<Shared>>) -> String {
    let Some(key) = keys::Vault::get(&shared.vault, "web-search").ok().flatten().and_then(|k| String::from_utf8(k).ok()) else { return String::new() };
    tail(&key)
}

// A short key shows nothing: its last four letters would be most of it.
fn tail(key: &str) -> String {
    let n = key.chars().count();
    if n < 12 { String::new() } else { key.chars().skip(n - 4).collect() }
}

#[tauri::command]
pub fn voice_delete(shared: tauri::State<'_, Arc<Shared>>, kind: String) -> Result<(), String> {
    if voice::files(&kind).is_empty() {
        return Err("Unknown voice file.".into());
    }
    match std::fs::remove_dir_all(voice::dir(&shared.data_dir, &kind)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err("It could not be deleted.".into()),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_allowed_fields_change() {
        let note = merged("notes", None, &json!({ "title": "t", "created_at": 1, "junk": true }), 7);
        assert_eq!(note, json!({ "title": "t", "body": "", "pinned": 0, "checklist": 0, "created_at": 7 }));
        let done = merged("reminders", Some(&json!({ "text": "call", "done": 0 })), &json!({ "text": "x", "done": 1 }), 7);
        assert_eq!(done, json!({ "text": "call", "done": 1 }));
        assert!(known("messages").is_err());
    }

    #[test]
    fn usage_lines_and_key_tail() {
        let d = std::env::temp_dir().join(format!("monk-usage-{}", chat::new_id(1)));
        std::fs::create_dir_all(&d).unwrap();
        count_usage(&d, 5, "m", 0);
        count_usage(&d, 5, "m", 12);
        assert_eq!(read_usage(&d), vec![json!({ "at": 5, "model": "m", "tokens": 12 })]);
        assert_eq!(tail("abcdefgh1234"), "1234");
        assert_eq!(tail("short"), "");
        let _ = std::fs::remove_dir_all(d);
    }
}
