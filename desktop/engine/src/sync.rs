//! One backup pass over one folder: local disk -> server. One-way: the
//! server copy follows the computer. Two-way sync lives in `twoway.rs`
//! and reuses the pieces here.

use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use sha2::{Digest, Sha256};
use walkdir::WalkDir;

use crate::api::{ApiError, Client, RemoteFile, UploadTarget};
use crate::config::Backup;
use crate::filter::is_ignored;
use crate::state::{FileEntry, State};

/// A file modified this recently is probably still being written (a
/// download, an export, Word mid-save). It's picked up on a later pass.
pub(crate) const SETTLE_TIME: Duration = Duration::from_secs(2);

/// Safety valve: if a folder that had at least this many backed-up files
/// suddenly looks completely empty, assume something's wrong (drive not
/// mounted, cloud placeholder, permissions) and delete nothing.
pub(crate) const EMPTY_FOLDER_GUARD: usize = 10;

#[derive(Debug, Default, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub uploaded: u64,
    pub updated: u64,
    pub moved: u64,
    pub deleted: u64,
    pub unchanged: u64,
    pub busy: u64,
    pub bytes_uploaded: u64,
    /// Two-way sync only: files fetched from the drive.
    pub downloaded: u64,
    pub bytes_downloaded: u64,
    /// Two-way sync only: files removed here because they were deleted on
    /// the drive (they go to the system Recycle Bin / Trash).
    pub removed_here: u64,
    /// Edits on both sides: both versions kept, one as a "conflicted copy".
    pub conflicts: u64,
    pub errors: Vec<FileError>,
    /// Set when deletions were held back by the safety valve.
    pub warning: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileError {
    pub path: String,
    pub message: String,
}

/// Progress callbacks for the UI.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Event {
    Scanning { backup_id: String },
    Uploading { backup_id: String, path: String, size: u64, index: u64, total: u64 },
    Downloading { backup_id: String, path: String, size: u64, index: u64, total: u64 },
}

/// Errors that stop the whole pass (vs. per-file errors in the report).
#[derive(Debug, thiserror::Error)]
pub enum PassError {
    #[error("signed out: this device needs to sign in again")]
    SignedOut,
    #[error("can't reach the server: {0}")]
    Offline(String),
    #[error("the folder {0} isn't there (unplugged drive?); nothing was changed on the server")]
    LocalMissing(PathBuf),
    #[error("the folder on the drive was deleted or moved to the Bin; nothing was changed on this computer")]
    RemoteMissing,
    #[error("{0}")]
    Other(String),
}

impl From<ApiError> for PassError {
    fn from(e: ApiError) -> Self {
        match e {
            ApiError::Network(m) => PassError::Offline(m),
            e if e.is_unauthorized() => PassError::SignedOut,
            e => PassError::Other(e.to_string()),
        }
    }
}
impl From<anyhow::Error> for PassError {
    fn from(e: anyhow::Error) -> Self {
        PassError::Other(e.to_string())
    }
}

#[derive(Debug, Clone)]
pub(crate) struct LocalFile {
    pub rel: String,
    pub abs: PathBuf,
    pub size: u64,
    pub mtime_ns: i64,
}

pub(crate) fn mtime_ns(meta: &std::fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos() as i64)
        .unwrap_or(0)
}

pub(crate) fn parent_rel(rel: &str) -> &str {
    rel.rsplit_once('/').map(|(p, _)| p).unwrap_or("")
}

pub(crate) fn file_name(rel: &str) -> &str {
    rel.rsplit_once('/').map(|(_, n)| n).unwrap_or(rel)
}

pub fn sha256_file(path: &Path) -> std::io::Result<String> {
    let mut f = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

/// Walks the folder. Skips junk, symlinks (never follow them out of the
/// folder) and anything unreadable.
pub(crate) fn scan(root: &Path) -> (Vec<LocalFile>, HashSet<String>, Vec<FileError>) {
    let mut files = Vec::new();
    let mut dirs = HashSet::new();
    let mut errors = Vec::new();
    let walker = WalkDir::new(root).min_depth(1).follow_links(false).into_iter().filter_entry(|e| {
        e.file_name().to_str().map(|n| !is_ignored(n)).unwrap_or(false) && !e.path_is_symlink()
    });
    for entry in walker {
        let entry = match entry {
            Ok(e) => e,
            Err(e) => {
                errors.push(FileError { path: e.path().map(|p| p.display().to_string()).unwrap_or_default(), message: e.to_string() });
                continue;
            }
        };
        let rel = match entry.path().strip_prefix(root) {
            Ok(r) => r.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect::<Vec<_>>().join("/"),
            Err(_) => continue,
        };
        if entry.file_type().is_dir() {
            dirs.insert(rel);
        } else if entry.file_type().is_file() {
            match entry.metadata() {
                Ok(m) => files.push(LocalFile { rel, abs: entry.path().to_path_buf(), size: m.len(), mtime_ns: mtime_ns(&m) }),
                Err(e) => errors.push(FileError { path: rel, message: e.to_string() }),
            }
        }
    }
    (files, dirs, errors)
}

/// Display name of a backup's server folder: the local folder's own name.
pub fn backup_display_name(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().into_owned()).filter(|n| !n.is_empty()).unwrap_or_else(|| "Backup".into())
}

