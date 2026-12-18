// Plan 7b: the computer's copy of the phone's synced data. One row per record, its data sealed with the storage key.
// Merge rule (same as the phone): a record replaces the stored one only when its updated_at is greater.
// Every stored change gets the next change number; the phone pulls "everything after N".
// store_id changes when the copy is deleted, so a paired phone knows to send everything again.
use std::path::Path;

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::crypto::{self, Key};

pub const TABLES: [&str; 8] = ["assistants", "projects", "conversations", "messages", "memories", "notes", "reminders", "events"];

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Record {
    pub table: String,
    pub id: String,
    pub updated_at: i64,
    pub deleted: u8,
    pub data: Value,
}

pub struct Store {
    conn: Connection,
    key: Key,
}

fn new_store_id() -> String {
    crypto::seal(&crate::keys::new_key(), b"id").chars().filter(|c| c.is_ascii_alphanumeric()).take(16).collect()
}

impl Store {
    pub fn open(path: &Path, key: Key) -> rusqlite::Result<Store> {
        if let Some(d) = path.parent() {
            let _ = std::fs::create_dir_all(d);
        }
        let conn = Connection::open(path)?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS records (tbl TEXT NOT NULL, id TEXT NOT NULL, updated_at INTEGER NOT NULL,
               deleted INTEGER NOT NULL, change_no INTEGER NOT NULL, sealed TEXT NOT NULL, PRIMARY KEY (tbl, id));
             CREATE INDEX IF NOT EXISTS records_by_change ON records (change_no);
             CREATE TABLE IF NOT EXISTS meta (store_id TEXT NOT NULL, last INTEGER NOT NULL);
             CREATE TABLE IF NOT EXISTS keycheck (sealed TEXT NOT NULL);",
        )?;
        let s = Store { conn, key };
        if s.conn.query_row("SELECT count(*) FROM meta", [], |r| r.get::<_, i64>(0))? == 0 {
            s.conn.execute("INSERT INTO meta (store_id, last) VALUES (?1, 0)", params![new_store_id()])?;
        }
        // A sealed check value says whether this storage key can read the rows. If it cannot (the key was lost or
        // replaced), the copy starts over under a new store id, so the paired phone sends everything again.
        let check: Option<String> = s.conn.query_row("SELECT sealed FROM keycheck", [], |r| r.get(0)).optional()?;
        if check.as_deref().and_then(|c| crypto::open(&s.key, c)).is_none() {
            if check.is_some() {
                s.wipe()?;
            }
            s.conn.execute("DELETE FROM keycheck", [])?;
            s.conn.execute("INSERT INTO keycheck (sealed) VALUES (?1)", params![crypto::seal(&s.key, b"monk")])?;
        }
        Ok(s)
    }

    pub fn store_id(&self) -> String {
        self.conn.query_row("SELECT store_id FROM meta", [], |r| r.get(0)).unwrap_or_default()
    }

    pub fn last(&self) -> i64 {
        self.conn.query_row("SELECT last FROM meta", [], |r| r.get(0)).unwrap_or(0)
    }

    // Stores the newer records; returns the last change number.
    pub fn push(&mut self, recs: &[Record]) -> rusqlite::Result<i64> {
        let tx = self.conn.transaction()?;
        let mut last: i64 = tx.query_row("SELECT last FROM meta", [], |r| r.get(0))?;
        for r in recs {
            if !TABLES.contains(&r.table.as_str()) {
                continue;
            }
            let stored: Option<i64> =
                tx.query_row("SELECT updated_at FROM records WHERE tbl = ?1 AND id = ?2", params![r.table, r.id], |x| x.get(0)).optional()?;
            if stored.is_some_and(|s| s >= r.updated_at) {
                continue;
            }
            last += 1;
            let sealed = crypto::seal(&self.key, r.data.to_string().as_bytes());
            tx.execute(
                "INSERT OR REPLACE INTO records (tbl, id, updated_at, deleted, change_no, sealed) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![r.table, r.id, r.updated_at, r.deleted, last, sealed],
            )?;
        }
        tx.execute("UPDATE meta SET last = ?1", params![last])?;
        tx.commit()?;
        Ok(last)
    }

    fn rows(&self, sql: &str, p: impl rusqlite::Params) -> rusqlite::Result<Vec<Record>> {
        let mut st = self.conn.prepare(sql)?;
        let rows = st.query_map(p, |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?, r.get::<_, u8>(3)?, r.get::<_, String>(4)?)))?;
        let mut out = vec![];
        for row in rows {
            let (table, id, updated_at, deleted, sealed) = row?;
            // A row that does not open under the storage key is skipped, never sent.
            let Some(data) = crypto::open(&self.key, &sealed).and_then(|b| serde_json::from_slice(&b).ok()) else { continue };
            out.push(Record { table, id, updated_at, deleted, data });
        }
        Ok(out)
    }

    pub fn pull(&self, after: i64, limit: usize) -> rusqlite::Result<Vec<Record>> {
        self.rows(
            "SELECT tbl, id, updated_at, deleted, sealed FROM records WHERE change_no > ?1 ORDER BY change_no LIMIT ?2",
            params![after, limit as i64],
        )
    }

    pub fn change_no_of(&self, r: &Record) -> Option<i64> {
        self.conn.query_row("SELECT change_no FROM records WHERE tbl = ?1 AND id = ?2", params![r.table, r.id], |x| x.get(0)).ok()
    }

    pub fn get(&self, table: &str, id: &str) -> Option<Record> {
        self.rows("SELECT tbl, id, updated_at, deleted, sealed FROM records WHERE tbl = ?1 AND id = ?2", params![table, id]).ok()?.pop()
    }

    // Every live record of one table.
    pub fn list(&self, table: &str) -> Vec<Record> {
        self.rows("SELECT tbl, id, updated_at, deleted, sealed FROM records WHERE tbl = ?1 AND deleted = 0", params![table]).unwrap_or_default()
    }

    // Deletes the copy. Change numbers keep counting up, and the store gets a new id.
    pub fn wipe(&self) -> rusqlite::Result<()> {
        // One transaction: an empty copy under the old store id would never be refilled.
        self.conn.execute_batch("BEGIN")?;
        let done = self.conn.execute("DELETE FROM records", []).and_then(|_| self.conn.execute("UPDATE meta SET store_id = ?1", params![new_store_id()]));
        self.conn.execute_batch(if done.is_ok() { "COMMIT" } else { "ROLLBACK" })?;
        done?;
        self.conn.execute_batch("VACUUM")?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn store() -> Store {
        Store::open(Path::new(":memory:"), [3u8; 32]).unwrap()
    }
    fn note(id: &str, at: i64, title: &str, deleted: u8) -> Record {
        Record { table: "notes".into(), id: id.into(), updated_at: at, deleted, data: json!({ "title": title }) }
    }

    #[test]
    fn newer_wins_tie_keeps() {
        let mut s = store();
        s.push(&[note("n", 10, "first", 0)]).unwrap();
        s.push(&[note("n", 10, "same time", 0), note("n", 9, "older", 0)]).unwrap();
        assert_eq!(s.get("notes", "n").unwrap().data["title"], "first");
        s.push(&[note("n", 11, "newer", 0)]).unwrap();
        assert_eq!(s.get("notes", "n").unwrap().data["title"], "newer");
    }

    #[test]
    fn tombstone_beats_older_copy() {
        let mut s = store();
        s.push(&[note("n", 20, "", 1)]).unwrap();
        s.push(&[note("n", 15, "old live copy", 0)]).unwrap();
        assert_eq!(s.get("notes", "n").unwrap().deleted, 1);
        assert!(s.list("notes").is_empty());
    }

    #[test]
    fn pull_returns_changes_after_n_in_order() {
        let mut s = store();
        let a = s.push(&[note("a", 1, "a", 0), note("b", 1, "b", 0)]).unwrap();
        assert_eq!(a, 2);
        s.push(&[note("a", 2, "a2", 0)]).unwrap();
        let ids: Vec<_> = s.pull(1, 500).unwrap().into_iter().map(|r| r.id).collect();
        assert_eq!(ids, ["b", "a"]);
        assert_eq!(s.pull(0, 1).unwrap().len(), 1);
    }

    #[test]
    fn wipe_makes_new_store_id_and_keeps_counting() {
        let mut s = store();
        s.push(&[note("a", 1, "a", 0)]).unwrap();
        let id = s.store_id();
        s.wipe().unwrap();
        assert_ne!(s.store_id(), id);
        assert!(s.pull(0, 500).unwrap().is_empty());
        assert_eq!(s.push(&[note("b", 1, "b", 0)]).unwrap(), 2);
    }

    #[test]
    fn unknown_tables_are_not_stored() {
        let mut s = store();
        s.push(&[Record { table: "settings".into(), id: "x".into(), updated_at: 1, deleted: 0, data: json!({}) }]).unwrap();
        assert!(s.pull(0, 500).unwrap().is_empty());
    }

    #[test]
    fn data_is_sealed_on_disk() {
        let mut s = store();
        s.push(&[note("n", 1, "secret plans", 0)]).unwrap();
        let raw: String = s.conn.query_row("SELECT sealed FROM records", [], |r| r.get(0)).unwrap();
        assert!(!raw.contains("secret"));
    }

    // Final review #3: a store opened with a different storage key cannot read its rows, so it starts over with a new
    // store id, and the paired phone sends everything again.
    #[test]
    fn a_store_opened_with_another_key_starts_over() {
        let p = std::env::temp_dir().join(format!("monk-store-{}.db", new_store_id()));
        let id = {
            let mut s = Store::open(&p, [3u8; 32]).unwrap();
            s.push(&[note("n", 1, "t", 0)]).unwrap();
            s.store_id()
        };
        let s = Store::open(&p, [4u8; 32]).unwrap();
        assert_ne!(s.store_id(), id);
        assert!(s.list("notes").is_empty());
        let again = Store::open(&p, [4u8; 32]).unwrap().store_id();
        assert_eq!(again, s.store_id());
    }
}
