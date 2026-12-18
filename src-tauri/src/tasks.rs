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

// Every phone task arrives here. Vault and command jobs only ever run after the user approved the card on the phone.
pub fn dispatch(body: &Value, data_dir: &Path) -> Value {
    let job = body["job"].as_str().unwrap_or("");
    let text = body["text"].as_str().unwrap_or("");
    match job {
        j if j.starts_with("vault.") => vault(j, body["note"].as_str().unwrap_or(""), text, vault_path(data_dir).as_deref()),
        "shell" if commands_allowed(data_dir) => shell(text),
        "shell" => json!({ "error": "Commands are off. Turn on \"Allow commands from my phone\" in Monk AI on your computer." }),
        _ => run(job, text, &roots()),
    }
}

// Obsidian vault (owner, 2026-12-17): one folder the user picks in this app. Only .md notes inside it, never in
// hidden folders (.obsidian, .trash). Writes only add to the end of a note or make a new note: nothing is deleted.
pub const VAULT_FILE: &str = "vault.txt";
// Commands stay off until the user ticks the box in this app: a phone with the pairing key alone cannot run them.
pub const COMMANDS_FILE: &str = "commands-on";
pub fn commands_allowed(data_dir: &Path) -> bool {
    data_dir.join(COMMANDS_FILE).exists()
}
const NOTE_MAX: usize = 4000;
const SCAN_MAX: u64 = 200 * 1024;

pub fn vault_path(data_dir: &Path) -> Option<PathBuf> {
    let p = PathBuf::from(std::fs::read_to_string(data_dir.join(VAULT_FILE)).ok()?.trim());
    p.is_dir().then_some(p)
}

fn notes(vault: &Path) -> Vec<PathBuf> {
    let mut out = vec![];
    let mut stack = vec![(vault.to_path_buf(), 0)];
    while let Some((dir, depth)) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            let Ok(ft) = e.file_type() else { continue };
            if hidden(&name) || out.len() >= MAX_SEEN {
                continue;
            }
            if ft.is_dir() && depth < MAX_DEPTH * 2 {
                stack.push((e.path(), depth + 1));
            } else if ft.is_file() && name.to_lowercase().ends_with(".md") {
                out.push(e.path());
            }
        }
    }
    out
}

fn stem(p: &Path) -> String {
    p.file_stem().map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default()
}

fn rel(vault: &Path, p: &Path) -> String {
    p.strip_prefix(vault).unwrap_or(p).with_extension("").to_string_lossy().replace('\\', "/")
}

fn words(q: &str) -> Vec<String> {
    q.to_lowercase().split_whitespace().map(String::from).collect()
}

// The note named `name`: the exact name first, else the shortest name holding every word.
fn best_note(vault: &Path, name: &str) -> Option<PathBuf> {
    let want = name.trim().trim_end_matches(".md").to_lowercase();
    let want = want.rsplit('/').next().unwrap_or(&want).to_string();
    let all = notes(vault);
    if let Some(p) = all.iter().find(|p| stem(p) == want) {
        return Some(p.clone());
    }
    let w = words(&want);
    if w.is_empty() {
        return None;
    }
    all.into_iter().filter(|p| w.iter().all(|x| stem(p).contains(x))).min_by_key(|p| stem(p).len())
}

fn safe_name(name: &str) -> String {
    let n: String = name.trim().trim_end_matches(".md").chars().filter(|c| !"\\/:*?\"<>|".contains(*c) && !c.is_control()).take(80).collect();
    n.trim().trim_start_matches('.').trim().to_string()
}

pub fn vault(job: &str, note: &str, text: &str, vault: Option<&Path>) -> Value {
    let Some(v) = vault else {
        return json!({ "error": "Choose your Obsidian vault folder in Monk AI on your computer first." });
    };
    let inside = |p: &Path| allowed(p, &[v.to_path_buf()]);
    match job {
        "vault.find" => {
            // Ranked: a word in the note's name counts 3, in its text 1; words under 3 letters are skipped.
            let w: Vec<String> = words(&format!("{note} {text}")).into_iter().filter(|x| x.chars().count() >= 3).collect();
            if w.is_empty() {
                return json!({ "found": [] });
            }
            let mut hits: Vec<(usize, SystemTime, PathBuf)> = notes(v)
                .into_iter()
                .filter_map(|p| {
                    let n = stem(&p);
                    let body = if p.metadata().map(|m| m.len() <= SCAN_MAX).unwrap_or(false) { std::fs::read_to_string(&p).unwrap_or_default().to_lowercase() } else { String::new() };
                    let score: usize = w.iter().map(|x| if n.contains(x.as_str()) { 3 } else if body.contains(x.as_str()) { 1 } else { 0 }).sum();
                    (score > 0).then(|| (score, p.metadata().and_then(|m| m.modified()).unwrap_or(SystemTime::UNIX_EPOCH), p))
                })
                .collect();
            hits.sort_by(|a, b| b.0.cmp(&a.0).then(b.1.cmp(&a.1)));
            json!({ "found": hits.iter().take(10).map(|(_, _, p)| rel(v, p)).collect::<Vec<_>>() })
        }
        "vault.read" => match best_note(v, note).filter(|p| inside(p)) {
            Some(p) => match std::fs::read_to_string(&p) {
                Ok(t) => json!({ "note": rel(v, &p), "text": t.chars().take(NOTE_MAX).collect::<String>() }),
                Err(_) => json!({ "error": "The computer could not read that note." }),
            },
            None => json!({ "error": format!("No note named like \"{note}\" in your vault.") }),
        },
        "vault.append" => {
            if text.trim().is_empty() {
                return json!({ "error": "Nothing to add." });
            }
            let (path, created) = match best_note(v, note).filter(|p| inside(p)) {
                Some(p) => (p, false),
                None => {
                    let n = safe_name(note);
                    if n.is_empty() {
                        return json!({ "error": "The note needs a name." });
                    }
                    (v.join(format!("{n}.md")), true)
                }
            };
            let before = std::fs::read_to_string(&path).unwrap_or_default();
            let sep = if before.is_empty() || before.ends_with('\n') { "" } else { "\n" };
            let res = std::fs::OpenOptions::new().create(true).append(true).open(&path).and_then(|mut f| {
                use std::io::Write;
                write!(f, "{sep}{}\n", text.trim_end())
            });
            match res {
                Ok(()) => json!({ "appended": rel(v, &path), "created": created }),
                Err(_) => json!({ "error": "The computer could not write that note." }),
            }
        }
        _ => json!({ "error": "Unknown vault task." }),
    }
}

