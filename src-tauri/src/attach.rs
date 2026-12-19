// Files and photos sent with a message, as on the phone (src/files/readFile.ts, limits.ts, llm/prompt.ts withAttachments).
// They stay on this computer, in attachments/<message id>.json next to the data; like the phone's, they never sync.
use std::path::{Path, PathBuf};

use regex::Regex;
use serde_json::{json, Value};

use crate::store::Record;

pub const MAX_ATTACHMENTS: usize = 3;
// One cap a message for all its files, shared out (phone: 1600 since the audit of 2026-12-17).
const DOC_CHARS_MAX: usize = 1600;
// shortcut: stored text is cut at 100,000 characters, as on the phone; the prompt reads far less. Raise it with search.
pub const STORE_CHARS_MAX: usize = 100_000;
const FILE_NOTE: &str = "(A file the user shared. People named in it are not the user unless the user says so.)";

pub const NO_TEXT: &str = "This PDF has no text Monk AI can read. It may be a scan.";
pub const LOCKED: &str = "This PDF is locked with a password.";
pub const NO_SIGHT: &str = "This model can't see photos. Pick one marked Reads images in Settings.";

pub fn tidy(s: &str) -> String {
    let s = Regex::new(r"[ \t\u{a0}]+").unwrap().replace_all(s, " ");
    let s = Regex::new(r" *\n *").unwrap().replace_all(&s, "\n");
    Regex::new(r"\n{3,}").unwrap().replace_all(&s, "\n\n").trim().to_string()
}

pub fn pdf_text(bytes: &[u8]) -> Result<String, &'static str> {
    if matches!(lopdf::Document::load_mem(bytes), Err(lopdf::Error::Decryption(_)) | Err(lopdf::Error::InvalidPassword)) {
        return Err(LOCKED);
    }
    // pdf-extract can panic on odd files; a bad PDF is an error message, not a crash.
    let text = std::panic::catch_unwind(|| pdf_extract::extract_text_from_mem(bytes)).map_err(|_| NO_TEXT)?.map_err(|_| NO_TEXT)?;
    let t = tidy(&text);
    if t.is_empty() {
        Err(NO_TEXT)
    } else {
        Ok(t)
    }
}

pub fn cap_text(text: &str, max: usize) -> String {
    let n = text.chars().count();
    if n <= max {
        return text.to_string();
    }
    format!("{}\n(Monk AI read the first part only: {max} of {n} characters.)", text.chars().take(max).collect::<String>())
}

fn path_of(dir: &Path, message_id: &str) -> PathBuf {
    // Ids are the app's own (base-36 and a dash); anything else never becomes a path.
    let safe: String = message_id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
    dir.join("attachments").join(format!("{safe}.json"))
}

pub fn save(dir: &Path, message_id: &str, items: &[Value]) -> std::io::Result<()> {
    let p = path_of(dir, message_id);
    std::fs::create_dir_all(p.parent().unwrap())?;
    std::fs::write(p, Value::Array(items.to_vec()).to_string())
}

pub fn load(dir: &Path, message_id: &str) -> Vec<Value> {
    std::fs::read_to_string(path_of(dir, message_id)).ok().and_then(|t| serde_json::from_str::<Vec<Value>>(&t).ok()).unwrap_or_default()
}

