// The models on the Model page. The list ships with the app (catalog/models.json) and is refreshed from the app's own
// GitHub repo when the page is opened, at most twice a day, so new models show up without an app update.
// The refreshed copy lives in models-list.json in the data folder. A list that breaks a rule is not used.
use std::path::Path;
use std::time::Duration;

use serde::{Deserialize, Serialize};

const BUNDLED: &str = include_str!("../../catalog/models.json");
const URL: &str = "https://raw.githubusercontent.com/maximaripov/monk-ai-desktop/main/catalog/models.json";
const FILE: &str = "models-list.json";
const FOUND: &str = "found-models.json";
const FRESH: Duration = Duration::from_secs(12 * 3600);
const MAX_LIST_BYTES: usize = 2_000_000;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Projector {
    pub url: String,
    pub file_bytes: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Model {
    pub id: String,
    pub name: String,
    pub tier: String,
    pub file_bytes: u64,
    pub required_memory_bytes: u64,
    pub url: String,
    pub license: String,
    #[serde(default)]
    pub tags: Vec<String>,
    pub not_recommended: Option<String>,
    pub mmproj: Option<Projector>,
    #[serde(default)]
    pub auto: bool,
    pub added: Option<String>,
    // A newer model took its place: only shown when it is already on this computer.
    #[serde(default)]
    pub retired: bool,
    #[serde(default)]
    pub apps: std::collections::HashMap<String, String>,
    // The maker, for a model found by searching Hugging Face.
    pub by: Option<String>,
}

#[derive(Deserialize)]
struct List {
    models: Vec<Model>,
}

fn version(v: &str) -> Vec<u32> {
    v.split('.').map(|x| x.parse().unwrap_or(u32::MAX)).collect()
}

// Only a pinned file on Hugging Face, so a bad list cannot send a download elsewhere.
fn good_url(u: &str) -> bool {
    let Some(rest) = u.strip_prefix("https://huggingface.co/") else { return false };
    let p: Vec<&str> = rest.split('/').collect();
    let word = |s: &str| !s.is_empty() && s != ".." && s.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c));
    p.len() == 5 && p.iter().all(|s| word(s)) && p[2] == "resolve" && p[3].len() == 40 && p[3].chars().all(|c| c.is_ascii_hexdigit()) && p[4].ends_with(".gguf")
}

// The id becomes a file name.
pub fn good(m: &Model) -> bool {
    let id_ok = m.id.len() <= 62 && m.id.starts_with(|c: char| c.is_ascii_alphanumeric()) && m.id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '.' || c == '-');
    id_ok && !m.name.is_empty() && m.file_bytes > 0 && good_url(&m.url) && m.mmproj.as_ref().is_none_or(|p| p.file_bytes > 0 && good_url(&p.url))
}

fn parse(text: &str) -> Option<Vec<Model>> {
    let list: List = serde_json::from_str(text).ok()?;
    let mine = version(env!("CARGO_PKG_VERSION"));
    let ok = !list.models.is_empty() && list.models.iter().all(good);
    ok.then(|| list.models.into_iter().filter(|m| m.apps.get("desktop").is_some_and(|v| version(v) <= mine)).collect())
}

// The refreshed list plus anything only the shipped one knows, so a downloaded model never loses its name.
pub fn load(data_dir: &Path) -> Vec<Model> {
    let shipped = parse(BUNDLED).unwrap_or_default();
    let mut out = std::fs::read_to_string(data_dir.join(FILE)).ok().and_then(|t| parse(&t)).unwrap_or_default();
    let fresh = !out.is_empty();
    for m in shipped {
        if !out.iter().any(|x| x.id == m.id) {
            out.push(Model { retired: fresh || m.retired, ..m });
        }
    }
    // Found by searching: only listed once it is on this computer.
    for m in found(data_dir) {
        if !out.iter().any(|x| x.id == m.id) {
            out.push(Model { retired: true, ..m });
        }
    }
    out
}

