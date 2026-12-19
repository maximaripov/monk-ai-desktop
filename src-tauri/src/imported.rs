// Models the user imported: the app remembers where each file is (owner, 2026-12-12: no copy, so no double disk
// use). The list lives in imported.json in the data folder.
use std::io::Read;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Imported {
    pub name: String,
    pub path: String,
    // Read from the file once, at import: a cloud-only file is not pulled down again on each refresh.
    #[serde(default)]
    pub about: String,
}

fn list_file(dir: &Path) -> PathBuf {
    dir.join("imported.json")
}

// A GGUF file starts with the 4 bytes "GGUF".
pub fn is_gguf(path: &Path) -> bool {
    let mut head = [0u8; 4];
    std::fs::File::open(path).and_then(|mut f| f.read_exact(&mut head)).is_ok() && &head == b"GGUF"
}

pub fn load(dir: &Path) -> Vec<Imported> {
    std::fs::read(list_file(dir)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn save(dir: &Path, list: &[Imported]) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    std::fs::write(list_file(dir), serde_json::to_vec_pretty(list).unwrap_or_default()).map_err(|e| e.to_string())
}

pub fn add(dir: &Path, path: &Path) -> Result<Imported, String> {
    if !is_gguf(path) {
        return Err("That file is not a GGUF model.".into());
    }
    let name = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "Imported model".into());
    let item = Imported { name, path: path.to_string_lossy().into_owned(), about: about(path) };
    let mut list = load(dir);
    list.retain(|i| i.path != item.path);
    list.push(item.clone());
    save(dir, &list)?;
    Ok(item)
}

// What a GGUF file says about itself: its name, maker and design (general.name, .organization, .basename,
// .architecture), so an imported file gets its maker's logo whatever it is called. Empty if unreadable.
pub fn about(path: &Path) -> String {
    read_about(path).unwrap_or_default()
}

fn read_about(path: &Path) -> Option<String> {
    let mut f = std::io::BufReader::new(std::fs::File::open(path).ok()?);
    let mut b8 = [0u8; 8];
    let u32_ = |f: &mut dyn Read| -> Option<u32> { let mut b = [0u8; 4]; f.read_exact(&mut b).ok()?; Some(u32::from_le_bytes(b)) };
    let mut magic = [0u8; 4];
    f.read_exact(&mut magic).ok()?;
    if &magic != b"GGUF" || u32_(&mut f)? < 2 {
        return None;
    }
    f.read_exact(&mut b8).ok()?; // tensor count
    f.read_exact(&mut b8).ok()?;
    let count = u64::from_le_bytes(b8);
    fn u64_(f: &mut dyn Read) -> Option<u64> { let mut b = [0u8; 8]; f.read_exact(&mut b).ok()?; Some(u64::from_le_bytes(b)) }
    fn text(f: &mut dyn Read) -> Option<String> {
        let n = u64_(f)?;
        if n > 1 << 20 { return None; }
        let mut v = vec![0u8; n as usize];
        f.read_exact(&mut v).ok()?;
        Some(String::from_utf8_lossy(&v).into_owned())
    }
    fn skip(f: &mut dyn Read, kind: u32) -> Option<()> {
        let size = match kind { 0 | 1 | 7 => 1, 2 | 3 => 2, 4 | 5 | 6 => 4, 10 | 11 | 12 => 8, 8 => { text(f)?; return Some(()); } 9 => {
            let mut b = [0u8; 4]; f.read_exact(&mut b).ok()?; let inner = u32::from_le_bytes(b); let n = u64_(f)?;
            for _ in 0..n { skip(f, inner)?; }
            return Some(());
        } _ => return None };
        std::io::copy(&mut f.take(size), &mut std::io::sink()).ok()?;
        Some(())
    }
    let mut found = Vec::new();
    // The general.* keys come first; stop at the tokenizer (its arrays are large).
    for _ in 0..count.min(64) {
        let key = text(&mut f)?;
        if key.starts_with("tokenizer.") { break; }
        let kind = u32_(&mut f)?;
        if kind == 8 && matches!(key.as_str(), "general.name" | "general.organization" | "general.basename" | "general.architecture") {
            found.push(text(&mut f)?);
        } else {
            skip(&mut f, kind)?;
        }
    }
    Some(found.join(" "))
}

// Takes the model off the list; the file itself is the user's and stays.
pub fn remove(dir: &Path, path: &str) -> Result<(), String> {
    let mut list = load(dir);
    list.retain(|i| i.path != path);
    save(dir, &list)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp() -> PathBuf {
        let d = std::env::temp_dir().join(format!("monk-imp-{}", crate::keys::new_key()[0..6].iter().map(|b| format!("{b:02x}")).collect::<String>()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    // A small GGUF header: an array and a number before the keys that matter, then the tokenizer.
    #[test]
    fn about_reads_name_maker_and_design_from_the_header() {
        fn t(v: &mut Vec<u8>, s: &str) { v.extend((s.len() as u64).to_le_bytes()); v.extend(s.as_bytes()); }
        let mut v = b"GGUF".to_vec();
        v.extend(3u32.to_le_bytes());
        v.extend(0u64.to_le_bytes());
        v.extend(5u64.to_le_bytes());
        t(&mut v, "general.tags"); v.extend(9u32.to_le_bytes()); v.extend(8u32.to_le_bytes()); v.extend(2u64.to_le_bytes()); t(&mut v, "a"); t(&mut v, "bc");
        t(&mut v, "general.file_type"); v.extend(4u32.to_le_bytes()); v.extend(15u32.to_le_bytes());
        t(&mut v, "general.architecture"); v.extend(8u32.to_le_bytes()); t(&mut v, "qwen3");
        t(&mut v, "general.name"); v.extend(8u32.to_le_bytes()); t(&mut v, "Ternary Bonsai 2 9B");
        t(&mut v, "tokenizer.ggml.model"); v.extend(8u32.to_le_bytes()); t(&mut v, "gpt2");
        let d = tmp();
        let p = d.join("renamed.gguf");
        std::fs::write(&p, &v).unwrap();
        assert_eq!(about(&p), "qwen3 Ternary Bonsai 2 9B");
        std::fs::write(&p, b"GGUF\x03\x00").unwrap();
        assert_eq!(about(&p), "");
    }

    #[test]
    #[ignore]
    fn about_real_files() {
        for e in std::fs::read_dir("C:/Users/aripo/Apps/Monk-phase1/bench/models").unwrap().flatten() {
            println!("{} => {}", e.file_name().to_string_lossy(), about(&e.path()));
        }
    }

    #[test]
    fn only_gguf_files_are_added_once_and_kept() {
        let d = tmp();
        let model = d.join("My Model.Q4.gguf");
        std::fs::write(&model, b"GGUF\x03\x00rest").unwrap();
        let text = d.join("notes.gguf");
        std::fs::write(&text, b"hello").unwrap();
        assert_eq!(add(&d, &text).unwrap_err(), "That file is not a GGUF model.");
        add(&d, &model).unwrap();
        add(&d, &model).unwrap();
        let list = load(&d);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].name, "My Model.Q4");
        remove(&d, &list[0].path).unwrap();
        assert!(load(&d).is_empty());
        assert!(model.exists());
    }

    #[test]
    fn a_missing_file_is_not_a_model() {
        assert!(!is_gguf(&tmp().join("gone.gguf")));
    }
}