// Commands (owner, 2026-12-17: the computer may run commands). The phone shows the exact command on an approve
// card and sends it only after Approve. PowerShell on Windows, sh elsewhere; 60 s at most, the last 4000 characters back.
const SHELL_SECS: u64 = 60;
const OUTPUT_MAX: usize = 4000;

pub fn shell(cmd: &str) -> Value {
    use std::io::Read;
    use std::process::{Command, Stdio};
    if cmd.trim().is_empty() {
        return json!({ "error": "No command." });
    }
    #[cfg(windows)]
    let mut c = {
        use std::os::windows::process::CommandExt;
        let mut c = Command::new("powershell");
        c.args(["-NoProfile", "-NonInteractive", "-Command", cmd]).creation_flags(0x0800_0000);
        c
    };
    #[cfg(not(windows))]
    let mut c = {
        let mut c = Command::new("sh");
        c.args(["-c", cmd]);
        c
    };
    if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        c.current_dir(home);
    }
    let Ok(mut child) = c.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn() else {
        return json!({ "error": "The computer could not start that command." });
    };
    let pipe = |r: Option<Box<dyn Read + Send>>| {
        std::thread::spawn(move || {
            let mut b = vec![];
            if let Some(mut r) = r {
                let _ = r.read_to_end(&mut b);
            }
            b
        })
    };
    let out = pipe(child.stdout.take().map(|x| Box::new(x) as Box<dyn Read + Send>));
    let err = pipe(child.stderr.take().map(|x| Box::new(x) as Box<dyn Read + Send>));
    let end = std::time::Instant::now() + std::time::Duration::from_secs(SHELL_SECS);
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break Some(s),
            Ok(None) if std::time::Instant::now() < end => std::thread::sleep(std::time::Duration::from_millis(100)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };
    let mut text = String::from_utf8_lossy(&out.join().unwrap_or_default()).to_string();
    text.push_str(&String::from_utf8_lossy(&err.join().unwrap_or_default()));
    let n = text.chars().count();
    let tail: String = text.chars().skip(n.saturating_sub(OUTPUT_MAX)).collect();
    match status {
        Some(s) => json!({ "output": tail.trim_end(), "code": s.code() }),
        None => json!({ "error": format!("Stopped after {SHELL_SECS} s."), "output": tail.trim_end() }),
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

    #[test]
    fn vault_finds_reads_and_appends_only_inside_the_vault() {
        let base = std::env::temp_dir().join(format!("monk-vault-{}", std::process::id()));
        let v = base.join("Vault");
        std::fs::create_dir_all(v.join("Ideas")).unwrap();
        std::fs::create_dir_all(v.join(".obsidian")).unwrap();
        std::fs::write(v.join("Ideas").join("Monk AI plan.md"), "Phase 2: projects").unwrap();
        std::fs::write(v.join(".obsidian").join("plan secret.md"), "x").unwrap();
        let found = vault("vault.find", "plan", "", Some(&v));
        assert_eq!(found["found"], json!(["Ideas/Monk AI plan"]));
        assert_eq!(vault("vault.find", "", "projects", Some(&v))["found"], json!(["Ideas/Monk AI plan"]));
        assert_eq!(vault("vault.read", "monk ai plan", "", Some(&v))["text"], "Phase 2: projects");
        let a = vault("vault.append", "Monk AI plan", "- add vault", Some(&v));
        assert_eq!(a["created"], false);
        assert_eq!(std::fs::read_to_string(v.join("Ideas").join("Monk AI plan.md")).unwrap(), "Phase 2: projects\n- add vault\n");
        let n = vault("vault.append", "../Groceries", "milk", Some(&v));
        assert_eq!(n["appended"], "Groceries");
        assert!(v.join("Groceries.md").exists() && !base.join("Groceries.md").exists());
        assert!(vault("vault.read", "x", "", None)["error"].is_string());
        std::fs::remove_dir_all(base).ok();
    }

    #[test]
    fn shell_runs_and_returns_output() {
        let v = shell("echo monk");
        assert_eq!(v["code"], 0);
        assert!(v["output"].as_str().unwrap().contains("monk"));
        assert!(shell("  ")["error"].is_string());
        let dir = std::env::temp_dir().join(format!("monk-cmd-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let body = json!({ "job": "shell", "text": "echo hi" });
        assert!(dispatch(&body, &dir)["error"].as_str().unwrap().contains("Commands are off"));
        std::fs::write(dir.join(COMMANDS_FILE), b"1").unwrap();
        assert_eq!(dispatch(&body, &dir)["code"], 0);
        std::fs::remove_dir_all(dir).ok();
    }
}
