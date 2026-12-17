//! Local record of what's been backed up, so unchanged files are never
//! re-read or re-uploaded. One SQLite file per installation.

use std::path::Path;

use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension};

#[derive(Debug, Clone, PartialEq)]
pub struct FileEntry {
    pub rel_path: String,
    pub size: u64,
    /// Modification time, nanoseconds since the epoch.
    pub mtime_ns: i64,
    pub sha256: String,
    pub remote_id: String,
    pub remote_version: i64,
}

/// Thread-safe: the connection sits behind a mutex (every query is
/// short), so the engine can hold it across awaits on any thread.
pub struct State {
    conn: Mutex<Connection>,
}

impl State {
    fn db(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn open(path: &Path) -> anyhow::Result<Self> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let conn = Connection::open(path)?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             CREATE TABLE IF NOT EXISTS files (
                 backup_id      TEXT NOT NULL,
                 rel_path       TEXT NOT NULL,
                 size           INTEGER NOT NULL,
                 mtime_ns       INTEGER NOT NULL,
                 sha256         TEXT NOT NULL,
                 remote_id      TEXT NOT NULL,
                 remote_version INTEGER NOT NULL,
                 PRIMARY KEY (backup_id, rel_path)
             );
             CREATE TABLE IF NOT EXISTS dirs (
                 backup_id  TEXT NOT NULL,
                 rel_path   TEXT NOT NULL,
                 remote_id  TEXT NOT NULL,
                 PRIMARY KEY (backup_id, rel_path)
             );",
        )?;
        Ok(Self { conn: Mutex::new(conn) })
    }

    pub fn files(&self, backup_id: &str) -> anyhow::Result<Vec<FileEntry>> {
        let db = self.db();
        let mut st = db.prepare("SELECT rel_path, size, mtime_ns, sha256, remote_id, remote_version FROM files WHERE backup_id = ?1")?;
        let rows = st.query_map([backup_id], |r| {
            Ok(FileEntry {
                rel_path: r.get(0)?,
                size: r.get::<_, i64>(1)? as u64,
                mtime_ns: r.get(2)?,
                sha256: r.get(3)?,
                remote_id: r.get(4)?,
                remote_version: r.get(5)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn put_file(&self, backup_id: &str, e: &FileEntry) -> anyhow::Result<()> {
        self.db().execute(
            "INSERT INTO files (backup_id, rel_path, size, mtime_ns, sha256, remote_id, remote_version)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT (backup_id, rel_path) DO UPDATE SET
               size = excluded.size, mtime_ns = excluded.mtime_ns, sha256 = excluded.sha256,
               remote_id = excluded.remote_id, remote_version = excluded.remote_version",
            params![backup_id, e.rel_path, e.size as i64, e.mtime_ns, e.sha256, e.remote_id, e.remote_version],
        )?;
        Ok(())
    }

    pub fn remove_file(&self, backup_id: &str, rel_path: &str) -> anyhow::Result<()> {
        self.db().execute("DELETE FROM files WHERE backup_id = ?1 AND rel_path = ?2", params![backup_id, rel_path])?;
        Ok(())
    }

    pub fn dir(&self, backup_id: &str, rel_path: &str) -> anyhow::Result<Option<String>> {
        Ok(self
            .db()
            .query_row("SELECT remote_id FROM dirs WHERE backup_id = ?1 AND rel_path = ?2", params![backup_id, rel_path], |r| r.get(0))
            .optional()?)
    }

    pub fn dirs(&self, backup_id: &str) -> anyhow::Result<Vec<(String, String)>> {
        let db = self.db();
        let mut st = db.prepare("SELECT rel_path, remote_id FROM dirs WHERE backup_id = ?1")?;
        let rows = st.query_map([backup_id], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn put_dir(&self, backup_id: &str, rel_path: &str, remote_id: &str) -> anyhow::Result<()> {
        self.db().execute(
            "INSERT INTO dirs (backup_id, rel_path, remote_id) VALUES (?1, ?2, ?3)
             ON CONFLICT (backup_id, rel_path) DO UPDATE SET remote_id = excluded.remote_id",
            params![backup_id, rel_path, remote_id],
        )?;
        Ok(())
    }

    /// Forgets a directory and everything recorded under it. (Prefix match
    /// with substr, not LIKE: `_` and `%` are normal characters in names.)
    pub fn remove_dir_tree(&self, backup_id: &str, rel_path: &str) -> anyhow::Result<()> {
        let db = self.db();
        if rel_path.is_empty() {
            db.execute("DELETE FROM dirs WHERE backup_id = ?1", [backup_id])?;
            db.execute("DELETE FROM files WHERE backup_id = ?1", [backup_id])?;
            return Ok(());
        }
        let prefix = format!("{rel_path}/");
        db.execute(
            "DELETE FROM dirs WHERE backup_id = ?1 AND (rel_path = ?2 OR substr(rel_path, 1, length(?3)) = ?3)",
            params![backup_id, rel_path, prefix],
        )?;
        db.execute("DELETE FROM files WHERE backup_id = ?1 AND substr(rel_path, 1, length(?2)) = ?2", params![backup_id, prefix])?;
        Ok(())
    }

    /// A folder was renamed/moved: re-key it and everything under it.
    pub fn rename_tree(&self, backup_id: &str, from: &str, to: &str) -> anyhow::Result<()> {
        let mut db = self.db();
        let tx = db.transaction()?;
        let prefix = format!("{from}/");
        tx.execute(
            "UPDATE dirs SET rel_path = ?3 || substr(rel_path, length(?2) + 1)
             WHERE backup_id = ?1 AND (rel_path = ?2 OR substr(rel_path, 1, length(?4)) = ?4)",
            params![backup_id, from, to, prefix],
        )?;
        tx.execute(
            "UPDATE files SET rel_path = ?3 || substr(rel_path, length(?2) + 1)
             WHERE backup_id = ?1 AND substr(rel_path, 1, length(?4)) = ?4",
            params![backup_id, from, to, prefix],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Replaces the whole folder map (two-way sync rebuilds it from the
    /// drive's own listing on every pass).
    pub fn set_dirs(&self, backup_id: &str, dirs: &[(String, String)]) -> anyhow::Result<()> {
        let mut db = self.db();
        let tx = db.transaction()?;
        tx.execute("DELETE FROM dirs WHERE backup_id = ?1", [backup_id])?;
        for (rel, id) in dirs {
            tx.execute("INSERT INTO dirs (backup_id, rel_path, remote_id) VALUES (?1, ?2, ?3)", params![backup_id, rel, id])?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Everything about one backup (when it's removed or its remote copy vanished).
    pub fn forget_backup(&self, backup_id: &str) -> anyhow::Result<()> {
        self.db().execute("DELETE FROM files WHERE backup_id = ?1", [backup_id])?;
        self.db().execute("DELETE FROM dirs WHERE backup_id = ?1", [backup_id])?;
        Ok(())
    }

    pub fn counts(&self, backup_id: &str) -> anyhow::Result<(u64, u64)> {
        Ok(self.db().query_row(
            "SELECT count(*), coalesce(sum(size), 0) FROM files WHERE backup_id = ?1",
            [backup_id],
            |r| Ok((r.get::<_, i64>(0)? as u64, r.get::<_, i64>(1)? as u64)),
        )?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(rel: &str) -> FileEntry {
        FileEntry { rel_path: rel.into(), size: 1, mtime_ns: 1, sha256: "x".into(), remote_id: rel.into(), remote_version: 1 }
    }

    #[test]
    fn tree_ops_match_prefixes_literally() {
        let dir = std::env::temp_dir().join(format!("racknas-state-{}", uuid::Uuid::new_v4()));
        let s = State::open(&dir.join("s.db")).unwrap();
        for rel in ["a_b/x", "aXb/y", "a_b2/z", "a_b"] {
            s.put_file("b", &entry(rel)).unwrap();
        }
        s.put_dir("b", "a_b", "d1").unwrap();
        s.put_dir("b", "aXb", "d2").unwrap();
        s.rename_tree("b", "a_b", "new").unwrap();
        let mut rels: Vec<String> = s.files("b").unwrap().into_iter().map(|e| e.rel_path).collect();
        rels.sort();
        assert_eq!(rels, ["aXb/y", "a_b", "a_b2/z", "new/x"]);
        s.remove_dir_tree("b", "new").unwrap();
        assert_eq!(s.files("b").unwrap().len(), 3);
        assert_eq!(s.dirs("b").unwrap(), vec![("aXb".to_string(), "d2".to_string())]);
        let _ = std::fs::remove_dir_all(dir);
    }
}
