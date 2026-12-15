// Phone-asked computer tasks (op "task"): find a file, open it, or send it to the phone. Only files under the user's
// Documents, Desktop, Downloads and Pictures; hidden folders are skipped. The text is only ever a search, never run.
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use base64::Engine;
use serde_json::{Value, json};

const MAX_HITS: usize = 20;
const MAX_DEPTH: usize = 6;
const MAX_SEEN: usize = 50_000;
pub const MAX_SEND: u64 = 25 * 1024 * 1024;
const SKIP: [&str; 4] = ["node_modules", "AppData", "Library", "$RECYCLE.BIN"];

pub fn roots() -> Vec<PathBuf> {
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from);
    let Some(home) = home else { return vec![] };
    let mut out: Vec<PathBuf> = ["Documents", "Desktop", "Downloads", "Pictures"].iter().map(|d| home.join(d)).collect();
    // OneDrive moves Documents and Desktop on many Windows PCs.
    for d in ["Documents", "Desktop", "Pictures"] {
        out.push(home.join("OneDrive").join(d));
    }
    out.into_iter().filter(|p| p.is_dir()).collect()
}

fn hidden(name: &str) -> bool {
    name.starts_with('.') || SKIP.contains(&name)
}

// True when `p` is inside one of `roots` with no hidden folder on the way.
pub fn allowed(p: &Path, roots: &[PathBuf]) -> bool {
    let Ok(real) = p.canonicalize() else { return false };
    roots.iter().filter_map(|r| r.canonicalize().ok()).any(|r| {
        real.strip_prefix(&r).is_ok_and(|rest| rest.components().all(|c| !hidden(&c.as_os_str().to_string_lossy())))
    })
}

// Files whose name holds every word of `query`, newest first.
pub fn find(query: &str, roots: &[PathBuf]) -> Vec<PathBuf> {
    let words: Vec<String> = query.to_lowercase().split_whitespace().map(String::from).collect();
    if words.is_empty() {
        return vec![];
    }
    let mut hits: Vec<(SystemTime, PathBuf)> = vec![];
    let mut seen = 0;
    let mut stack: Vec<(PathBuf, usize)> = roots.iter().map(|r| (r.clone(), 0)).collect();
    while let Some((dir, depth)) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        for e in rd.flatten() {
            seen += 1;
            if seen > MAX_SEEN {
                break;
            }
            let name = e.file_name().to_string_lossy().to_string();
            if hidden(&name) {
                continue;
            }
            let Ok(ft) = e.file_type() else { continue };
            if ft.is_dir() {
                if depth < MAX_DEPTH {
                    stack.push((e.path(), depth + 1));
                }
            } else if ft.is_file() && words.iter().all(|w| name.to_lowercase().contains(w)) {
                let m = e.metadata().and_then(|m| m.modified()).unwrap_or(SystemTime::UNIX_EPOCH);
                hits.push((m, e.path()));
            }
        }
    }
    hits.sort_by(|a, b| b.0.cmp(&a.0));
    hits.into_iter().take(MAX_HITS).map(|(_, p)| p).collect()
}

// One reply line for the phone.
pub fn run(job: &str, text: &str, roots: &[PathBuf]) -> Value {
    let hits = find(text, roots);
    let names = |h: &[PathBuf]| h.iter().map(|p| p.display().to_string()).collect::<Vec<_>>();
    if job == "find" {
        return json!({ "found": names(&hits) });
    }
    let Some(first) = hits.first().filter(|p| allowed(p, roots)) else {
        return json!({ "error": format!("No file named like \"{text}\" in Documents, Desktop, Downloads or Pictures.") });
    };
    match job {
        "open" => match tauri_plugin_opener::open_path(first, None::<&str>) {
            Ok(()) => json!({ "opened": first.display().to_string() }),
            Err(_) => json!({ "error": "The computer could not open that file." }),
        },
        "send" => {
            let size = first.metadata().map(|m| m.len()).unwrap_or(u64::MAX);
            if size > MAX_SEND {
                return json!({ "error": "That file is over 25 MB, too big to send." });
            }
            match std::fs::read(first) {
                Ok(bytes) => json!({
                    "name": first.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
                    "data": base64::engine::general_purpose::STANDARD.encode(bytes),
                }),
                Err(_) => json!({ "error": "The computer could not read that file." }),
            }
        }
        _ => json!({ "error": "Unknown computer task." }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tree(name: &str) -> (PathBuf, Vec<PathBuf>) {
        let base = std::env::temp_dir().join(format!("monk-tasks-{}-{name}", std::process::id()));
        let docs = base.join("Documents");
        std::fs::create_dir_all(docs.join("Taxes")).unwrap();
        std::fs::create_dir_all(docs.join(".secret")).unwrap();
        std::fs::create_dir_all(base.join("Other")).unwrap();
        std::fs::write(docs.join("Taxes").join("Tax return 2025.pdf"), b"pdf").unwrap();
        std::fs::write(docs.join(".secret").join("tax keys.txt"), b"x").unwrap();
        std::fs::write(base.join("Other").join("tax outside.txt"), b"x").unwrap();
        (base, vec![docs])
    }

    #[test]
    fn finds_by_every_word_and_skips_hidden_folders() {
        let (base, roots) = tree(line!().to_string().as_str());
        let hits = find("TAX 2025", &roots);
        assert_eq!(hits.len(), 1);
        assert!(hits[0].ends_with("Tax return 2025.pdf"));
        assert!(find("tax", &roots).iter().all(|p| !p.to_string_lossy().contains(".secret")));
        assert!(find("   ", &roots).is_empty());
        std::fs::remove_dir_all(base).ok();
    }

    #[test]
    fn refuses_paths_outside_the_folders_or_in_hidden_ones() {
        let (base, roots) = tree(line!().to_string().as_str());
        assert!(allowed(&roots[0].join("Taxes").join("Tax return 2025.pdf"), &roots));
        assert!(!allowed(&base.join("Other").join("tax outside.txt"), &roots));
        assert!(!allowed(&roots[0].join(".secret").join("tax keys.txt"), &roots));
        assert!(!allowed(&roots[0].join("Taxes").join("..").join("..").join("Other").join("tax outside.txt"), &roots));
        std::fs::remove_dir_all(base).ok();
    }

    #[test]
    fn send_returns_the_file_and_missing_files_say_so() {
        let (base, roots) = tree(line!().to_string().as_str());
        let v = run("send", "tax return", &roots);
        assert_eq!(v["name"], "Tax return 2025.pdf");
        assert_eq!(v["data"], "cGRm");
        assert!(run("open", "nothing like this", &roots)["error"].is_string());
        std::fs::remove_dir_all(base).ok();
    }
}