// The phone's withAttachments: files go into the message text, sharing one cap; photos go as images only on the newest
// user message and only to a model that can see; any other photo becomes a line of text.
pub fn with_files(prompt: &mut [Value], history: &[Record], files: &dyn Fn(&str) -> Vec<Value>, can_see: bool) {
    let shown: Vec<&Record> = history.iter().filter(|m| m.deleted == 0 && matches!(m.data["role"].as_str(), Some("user") | Some("assistant"))).collect();
    let last_user = shown.iter().rposition(|m| m.data["role"] == "user");
    for (i, m) in shown.iter().enumerate() {
        let items = files(&m.id);
        if items.is_empty() {
            continue;
        }
        let Some(p) = prompt.get_mut(i + 1) else { continue };
        let newest = can_see && Some(i) == last_user;
        let docs = items.iter().filter(|a| a["kind"] == "document").count().max(1);
        let mut content = p["content"].as_str().unwrap_or("").to_string();
        let mut images = vec![];
        for a in &items {
            let name = a["name"].as_str().unwrap_or("file");
            let data = a["data"].as_str().unwrap_or("");
            if a["kind"] == "document" {
                content.push_str(&format!("\n\n[File: {name}]\n{FILE_NOTE}\n{}", cap_text(data, DOC_CHARS_MAX / docs)));
            } else if newest {
                images.push(json!({ "type": "image_url", "image_url": { "url": data } }));
            } else {
                content.push_str(&format!("\n\n[Photo: {name}]"));
            }
        }
        p["content"] = if images.is_empty() {
            json!(content)
        } else {
            let mut parts = vec![json!({ "type": "text", "text": content })];
            parts.extend(images);
            Value::Array(parts)
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rec(id: &str, role: &str, content: &str) -> Record {
        Record { table: "messages".into(), id: id.into(), updated_at: 0, deleted: 0, data: json!({ "role": role, "content": content }) }
    }

    #[test]
    fn files_share_one_cap_and_only_the_newest_photo_is_seen() {
        let h = vec![rec("m1", "user", "old"), rec("m2", "assistant", "ok"), rec("m3", "user", "new")];
        let files = |id: &str| match id {
            "m1" => vec![json!({ "kind": "image", "name": "cat.jpg", "data": "data:image/jpeg;base64,AA" })],
            "m3" => vec![
                json!({ "kind": "document", "name": "a.txt", "data": "x".repeat(2000) }),
                json!({ "kind": "document", "name": "b.md", "data": "short" }),
                json!({ "kind": "image", "name": "dog.jpg", "data": "data:image/jpeg;base64,BB" }),
            ],
            _ => vec![],
        };
        let mut p = vec![json!({ "role": "system", "content": "s" }), json!({ "role": "user", "content": "old" }), json!({ "role": "assistant", "content": "ok" }), json!({ "role": "user", "content": "new" })];
        with_files(&mut p, &h, &files, true);
        assert_eq!(p[1]["content"], "old\n\n[Photo: cat.jpg]");
        let parts = p[3]["content"].as_array().unwrap();
        let text = parts[0]["text"].as_str().unwrap();
        assert!(text.contains("[File: a.txt]") && text.contains("read the first part only: 800 of 2000") && text.contains("[File: b.md]"));
        assert_eq!(parts[1]["image_url"]["url"], "data:image/jpeg;base64,BB");
        let mut blind = vec![json!({ "role": "system", "content": "s" }), json!({ "role": "user", "content": "old" }), json!({ "role": "assistant", "content": "ok" }), json!({ "role": "user", "content": "new" })];
        with_files(&mut blind, &h, &files, false);
        assert!(blind[3]["content"].as_str().unwrap().ends_with("[Photo: dog.jpg]"));
    }

    #[test]
    fn text_is_tidied_and_bad_pdfs_are_messages() {
        assert_eq!(tidy("a  \t b \n\n\n\n c "), "a b\n\nc");
        assert_eq!(pdf_text(b"not a pdf"), Err(NO_TEXT));
        assert_eq!(cap_text("abc", 5), "abc");
    }

    #[test]
    fn attachments_are_kept_per_message_and_ids_cannot_escape() {
        let dir = std::env::temp_dir().join(format!("monk-attach-{}", std::process::id()));
        save(&dir, "m1", &[json!({ "kind": "document", "name": "a", "data": "t" })]).unwrap();
        assert_eq!(load(&dir, "m1")[0]["data"], "t");
        assert!(load(&dir, "../m1").len() == 0 || path_of(&dir, "../m1").starts_with(dir.join("attachments")));
        assert!(load(&dir, "none").is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }
}