pub struct Pass<'a> {
    pub api: &'a Client,
    pub state: &'a State,
    pub device_folder_id: &'a str,
    pub mirror_deletes: bool,
    /// Server folders already used by this computer's other backups.
    pub claimed_roots: &'a [String],
    pub on_event: &'a (dyn Fn(Event) + Send + Sync),
}

impl Pass<'_> {
    /// Runs one pass. May fill in `backup.remote_folder_id` (caller saves config).
    pub async fn run(&self, backup: &mut Backup) -> Result<Report, PassError> {
        let bid = backup.id.clone();
        (self.on_event)(Event::Scanning { backup_id: bid.clone() });

        if !backup.local_path.is_dir() {
            return Err(PassError::LocalMissing(backup.local_path.clone()));
        }
        let root_id = self.ensure_backup_root(backup).await?;

        let root = backup.local_path.clone();
        let (local, local_dirs, scan_errors) = tokio::task::spawn_blocking(move || scan(&root))
            .await
            .map_err(|e| PassError::Other(e.to_string()))?;
        let mut report = Report { errors: scan_errors, ..Default::default() };

        let known: HashMap<String, FileEntry> =
            self.state.files(&bid)?.into_iter().map(|e| (e.rel_path.clone(), e)).collect();
        let now_ns = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos() as i64).unwrap_or(0);

        // Classify.
        let present: HashSet<&str> = local.iter().map(|f| f.rel.as_str()).collect();
        let mut work: Vec<(&LocalFile, Option<&FileEntry>)> = Vec::new();
        for f in &local {
            match known.get(&f.rel) {
                Some(k) if k.size == f.size && k.mtime_ns == f.mtime_ns => report.unchanged += 1,
                k => {
                    if now_ns - f.mtime_ns < SETTLE_TIME.as_nanos() as i64 {
                        report.busy += 1; // still being written: next pass
                    } else {
                        work.push((f, k));
                    }
                }
            }
        }
        let mut missing: Vec<&FileEntry> = known.values().filter(|k| !present.contains(k.rel_path.as_str())).collect();
        missing.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));

        // One file at a time: fingerprint it, then upload it, so a big first
        // backup starts landing on the drive (and the counts move) straight
        // away instead of after every file has been read.
        // Renames/moves: a "new" file with exactly the same content as a
        // file that disappeared is the same file under a new name.
        let mut claimed: HashSet<String> = HashSet::new();
        let total = work.len() as u64;
        for (i, (f, k)) in work.into_iter().enumerate() {
            (self.on_event)(Event::Uploading { backup_id: bid.clone(), path: f.rel.clone(), size: f.size, index: i as u64 + 1, total });
            let p = f.abs.clone();
            let sha = match tokio::task::spawn_blocking(move || sha256_file(&p)).await {
                Ok(Ok(h)) => h,
                Ok(Err(e)) => {
                    report.errors.push(FileError { path: f.rel.clone(), message: format!("can't read: {e}") });
                    continue;
                }
                Err(e) => {
                    report.errors.push(FileError { path: f.rel.clone(), message: e.to_string() });
                    continue;
                }
            };
            let res: Result<(), PassError> = async {
                if let Some(k) = k {
                    if k.sha256 == sha {
                        // Touched but not changed: just remember the new mtime.
                        self.state.put_file(&bid, &FileEntry { mtime_ns: f.mtime_ns, ..k.clone() })?;
                        report.unchanged += 1;
                        return Ok(());
                    }
                    (self.on_event)(Event::Uploading { backup_id: bid.clone(), path: f.rel.clone(), size: f.size, index: i as u64 + 1, total });
                    let rf = self.replace(&bid, &root_id, f, k, &sha).await?;
                    self.record(&bid, f, &sha, &rf)?;
                    report.updated += 1;
                    report.bytes_uploaded += f.size;
                    return Ok(());
                }
                if let Some(old) = missing.iter().find(|m| m.sha256 == sha && m.size == f.size && !claimed.contains(&m.rel_path)) {
                    let old = (*old).clone();
                    if let Some(rf) = self.try_move(&bid, &root_id, &old, f).await? {
                        claimed.insert(old.rel_path.clone());
                        self.state.remove_file(&bid, &old.rel_path)?;
                        self.record(&bid, f, &sha, &rf)?;
                        report.moved += 1;
                        return Ok(());
                    }
                }
                (self.on_event)(Event::Uploading { backup_id: bid.clone(), path: f.rel.clone(), size: f.size, index: i as u64 + 1, total });
                let rf = self.upload_new(&bid, &root_id, f, &sha).await?;
                self.record(&bid, f, &sha, &rf)?;
                report.uploaded += 1;
                report.bytes_uploaded += f.size;
                Ok(())
            }
            .await;
            match res {
                Ok(()) => {}
                Err(e @ (PassError::SignedOut | PassError::Offline(_))) => return Err(e),
                Err(e) => report.errors.push(FileError { path: f.rel.clone(), message: e.to_string() }),
            }
        }

        // Deletions, with the safety valve.
        let unclaimed: Vec<&FileEntry> = missing.into_iter().filter(|m| !claimed.contains(&m.rel_path)).collect();
        let looks_wiped = local.is_empty() && known.len() >= EMPTY_FOLDER_GUARD;
        if looks_wiped && !unclaimed.is_empty() {
            report.warning = Some(format!(
                "{} looks empty but had {} files backed up. Nothing was deleted from the server, in case the folder or drive isn't available right now.",
                backup.local_path.display(),
                known.len()
            ));
        } else {
            for m in unclaimed {
                if self.mirror_deletes {
                    match self.api.delete_file(&m.remote_id).await {
                        Ok(()) => report.deleted += 1,
                        Err(e) if e.is_not_found() => {}
                        Err(e) => {
                            let pe = PassError::from(e);
                            if matches!(pe, PassError::SignedOut | PassError::Offline(_)) {
                                return Err(pe);
                            }
                            report.errors.push(FileError { path: m.rel_path.clone(), message: pe.to_string() });
                            continue;
                        }
                    }
                }
                self.state.remove_file(&bid, &m.rel_path)?;
            }
            // Folders that no longer exist locally (outermost only).
            let mut gone: Vec<(String, String)> =
                self.state.dirs(&bid)?.into_iter().filter(|(rel, _)| !rel.is_empty() && !local_dirs.contains(rel)).collect();
            gone.sort_by_key(|(rel, _)| rel.matches('/').count());
            let mut removed: Vec<String> = Vec::new();
            for (rel, rid) in gone {
                if removed.iter().any(|r| rel.starts_with(&format!("{r}/"))) {
                    continue;
                }
                if self.mirror_deletes {
                    match self.api.delete_folder(&rid).await {
                        Ok(()) => {}
                        Err(e) if e.is_not_found() => {}
                        Err(e) => {
                            report.errors.push(FileError { path: rel.clone(), message: e.to_string() });
                            continue;
                        }
                    }
                }
                self.state.remove_dir_tree(&bid, &rel)?;
                removed.push(rel);
            }
        }
        Ok(report)
    }

    /// The backup's own folder on the server, e.g. Computers/Laptop/Documents.
    pub(crate) async fn ensure_backup_root(&self, backup: &mut Backup) -> Result<String, PassError> {
        if let Some(id) = &backup.remote_folder_id {
            match self.api.get_folder(id).await {
                Ok(_) => {
                    self.state.put_dir(&backup.id, "", id)?;
                    return Ok(id.clone());
                }
                Err(e) if e.is_not_found() => {
                    // Deleted on the server: start again, re-upload everything.
                    self.state.forget_backup(&backup.id)?;
                    backup.remote_folder_id = None;
                }
                Err(e) => return Err(e.into()),
            }
        }
        let base = backup_display_name(&backup.local_path);
        let existing = self.api.get_folder(self.device_folder_id).await?;
        for n in 1..=50 {
            let name = if n == 1 { base.clone() } else { format!("{base} ({n})") };
            if let Some(f) = existing.subfolders.iter().find(|f| f.name == name) {
                // Same name already there. If no other backup on this
                // computer uses it, it's ours from before (e.g. the app was
                // reinstalled): adopt it, and identical files get matched by
                // content hash instead of uploaded again.
                if !self.claimed_roots.contains(&f.id) {
                    backup.remote_folder_id = Some(f.id.clone());
                    self.state.put_dir(&backup.id, "", &f.id)?;
                    return Ok(f.id.clone());
                }
                continue;
            }
            match self.api.create_folder(&name, self.device_folder_id).await {
                Ok(f) => {
                    backup.remote_folder_id = Some(f.id.clone());
                    self.state.put_dir(&backup.id, "", &f.id)?;
                    return Ok(f.id);
                }
                Err(e) if e.is_conflict() => continue,
                Err(e) => return Err(e.into()),
            }
        }
        Err(PassError::Other("couldn't name the backup folder".into()))
    }

    /// Remote folder for a local directory, creating the chain as needed.
    pub(crate) async fn ensure_dir(&self, bid: &str, root_id: &str, rel_dir: &str) -> Result<String, PassError> {
        if rel_dir.is_empty() {
            return Ok(root_id.to_string());
        }
        if let Some(id) = self.state.dir(bid, rel_dir)? {
            return Ok(id);
        }
        let parent = Box::pin(self.ensure_dir(bid, root_id, parent_rel(rel_dir))).await?;
        let name = file_name(rel_dir);
        let id = match self.api.create_folder(name, &parent).await {
            Ok(f) => f.id,
            Err(e) if e.is_conflict() => self
                .api
                .get_folder(&parent)
                .await?
                .subfolders
                .into_iter()
                .find(|f| f.name == name)
                .map(|f| f.id)
                .ok_or_else(|| PassError::Other(format!("folder {rel_dir} exists but can't be found")))?,
            Err(e) if e.is_not_found() => {
                // The parent was deleted on the server: forget it and rebuild.
                self.state.remove_dir_tree(bid, parent_rel(rel_dir))?;
                return Err(PassError::Other(format!("{rel_dir}: folder was removed on the server, will recreate next pass")));
            }
            Err(e) => return Err(e.into()),
        };
        self.state.put_dir(bid, rel_dir, &id)?;
        Ok(id)
    }

    pub(crate) fn record(&self, bid: &str, f: &LocalFile, sha: &str, rf: &RemoteFile) -> Result<(), PassError> {
        // If the file changed while uploading, don't vouch for it: the next
        // pass sees a different size/mtime and uploads the newer version.
        let still_same = std::fs::metadata(&f.abs).map(|m| m.len() == f.size && mtime_ns(&m) == f.mtime_ns).unwrap_or(false);
        if !still_same {
            return Ok(());
        }
        self.state.put_file(
            bid,
            &FileEntry {
                rel_path: f.rel.clone(),
                size: f.size,
                mtime_ns: f.mtime_ns,
                sha256: sha.to_string(),
                remote_id: rf.id.clone(),
                remote_version: rf.version,
            },
        )?;
        Ok(())
    }

    async fn upload_new(&self, bid: &str, root_id: &str, f: &LocalFile, sha: &str) -> Result<RemoteFile, PassError> {
        let dir_rel = parent_rel(&f.rel);
        let name = file_name(&f.rel);
        let mut dir = self.ensure_dir(bid, root_id, dir_rel).await?;
        for attempt in 0..2 {
            match self.api.upload(UploadTarget::New { folder_id: &dir, name }, &f.abs, f.size, sha).await {
                Ok(rf) => return Ok(rf),
                Err(e) if e.is_conflict() => {
                    // Already on the server (e.g. reinstalled app, lost local
                    // state): adopt it if identical, else replace it.
                    let listing = self.api.get_folder(&dir).await?;
                    let existing = listing
                        .files
                        .into_iter()
                        .find(|x| x.name == name)
                        .ok_or_else(|| PassError::Other("name taken on the server by something that isn't a file".into()))?;
                    if existing.content_hash.as_deref() == Some(sha) && existing.size_bytes == f.size {
                        return Ok(existing);
                    }
                    return Ok(self
                        .api
                        .upload(UploadTarget::Replace { file_id: &existing.id, if_version: existing.version }, &f.abs, f.size, sha)
                        .await?);
                }
                Err(e) if e.is_not_found() && attempt == 0 => {
                    // Folder vanished on the server: rebuild it once.
                    self.state.remove_dir_tree(bid, dir_rel)?;
                    dir = self.ensure_dir(bid, root_id, dir_rel).await?;
                }
                Err(e) => return Err(e.into()),
            }
        }
        Err(PassError::Other("upload failed".into()))
    }

    async fn replace(&self, bid: &str, root_id: &str, f: &LocalFile, k: &FileEntry, sha: &str) -> Result<RemoteFile, PassError> {
        match self.api.upload(UploadTarget::Replace { file_id: &k.remote_id, if_version: k.remote_version }, &f.abs, f.size, sha).await {
            Ok(rf) => Ok(rf),
            Err(e) if e.is_version_conflict() || e.is_not_found() => {
                // Someone changed it on the server. This is a backup, so the
                // computer's copy wins the name, but if the *contents* were
                // changed elsewhere (another computer syncing this folder two
                // way), that edit is kept as a conflicted copy rather than
                // silently overwritten. A rename or move on the web only
                // changes metadata, so then we just replace the current
                // version. If it's gone (deleted, or in the Bin), upload fresh.
                let dir = self.ensure_dir(bid, root_id, parent_rel(&f.rel)).await?;
                let listing = self.api.get_folder(&dir).await.ok();
                let current = listing.as_ref().and_then(|l| l.files.iter().find(|x| x.id == k.remote_id).cloned());
                match current {
                    Some(cur) if cur.content_hash.as_deref().is_some_and(|h| h != k.sha256) => {
                        let taken: HashSet<String> = listing.map(|l| l.files.into_iter().map(|x| x.name).collect()).unwrap_or_default();
                        let keep_as = conflict_name(&cur.name, None, |n| taken.contains(n));
                        self.api.move_file(&cur.id, Some(&keep_as), None).await?;
                        self.state.remove_file(bid, &k.rel_path)?;
                        self.upload_new(bid, root_id, f, sha).await
                    }
                    Some(cur) => Ok(self
                        .api
                        .upload(UploadTarget::Replace { file_id: &cur.id, if_version: cur.version }, &f.abs, f.size, sha)
                        .await?),
                    None => {
                        self.state.remove_file(bid, &k.rel_path)?;
                        self.upload_new(bid, root_id, f, sha).await
                    }
                }
            }
            Err(e) => Err(e.into()),
        }
    }

    async fn try_move(&self, bid: &str, root_id: &str, old: &FileEntry, f: &LocalFile) -> Result<Option<RemoteFile>, PassError> {
        let new_dir = self.ensure_dir(bid, root_id, parent_rel(&f.rel)).await?;
        let old_dir = self.ensure_dir(bid, root_id, parent_rel(&old.rel_path)).await?;
        let new_name = file_name(&f.rel);
        let name = (new_name != file_name(&old.rel_path)).then_some(new_name);
        let folder = (new_dir != old_dir).then_some(new_dir.as_str());
        match self.api.move_file(&old.remote_id, name, folder).await {
            Ok(rf) => Ok(Some(rf)),
            // Gone on the server, or the new name is taken: fall back to a normal upload.
            Err(e) if e.is_not_found() || e.is_conflict() => Ok(None),
            Err(e) => Err(e.into()),
        }
    }
}

