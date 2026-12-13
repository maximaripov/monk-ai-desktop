// Plan 7b: the pairing key and the storage key (which seals the synced data on disk) live in the operating
// system's secure store (Windows Credential Manager, macOS Keychain, Linux Secret Service), not next to the data.
// Where that store cannot be used (for example Linux with no Secret Service), a file in the app data folder,
// readable only by this user, is the fallback; the app says so.
use std::path::Path;

use rand::RngCore;

use crate::crypto::Key;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KeySource {
    Os,
    File,
}

pub trait Vault: Send + Sync {
    // Ok(None): no key saved yet. Err: the store could not be read (locked, not running), which is not the same.
    fn get(&self, name: &str) -> Result<Option<Vec<u8>>, ()>;
    fn set(&self, name: &str, value: &[u8]) -> bool;
}

// The OS secure store, under a service name.
pub struct OsVault(pub &'static str);

impl Vault for OsVault {
    fn get(&self, name: &str) -> Result<Option<Vec<u8>>, ()> {
        match keyring::Entry::new(self.0, name).map_err(|_| ())?.get_secret() {
            Ok(v) => Ok(Some(v)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(()),
        }
    }
    fn set(&self, name: &str, value: &[u8]) -> bool {
        keyring::Entry::new(self.0, name).and_then(|e| e.set_secret(value)).is_ok()
    }
}

fn as_key(raw: &[u8]) -> Option<Key> {
    <[u8; 32]>::try_from(raw).ok()
}

pub fn new_key() -> Key {
    let mut k = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut k);
    k
}

fn write_private(path: &Path, key: &Key) -> std::io::Result<()> {
    if let Some(d) = path.parent() {
        std::fs::create_dir_all(d)?;
    }
    std::fs::write(path, key)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

// Saves a key: the OS store when it works (and any old file is removed), else the file.
pub fn save(v: &dyn Vault, name: &str, dir: &Path, key: &Key) -> KeySource {
    let file = dir.join(format!("{name}.key"));
    if v.set(name, key) && v.get(name) == Ok(Some(key.to_vec())) {
        let _ = std::fs::remove_file(&file);
        return KeySource::Os;
    }
    let _ = write_private(&file, key);
    KeySource::File
}

pub fn load_or_create(v: &dyn Vault, name: &str, dir: &Path) -> (Key, KeySource) {
    let file = dir.join(format!("{name}.key"));
    let from_file = || std::fs::read(&file).ok().as_deref().and_then(as_key);
    match v.get(name) {
        Ok(Some(raw)) if as_key(&raw).is_some() => (as_key(&raw).unwrap(), KeySource::Os),
        // A key from before (Plan 7a kept pairing.key in the data folder) moves into the OS store.
        Ok(_) => {
            let key = from_file().unwrap_or_else(new_key);
            let source = save(v, name, dir, &key);
            (key, source)
        }
        // The OS store failed to answer: never write over it. Use the file, or a new key kept only in a file; the
        // OS store's key wins again once it answers (a store that then cannot read its rows starts over).
        Err(()) => {
            let key = from_file().unwrap_or_else(|| {
                let k = new_key();
                let _ = write_private(&file, &k);
                k
            });
            (key, KeySource::File)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::Mutex;

    #[derive(Default)]
    struct Mem(Mutex<HashMap<String, Vec<u8>>>, bool);
    impl Vault for Mem {
        fn get(&self, n: &str) -> Result<Option<Vec<u8>>, ()> {
            Ok(self.0.lock().unwrap().get(n).cloned())
        }
        fn set(&self, n: &str, v: &[u8]) -> bool {
            if self.1 {
                return false;
            }
            self.0.lock().unwrap().insert(n.into(), v.to_vec());
            true
        }
    }

    struct Broken(Mem);
    impl Vault for Broken {
        fn get(&self, _: &str) -> Result<Option<Vec<u8>>, ()> {
            Err(())
        }
        fn set(&self, n: &str, v: &[u8]) -> bool {
            self.0.set(n, v)
        }
    }

    fn tmp() -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("monk-keys-{}", new_key()[0..6].iter().map(|b| format!("{b:02x}")).collect::<String>()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn same_key_comes_back_from_the_os_store() {
        let (v, d) = (Mem::default(), tmp());
        let (a, s) = load_or_create(&v, "storage", &d);
        assert_eq!(s, KeySource::Os);
        assert_eq!(load_or_create(&v, "storage", &d).0, a);
        assert!(!d.join("storage.key").exists());
    }

    #[test]
    fn old_pairing_file_moves_into_the_os_store() {
        let (v, d) = (Mem::default(), tmp());
        std::fs::write(d.join("pairing.key"), [9u8; 32]).unwrap();
        assert_eq!(load_or_create(&v, "pairing", &d), ([9u8; 32], KeySource::Os));
        assert!(!d.join("pairing.key").exists());
    }

    #[test]
    fn key_falls_back_to_file_when_os_store_fails() {
        let (v, d) = (Mem(Mutex::default(), true), tmp());
        let (a, s) = load_or_create(&v, "storage", &d);
        assert_eq!(s, KeySource::File);
        assert_eq!(load_or_create(&v, "storage", &d), (a, KeySource::File));
    }

    // Final review #3: a keychain that errors (locked, not up yet) must not get new keys written over the real ones.
    #[test]
    fn a_failing_os_store_is_not_overwritten() {
        let d = tmp();
        let v = Mem(Mutex::default(), false);
        v.0.lock().unwrap().insert("pairing".into(), vec![7u8; 32]);
        let broken = Broken(v);
        let (_, s) = load_or_create(&broken, "pairing", &d);
        assert_eq!(s, KeySource::File);
        assert_eq!(broken.0.0.lock().unwrap().get("pairing").unwrap(), &vec![7u8; 32]);
    }
}
