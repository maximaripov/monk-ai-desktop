// Models the user imported: the app remembers where each file is (owner, 2026-12-12: no copy, so no double disk
// use). The list lives in imported.json in the data folder.
use std::io::Read;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Imported {
    pub name: String,
    pub path: String,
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
    let item = Imported { name, path: path.to_string_lossy().into_owned() };
    let mut list = load(dir);
    list.retain(|i| i.path != item.path);
    list.push(item.clone());
    save(dir, &list)?;
    Ok(item)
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