fn found(data_dir: &Path) -> Vec<Model> {
    let all: Vec<Model> = std::fs::read_to_string(data_dir.join(FOUND)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    all.into_iter().filter(good).collect()
}

// Before a found model's download starts. It comes back from the window, so it is checked again.
pub fn remember(data_dir: &Path, m: Model) -> Result<(), String> {
    if !good(&m) {
        return Err("That model cannot be used here.".into());
    }
    let mut all = found(data_dir);
    all.retain(|x| x.id != m.id);
    all.push(m);
    std::fs::create_dir_all(data_dir).map_err(|e| e.to_string())?;
    std::fs::write(data_dir.join(FOUND), serde_json::to_string(&all).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

pub fn find(data_dir: &Path, id: &str) -> Option<Model> {
    load(data_dir).into_iter().find(|m| m.id == id)
}

// True when a newer list was saved. Offline or a bad answer changes nothing.
pub async fn refresh(data_dir: &Path) -> bool {
    let file = data_dir.join(FILE);
    let age = std::fs::metadata(&file).and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok());
    if age.is_some_and(|a| a < FRESH) {
        return false;
    }
    let get = async {
        let r = reqwest::Client::new().get(URL).timeout(Duration::from_secs(15)).send().await.ok()?.error_for_status().ok()?;
        if r.content_length().is_some_and(|n| n as usize > MAX_LIST_BYTES) {
            return None;
        }
        r.text().await.ok()
    };
    let Some(text) = get.await else { return false };
    if parse(&text).is_none_or(|m| m.is_empty()) {
        return false;
    }
    std::fs::create_dir_all(data_dir).is_ok() && std::fs::write(&file, text).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_shipped_list_is_good_and_holds_at_least_the_phones_models() {
        let list: List = serde_json::from_str(BUNDLED).unwrap();
        assert!(list.models.iter().all(good));
        assert!(list.models.iter().filter(|m| m.apps.contains_key("desktop")).count() >= list.models.iter().filter(|m| m.apps.contains_key("phone")).count());
    }

    #[test]
    fn a_list_with_a_strange_address_or_id_is_refused() {
        let one = |id: &str, url: &str| {
            format!(r#"{{"models":[{{"id":"{id}","name":"X","tier":"fast","fileBytes":5,"requiredMemoryBytes":9,"license":"MIT","url":"{url}","apps":{{"desktop":"0.1.0"}}}}]}}"#)
        };
        let fine = format!("https://huggingface.co/a/b/resolve/{}/x.gguf", "a".repeat(40));
        assert_eq!(parse(&one("x-1b", &fine)).unwrap().len(), 1);
        assert!(parse(&one("../x", &fine)).is_none());
        assert!(parse(&one("x", &fine.replace("huggingface.co", "huggingface.co.evil.com"))).is_none());
        assert!(parse(&one("x", &fine.replace("/x.gguf", "/../x.gguf"))).is_none());
        assert!(parse(&one("x", "https://huggingface.co/a/b/resolve/main/x.gguf")).is_none());
        // A model that needs a newer app is left out.
        assert!(parse(&one("x", &fine).replace("0.1.0", "99.0.0")).unwrap().is_empty());
    }

    #[test]
    fn a_downloaded_model_keeps_its_name_after_the_list_moves_on() {
        let d = std::env::temp_dir().join(format!("monk-catalog-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(d.join(FILE), format!(r#"{{"models":[{{"id":"new","name":"New","tier":"fast","fileBytes":5,"requiredMemoryBytes":9,"license":"MIT","url":"https://huggingface.co/a/b/resolve/{}/x.gguf","apps":{{"desktop":"0.1.0"}}}}]}}"#, "a".repeat(40))).unwrap();
        let all = load(&d);
        assert_eq!(all[0].id, "new");
        assert!(all.iter().any(|m| m.id == "qwen3-8b-q4" && m.retired));
        std::fs::write(d.join(FILE), "not a list").unwrap();
        assert!(load(&d).iter().any(|m| m.id == "qwen3-8b-q4" && !m.retired));
        std::fs::remove_dir_all(&d).unwrap();
    }
}