/// `notes.md` -> `notes (conflicted copy, Work Laptop, 2026-12-17).md`,
/// numbered if that's taken too. Without a device name (we don't always
/// know who made an edit): `notes (conflicted copy, 2026-12-17).md`.
pub(crate) fn conflict_name(name: &str, device: Option<&str>, taken: impl Fn(&str) -> bool) -> String {
    let (stem, ext) = match name.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() => (s, format!(".{e}")),
        _ => (name, String::new()),
    };
    let date = today_utc();
    let label = match device {
        Some(d) if !d.trim().is_empty() => format!("conflicted copy, {}, {date}", d.trim()),
        _ => format!("conflicted copy, {date}"),
    };
    for n in 1..1000 {
        let candidate = if n == 1 { format!("{stem} ({label}){ext}") } else { format!("{stem} ({label} {n}){ext}") };
        if !taken(&candidate) {
            return candidate;
        }
    }
    format!("{stem} ({label} {}){ext}", uuid::Uuid::new_v4().simple())
}

/// YYYY-MM-DD (UTC), without pulling in a date library.
pub(crate) fn today_utc() -> String {
    let days = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() / 86_400).unwrap_or(0) as i64;
    // Howard Hinnant's civil_from_days.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn conflict_names() {
        let d = today_utc();
        assert_eq!(conflict_name("notes.md", Some("Laptop"), |_| false), format!("notes (conflicted copy, Laptop, {d}).md"));
        assert_eq!(conflict_name("Makefile", None, |_| false), format!("Makefile (conflicted copy, {d})"));
        assert_eq!(conflict_name(".bashrc", None, |_| false), format!(".bashrc (conflicted copy, {d})"));
        let first = format!("a (conflicted copy, X, {d}).txt");
        assert_eq!(conflict_name("a.txt", Some("X"), |n| n == first), format!("a (conflicted copy, X, {d} 2).txt"));
        assert_eq!(d.len(), 10);
    }
}
