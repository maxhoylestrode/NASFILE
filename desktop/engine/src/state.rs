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

    /// Forgets a directory and everything recorded under it.
    pub fn remove_dir_tree(&self, backup_id: &str, rel_path: &str) -> anyhow::Result<()> {
        let prefix = format!("{rel_path}/%");
        self.db().execute("DELETE FROM dirs WHERE backup_id = ?1 AND (rel_path = ?2 OR rel_path LIKE ?3)", params![backup_id, rel_path, prefix])?;
        self.db().execute("DELETE FROM files WHERE backup_id = ?1 AND rel_path LIKE ?2", params![backup_id, prefix])?;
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
