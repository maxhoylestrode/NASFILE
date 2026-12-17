//! Two-way sync of one folder: changes on this computer go up, changes on
//! the drive come down.
//!
//! Every pass is a three-way comparison per file: the local copy, the
//! drive's copy, and the "base" (what both sides last agreed on, kept in
//! the state database). Only the side that moved away from the base has
//! changed, so nothing is guessed from timestamps.
//!
//! Rules, in the order they're applied:
//!   1. Folders/files renamed or moved on the drive are renamed here too
//!      (matched by server id, so a rename isn't a delete + re-download).
//!   2. Files renamed or moved here are renamed on the drive (matched by
//!      content, as in backup mode).
//!   3. Then per file:
//!      - changed on one side only -> copy it to the other side;
//!      - changed on both, differently -> keep both: the drive's version
//!        keeps the name, this computer's becomes
//!        `name (conflicted copy, <this computer>, <date>).ext`;
//!      - deleted on one side, untouched on the other -> delete it there
//!        (server deletes go to the Bin, local ones to the system Recycle
//!        Bin / Trash);
//!      - deleted on one side but edited on the other -> the edit wins and
//!        the file comes back.
//!   4. Folders created or removed on either side follow.
//!
//! Safety valves: a missing local folder, a missing drive folder, or
//! either side suddenly being completely empty stops the pass with
//! nothing changed. Downloads land in a hidden temp file next to the
//! target and are renamed into place only when complete and verified,
//! and only if the local file wasn't touched in the meantime.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::api::{ApiError, Client, RemoteFile, UploadTarget};
use crate::config::Backup;
use crate::filter::is_ignored;
use crate::state::{FileEntry, State};
use crate::sync::{
    conflict_name, file_name, mtime_ns, parent_rel, scan, sha256_file, Event, FileError, LocalFile, Pass, PassError, Report,
    EMPTY_FOLDER_GUARD, SETTLE_TIME,
};

/// What a pass learned that the engine wants afterwards.
#[derive(Debug, Default)]
pub struct Outcome {
    pub report: Report,
    /// Change-feed position the drive listing was taken at.
    pub cursor: i64,
    /// Every folder and file id inside the synced folder, so the change
    /// feed watcher can tell which changes concern us.
    pub ids: HashSet<String>,
}

pub struct TwoWay<'a> {
    pub api: &'a Client,
    pub state: &'a State,
    /// Used in conflicted-copy names.
    pub device_name: &'a str,
    /// Where deleted files go if the system trash isn't available.
    pub fallback_trash: &'a Path,
    pub on_event: &'a (dyn Fn(Event) + Send + Sync),
}

/// The drive's side, keyed by path relative to the synced folder.
struct RemoteTree {
    dirs: HashMap<String, String>,
    dir_rel: HashMap<String, String>,
    files: HashMap<String, RemoteFile>,
    file_rel: HashMap<String, String>,
    /// Every file id in the listing, including ones we can't store here.
    all_file_ids: HashSet<String>,
    all_ids: HashSet<String>,
}

/// Why a name from the drive can't be used on this computer, if it can't.
fn local_name_problem(name: &str) -> Option<&'static str> {
    if name.is_empty() || name == "." || name == ".." || name.contains('/') || name.contains('\0') {
        return Some("isn't a valid file name");
    }
    if cfg!(windows) {
        if name.chars().any(|c| matches!(c, '<' | '>' | ':' | '"' | '\\' | '|' | '?' | '*') || (c as u32) < 32) {
            return Some("has characters Windows doesn't allow in file names");
        }
        if name.ends_with('.') || name.ends_with(' ') {
            return Some("ends with a dot or space, which Windows doesn't allow");
        }
        let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
        let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            || ((stem.starts_with("COM") || stem.starts_with("LPT")) && stem.len() == 4 && stem.as_bytes()[3].is_ascii_digit());
        if reserved {
            return Some("is a reserved name on Windows");
        }
    }
    None
}

/// Windows and macOS treat `Report.pdf` and `report.pdf` as the same file.
fn fold_case(rel: &str) -> String {
    if cfg!(any(windows, target_os = "macos")) {
        rel.to_lowercase()
    } else {
        rel.to_string()
    }
}

fn build_remote_tree(root_id: &str, snap: &crate::api::Snapshot, errors: &mut Vec<FileError>) -> RemoteTree {
    let by_id: HashMap<&str, &crate::api::RemoteFolder> = snap.folders.iter().map(|f| (f.id.as_str(), f)).collect();
    let mut memo: HashMap<String, Option<String>> = HashMap::new();
    memo.insert(root_id.to_string(), Some(String::new()));

    fn rel_of(
        id: &str,
        by_id: &HashMap<&str, &crate::api::RemoteFolder>,
        memo: &mut HashMap<String, Option<String>>,
        depth: usize,
    ) -> Option<String> {
        if let Some(r) = memo.get(id) {
            return r.clone();
        }
        let f = by_id.get(id)?;
        let r = if depth > 256 || is_ignored(&f.name) || local_name_problem(&f.name).is_some() {
            None
        } else {
            f.parent_id.as_deref().and_then(|p| rel_of(p, by_id, memo, depth + 1)).map(|p| if p.is_empty() { f.name.clone() } else { format!("{p}/{}", f.name) })
        };
        memo.insert(id.to_string(), r.clone());
        r
    }

    let mut t = RemoteTree {
        dirs: HashMap::new(),
        dir_rel: HashMap::new(),
        files: HashMap::new(),
        file_rel: HashMap::new(),
        all_file_ids: HashSet::new(),
        all_ids: HashSet::new(),
    };
    let mut seen_fold: HashMap<String, String> = HashMap::new();
    let mut folders: Vec<&crate::api::RemoteFolder> = snap.folders.iter().collect();
    folders.sort_by(|a, b| a.id.cmp(&b.id));
    for f in folders {
        t.all_ids.insert(f.id.clone());
        match rel_of(&f.id, &by_id, &mut memo, 0) {
            Some(rel) if rel.is_empty() => {}
            Some(rel) => {
                if let Some(other) = seen_fold.insert(fold_case(&rel), rel.clone()) {
                    errors.push(FileError { path: rel.clone(), message: format!("skipped: same name as {other} on this computer (names here ignore upper/lower case)") });
                    seen_fold.insert(fold_case(&rel), other);
                    continue;
                }
                t.dir_rel.insert(f.id.clone(), rel.clone());
                t.dirs.insert(rel, f.id.clone());
            }
            None => {
                if let Some(problem) = local_name_problem(&f.name).filter(|_| !is_ignored(&f.name)) {
                    errors.push(FileError { path: f.name.clone(), message: format!("folder skipped: the name {problem}") });
                }
            }
        }
    }
    let mut files: Vec<&RemoteFile> = snap.files.iter().collect();
    files.sort_by(|a, b| a.id.cmp(&b.id));
    for f in files {
        t.all_ids.insert(f.id.clone());
        t.all_file_ids.insert(f.id.clone());
        let Some(dir) = memo.get(&f.folder_id).cloned().flatten() else { continue };
        if is_ignored(&f.name) {
            continue;
        }
        let rel = if dir.is_empty() { f.name.clone() } else { format!("{dir}/{}", f.name) };
        if let Some(problem) = local_name_problem(&f.name) {
            errors.push(FileError { path: rel, message: format!("skipped: the name {problem}") });
            continue;
        }
        if let Some(other) = seen_fold.insert(fold_case(&rel), rel.clone()) {
            errors.push(FileError { path: rel.clone(), message: format!("skipped: same name as {other} on this computer (names here ignore upper/lower case)") });
            seen_fold.insert(fold_case(&rel), other);
            continue;
        }
        t.file_rel.insert(f.id.clone(), rel.clone());
        t.files.insert(rel, f.clone());
    }
    t
}

fn now_ns() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos() as i64).unwrap_or(0)
}

fn is_stop(e: &PassError) -> bool {
    matches!(e, PassError::SignedOut | PassError::Offline(_))
}

impl TwoWay<'_> {
    fn pass(&self) -> Pass<'_> {
        Pass {
            api: self.api,
            state: self.state,
            device_folder_id: "",
            mirror_deletes: true,
            claimed_roots: &[],
            on_event: self.on_event,
        }
    }

    pub async fn run(&self, backup: &Backup, root_id: &str) -> Result<Outcome, PassError> {
        let bid = backup.id.as_str();
        let root = backup.local_path.as_path();
        (self.on_event)(Event::Scanning { backup_id: bid.to_string() });

        if !root.is_dir() {
            return Err(PassError::LocalMissing(root.to_path_buf()));
        }
        let snap = match self.api.snapshot(root_id).await {
            Ok(s) => s,
            Err(e) if e.is_not_found() => return Err(PassError::RemoteMissing),
            Err(e) => return Err(e.into()),
        };
        let mut report = Report::default();
        let mut tree = build_remote_tree(root_id, &snap, &mut report.errors);
        let mut outcome = Outcome { cursor: snap.cursor, ids: tree.all_ids.clone(), ..Default::default() };

        let base_count = self.state.files(bid)?.len();
        let (local, local_dirs, scan_errors) = self.scan(root).await?;
        report.errors.extend(scan_errors);

        // Safety valves: one side suddenly empty while we know of plenty
        // of files is far more likely an unplugged drive, a failed mount
        // or a mistake than a real "delete everything".
        if base_count >= EMPTY_FOLDER_GUARD && local.is_empty() && local_dirs.is_empty() {
            report.warning = Some(format!(
                "{} looks empty but {base_count} files were synced. Nothing was changed on either side, in case the folder or drive isn't available right now.",
                root.display()
            ));
            outcome.report = report;
            return Ok(outcome);
        }
        if base_count >= EMPTY_FOLDER_GUARD && tree.files.is_empty() && tree.dirs.is_empty() {
            report.warning = Some(format!(
                "The folder on the drive is empty but {base_count} files were synced. Nothing was deleted here; if you meant to empty it, delete the files on this computer too."
            ));
            outcome.report = report;
            return Ok(outcome);
        }

        // 1. Folders renamed/moved on the drive.
        let base_dirs_before: HashMap<String, String> = self.state.dirs(bid)?.into_iter().filter(|(r, _)| !r.is_empty()).collect();
        if self.apply_remote_folder_moves(bid, root, &tree, &base_dirs_before)? {
            // Paths changed under us: look again.
            let (l, d, e) = self.scan(root).await?;
            report.errors.extend(e);
            return self.finish(bid, root, root_id, &mut tree, l, d, report, outcome).await;
        }
        self.finish(bid, root, root_id, &mut tree, local, local_dirs, report, outcome).await
    }

    async fn scan(&self, root: &Path) -> Result<(Vec<LocalFile>, HashSet<String>, Vec<FileError>), PassError> {
        let root = root.to_path_buf();
        tokio::task::spawn_blocking(move || scan(&root)).await.map_err(|e| PassError::Other(e.to_string()))
    }

    #[allow(clippy::too_many_arguments)]
    async fn finish(
        &self,
        bid: &str,
        root: &Path,
        root_id: &str,
        tree: &mut RemoteTree,
        local: Vec<LocalFile>,
        local_dirs: HashSet<String>,
        mut report: Report,
        mut outcome: Outcome,
    ) -> Result<Outcome, PassError> {
        // Decisions about folders use what we knew *before* this pass
        // (after renames were applied); the stored folder map is then
        // replaced by the drive's own listing so new uploads land in the
        // right place.
        let base_dirs: HashMap<String, String> = self.state.dirs(bid)?.into_iter().filter(|(r, _)| !r.is_empty()).collect();
        let mut dirs_now: Vec<(String, String)> = tree.dirs.iter().map(|(r, id)| (r.clone(), id.clone())).collect();
        dirs_now.push((String::new(), root_id.to_string()));
        self.state.set_dirs(bid, &dirs_now)?;

        let now = now_ns();
        let mut local: HashMap<String, LocalFile> = local.into_iter().map(|f| (f.rel.clone(), f)).collect();
        // Recently modified = maybe still being written, so leave it for a
        // later pass. Except files exactly as we last recorded them (e.g.
        // ones we just downloaded): nobody's writing those.
        let recorded: HashMap<String, (u64, i64)> =
            self.state.files(bid)?.into_iter().map(|e| (e.rel_path, (e.size, e.mtime_ns))).collect();
        let busy: HashSet<String> = local
            .values()
            .filter(|f| now - f.mtime_ns < SETTLE_TIME.as_nanos() as i64)
            .filter(|f| recorded.get(&f.rel) != Some(&(f.size, f.mtime_ns)))
            .map(|f| f.rel.clone())
            .collect();
        let mut hashes: HashMap<String, String> = HashMap::new();

        // 2. Files renamed/moved on the drive.
        self.apply_remote_file_moves(bid, root, tree, &mut local, &busy, &mut report)?;

        // 3. Files renamed/moved here.
        if let Err(e) = self.apply_local_moves(bid, root_id, tree, &local, &busy, &mut hashes, &mut report).await {
            if is_stop(&e) {
                return Err(e);
            }
            report.errors.push(FileError { path: String::new(), message: e.to_string() });
        }

        // 4. Per file.
        let base: HashMap<String, FileEntry> = self.state.files(bid)?.into_iter().map(|e| (e.rel_path.clone(), e)).collect();
        let mut paths: Vec<String> = base.keys().chain(tree.files.keys()).chain(local.keys()).cloned().collect::<HashSet<_>>().into_iter().collect();
        paths.sort();
        let total = paths.len() as u64;
        // A file that vanished here might have just been moved to a path
        // whose copy is still "busy" (too fresh to fingerprint). Deleting it
        // on the drive now would turn a move into delete + re-upload, and
        // briefly delete it on other computers, so wait for the next pass.
        let busy_sizes: HashSet<u64> = busy.iter().filter_map(|r| local.get(r)).map(|f| f.size).collect();
        for (i, rel) in paths.iter().enumerate() {
            if busy.contains(rel) {
                report.busy += 1;
                continue;
            }
            if !local.contains_key(rel) && base.get(rel).is_some_and(|b| busy_sizes.contains(&b.size)) && tree.files.contains_key(rel) {
                report.busy += 1;
                continue;
            }
            let res = self
                .reconcile(bid, root, root_id, rel, local.get(rel), base.get(rel), tree, &mut hashes, &mut report, i as u64 + 1, total)
                .await;
            match res {
                Ok(()) => {}
                Err(e) if is_stop(&e) => return Err(e),
                Err(e) => report.errors.push(FileError { path: rel.clone(), message: e.to_string() }),
            }
        }

        // 5. Folders.
        if let Err(e) = self.reconcile_dirs(bid, root, root_id, tree, &base_dirs, &local_dirs, &mut report).await {
            if is_stop(&e) {
                return Err(e);
            }
            report.errors.push(FileError { path: String::new(), message: e.to_string() });
        }

        outcome.report = report;
        Ok(outcome)
    }

    // ---- 1. remote folder moves --------------------------------------------

    /// Returns true if anything was renamed on disk.
    fn apply_remote_folder_moves(&self, bid: &str, root: &Path, tree: &RemoteTree, base_dirs: &HashMap<String, String>) -> Result<bool, PassError> {
        let mut moved_any = false;
        let mut done: HashSet<String> = HashSet::new();
        // One at a time, outermost first: moving a parent re-keys its
        // children, so re-read after each move.
        for _ in 0..base_dirs.len() {
            let current: Vec<(String, String)> = self.state.dirs(bid)?.into_iter().filter(|(r, _)| !r.is_empty()).collect();
            let mut candidates: Vec<(String, String, String)> = current
                .into_iter()
                .filter(|(_, id)| !done.contains(id))
                .filter_map(|(rel, id)| tree.dir_rel.get(&id).filter(|new| **new != rel).map(|new| (rel, new.clone(), id)))
                .collect();
            candidates.sort_by_key(|(rel, _, _)| rel.matches('/').count());
            let Some((from, to, id)) = candidates.into_iter().next() else { break };
            done.insert(id);
            let src = root.join(&from);
            let dst = root.join(&to);
            if src.is_dir() && !dst.exists() {
                if let Some(p) = dst.parent() {
                    std::fs::create_dir_all(p).map_err(|e| PassError::Other(format!("{to}: {e}")))?;
                }
                std::fs::rename(&src, &dst).map_err(|e| PassError::Other(format!("can't rename {from} to {to}: {e}")))?;
                self.state.rename_tree(bid, &from, &to)?;
                moved_any = true;
            } else if !src.exists() {
                // Deleted here, renamed there: follow the rename in our
                // records; the files then count as deleted here.
                self.state.rename_tree(bid, &from, &to)?;
            }
            // Otherwise something's already at the new path: leave it to
            // the per-file rules.
        }
        Ok(moved_any)
    }

    // ---- 2. remote file moves ------------------------------------------------

    fn apply_remote_file_moves(
        &self,
        bid: &str,
        root: &Path,
        tree: &RemoteTree,
        local: &mut HashMap<String, LocalFile>,
        busy: &HashSet<String>,
        report: &mut Report,
    ) -> Result<(), PassError> {
        let base: Vec<FileEntry> = self.state.files(bid)?;
        let base_paths: HashSet<String> = base.iter().map(|e| e.rel_path.clone()).collect();
        for b in base {
            let Some(to) = tree.file_rel.get(&b.remote_id) else { continue };
            if *to == b.rel_path || base_paths.contains(to) || busy.contains(&b.rel_path) {
                continue;
            }
            match local.get(&b.rel_path).cloned() {
                Some(lf) if !local.contains_key(to) && !root.join(to).exists() => {
                    let dst = root.join(to);
                    let r = dst.parent().map(std::fs::create_dir_all).transpose().and_then(|_| std::fs::rename(&lf.abs, &dst));
                    if let Err(e) = r {
                        report.errors.push(FileError { path: b.rel_path.clone(), message: format!("can't rename to {to}: {e}") });
                        continue;
                    }
                    self.state.remove_file(bid, &b.rel_path)?;
                    self.state.put_file(bid, &FileEntry { rel_path: to.clone(), ..b.clone() })?;
                    local.remove(&b.rel_path);
                    local.insert(to.clone(), LocalFile { rel: to.clone(), abs: dst, ..lf });
                    report.moved += 1;
                }
                None => {
                    // Gone here, moved there: follow the move in our records.
                    self.state.remove_file(bid, &b.rel_path)?;
                    self.state.put_file(bid, &FileEntry { rel_path: to.clone(), ..b.clone() })?;
                }
                _ => {}
            }
        }
        Ok(())
    }

    // ---- 3. local moves --------------------------------------------------------

    #[allow(clippy::too_many_arguments)]
    async fn apply_local_moves(
        &self,
        bid: &str,
        root_id: &str,
        tree: &mut RemoteTree,
        local: &HashMap<String, LocalFile>,
        busy: &HashSet<String>,
        hashes: &mut HashMap<String, String>,
        report: &mut Report,
    ) -> Result<(), PassError> {
        let base: HashMap<String, FileEntry> = self.state.files(bid)?.into_iter().map(|e| (e.rel_path.clone(), e)).collect();
        // Files that vanished here but are untouched on the drive...
        let mut gone: Vec<&FileEntry> = base
            .values()
            .filter(|b| !local.contains_key(&b.rel_path))
            .filter(|b| tree.files.get(&b.rel_path).is_some_and(|r| r.id == b.remote_id && r.version == b.remote_version))
            .collect();
        if gone.is_empty() {
            return Ok(());
        }
        gone.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));
        let gone: Vec<FileEntry> = gone.into_iter().cloned().collect();
        // ...and new files here that aren't on the drive at that path.
        let mut fresh: Vec<&LocalFile> = local
            .values()
            .filter(|f| !base.contains_key(&f.rel) && !tree.files.contains_key(&f.rel) && !busy.contains(&f.rel))
            .filter(|f| gone.iter().any(|g| g.size == f.size))
            .collect();
        fresh.sort_by(|a, b| a.rel.cmp(&b.rel));
        let mut claimed: HashSet<String> = HashSet::new();
        for f in fresh {
            let sha = match self.hash(f, hashes).await {
                Ok(h) => h,
                Err(e) => {
                    report.errors.push(FileError { path: f.rel.clone(), message: e.to_string() });
                    continue;
                }
            };
            let Some(old) = gone.iter().find(|g| g.sha256 == sha && g.size == f.size && !claimed.contains(&g.rel_path)) else { continue };
            let p = self.pass();
            let new_dir = p.ensure_dir(bid, root_id, parent_rel(&f.rel)).await?;
            let old_dir = p.ensure_dir(bid, root_id, parent_rel(&old.rel_path)).await?;
            let new_name = file_name(&f.rel);
            let name = (new_name != file_name(&old.rel_path)).then_some(new_name);
            let folder = (new_dir != old_dir).then_some(new_dir.as_str());
            match self.api.move_file(&old.remote_id, name, folder).await {
                Ok(rf) => {
                    claimed.insert(old.rel_path.clone());
                    // Keep our picture of the drive current for the rest of the pass.
                    tree.files.remove(&old.rel_path);
                    tree.file_rel.insert(rf.id.clone(), f.rel.clone());
                    tree.files.insert(f.rel.clone(), rf.clone());
                    self.state.remove_file(bid, &old.rel_path)?;
                    self.state.put_file(
                        bid,
                        &FileEntry { rel_path: f.rel.clone(), size: f.size, mtime_ns: f.mtime_ns, sha256: sha, remote_id: rf.id, remote_version: rf.version },
                    )?;
                    report.moved += 1;
                }
                Err(e) if e.is_not_found() || e.is_conflict() => {}
                Err(e) => return Err(e.into()),
            }
        }
        Ok(())
    }

    // ---- 4. one file -----------------------------------------------------------

    #[allow(clippy::too_many_arguments)]
    async fn reconcile(
        &self,
        bid: &str,
        root: &Path,
        root_id: &str,
        rel: &str,
        l: Option<&LocalFile>,
        b: Option<&FileEntry>,
        tree: &RemoteTree,
        hashes: &mut HashMap<String, String>,
        report: &mut Report,
        index: u64,
        total: u64,
    ) -> Result<(), PassError> {
        let r = tree.files.get(rel);
        match (l, b, r) {
            (None, None, None) => Ok(()),

            // New on the drive.
            (None, None, Some(r)) => {
                self.download(bid, root, rel, r, None, report, index, total).await?;
                report.downloaded += 1;
                Ok(())
            }

            // New here.
            (Some(l), None, None) => {
                let sha = self.hash(l, hashes).await?;
                self.progress_up(bid, l, index, total);
                let rf = self.upload_new(bid, root_id, l, &sha).await?;
                self.pass().record(bid, l, &sha, &rf)?;
                report.uploaded += 1;
                report.bytes_uploaded += l.size;
                Ok(())
            }

            // New on both sides at the same path.
            (Some(l), None, Some(r)) => {
                let sha = self.hash(l, hashes).await?;
                if r.content_hash.as_deref() == Some(sha.as_str()) {
                    self.state.put_file(bid, &entry(l, &sha, r))?;
                    report.unchanged += 1;
                    return Ok(());
                }
                if r.content_hash.is_none() && r.size_bytes == l.size {
                    // The drive doesn't know this file's fingerprint (it was
                    // uploaded from the browser): fetch it and compare.
                    let (tmp, got, _) = self.fetch(root, rel, r).await?;
                    if got == sha {
                        let _ = std::fs::remove_file(&tmp);
                        self.state.put_file(bid, &entry(l, &sha, r))?;
                        report.unchanged += 1;
                        return Ok(());
                    }
                    self.keep_both(bid, root, root_id, rel, l, &sha, r, tree, Some(tmp), report, index, total).await
                } else {
                    self.keep_both(bid, root, root_id, rel, l, &sha, r, tree, None, report, index, total).await
                }
            }

            // We knew it; it's gone from both sides.
            (None, Some(_), None) => {
                self.state.remove_file(bid, rel)?;
                Ok(())
            }

            // Deleted here.
            (None, Some(b), Some(r)) => {
                if remote_changed(b, r) {
                    // ...but edited on the drive: the edit wins, bring it back.
                    self.state.remove_file(bid, rel)?;
                    self.download(bid, root, rel, r, None, report, index, total).await?;
                    report.downloaded += 1;
                    return Ok(());
                }
                match self.api.delete_file(&r.id).await {
                    Ok(()) => report.deleted += 1,
                    Err(e) if e.is_not_found() => {}
                    Err(e) => return Err(e.into()),
                }
                self.state.remove_file(bid, rel)?;
                Ok(())
            }

            // Deleted (or moved out of this folder) on the drive.
            (Some(l), Some(b), None) => {
                if tree.all_file_ids.contains(&b.remote_id) {
                    // Still there, just under a name we can't use here.
                    return Ok(());
                }
                if self.local_changed(l, b, hashes).await? {
                    // ...but edited here: keep the edit, upload it again.
                    let sha = self.hash(l, hashes).await?;
                    self.state.remove_file(bid, rel)?;
                    self.progress_up(bid, l, index, total);
                    let rf = self.upload_new(bid, root_id, l, &sha).await?;
                    self.pass().record(bid, l, &sha, &rf)?;
                    report.uploaded += 1;
                    report.bytes_uploaded += l.size;
                    return Ok(());
                }
                self.remove_local(root, rel)?;
                self.state.remove_file(bid, rel)?;
                report.removed_here += 1;
                Ok(())
            }

            // On both sides and known.
            (Some(l), Some(b), Some(r)) => {
                let here = self.local_changed(l, b, hashes).await?;
                let there = remote_changed(b, r);
                match (here, there) {
                    (false, false) => {
                        if r.version != b.remote_version || l.mtime_ns != b.mtime_ns {
                            // Metadata only (touched, renamed back, etc.).
                            self.state.put_file(bid, &FileEntry { mtime_ns: l.mtime_ns, remote_version: r.version, ..b.clone() })?;
                        }
                        report.unchanged += 1;
                        Ok(())
                    }
                    (true, false) => {
                        let sha = self.hash(l, hashes).await?;
                        self.progress_up(bid, l, index, total);
                        let rf = self
                            .api
                            .upload(UploadTarget::Replace { file_id: &r.id, if_version: r.version }, &l.abs, l.size, &sha)
                            .await
                            .map_err(|e| retry_later(e, "changed on the drive while uploading; will sort it out on the next pass"))?;
                        self.pass().record(bid, l, &sha, &rf)?;
                        report.updated += 1;
                        report.bytes_uploaded += l.size;
                        Ok(())
                    }
                    (false, true) => {
                        self.download(bid, root, rel, r, Some(b), report, index, total).await?;
                        report.downloaded += 1;
                        Ok(())
                    }
                    (true, true) => {
                        let sha = self.hash(l, hashes).await?;
                        if r.content_hash.as_deref() == Some(sha.as_str()) {
                            // Same edit on both sides.
                            self.state.put_file(bid, &entry(l, &sha, r))?;
                            report.unchanged += 1;
                            return Ok(());
                        }
                        self.keep_both(bid, root, root_id, rel, l, &sha, r, tree, None, report, index, total).await
                    }
                }
            }
        }
    }

    /// Both sides have different content at `rel`: this computer's copy
    /// moves aside as a conflicted copy (and is uploaded as such), the
    /// drive's copy takes the name.
    #[allow(clippy::too_many_arguments)]
    async fn keep_both(
        &self,
        bid: &str,
        root: &Path,
        root_id: &str,
        rel: &str,
        l: &LocalFile,
        sha: &str,
        r: &RemoteFile,
        tree: &RemoteTree,
        fetched: Option<PathBuf>,
        report: &mut Report,
        index: u64,
        total: u64,
    ) -> Result<(), PassError> {
        let dir = parent_rel(rel);
        let siblings: HashSet<String> = std::fs::read_dir(l.abs.parent().unwrap_or(root))
            .map(|rd| rd.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().into_owned()).collect())
            .unwrap_or_default();
        let new_name = conflict_name(file_name(rel), Some(self.device_name), |n| {
            let candidate = if dir.is_empty() { n.to_string() } else { format!("{dir}/{n}") };
            siblings.iter().any(|s| fold_case(s) == fold_case(n)) || tree.files.contains_key(&candidate)
        });
        let new_rel = if dir.is_empty() { new_name.clone() } else { format!("{dir}/{new_name}") };
        let new_abs = root.join(&new_rel);

        // Fetch first, so a failed download leaves everything as it was.
        let (tmp, got_sha, got_size) = match fetched {
            Some(tmp) => {
                let size = std::fs::metadata(&tmp).map(|m| m.len()).unwrap_or(0);
                let sha = sha256_file(&tmp).map_err(|e| PassError::Other(e.to_string()))?;
                (tmp, sha, size)
            }
            None => {
                (self.on_event)(Event::Downloading { backup_id: bid.into(), path: rel.into(), size: r.size_bytes, index, total });
                self.fetch(root, rel, r).await?
            }
        };
        // The local copy must still be the one we looked at.
        if !unchanged_since(&l.abs, l.size, l.mtime_ns) {
            let _ = std::fs::remove_file(&tmp);
            return Err(PassError::Other("changed while syncing; will try again".into()));
        }
        if let Err(e) = std::fs::rename(&l.abs, &new_abs) {
            let _ = std::fs::remove_file(&tmp);
            return Err(PassError::Other(format!("can't keep your copy as {new_name}: {e}")));
        }
        if let Err(e) = std::fs::rename(&tmp, &l.abs) {
            // Put things back.
            let _ = std::fs::rename(&new_abs, &l.abs);
            let _ = std::fs::remove_file(&tmp);
            return Err(PassError::Other(format!("can't save the drive's copy: {e}")));
        }
        report.conflicts += 1;
        report.downloaded += 1;
        report.bytes_downloaded += got_size;
        let m = std::fs::metadata(&l.abs).map_err(|e| PassError::Other(e.to_string()))?;
        self.state.put_file(
            bid,
            &FileEntry { rel_path: rel.into(), size: m.len(), mtime_ns: mtime_ns(&m), sha256: got_sha, remote_id: r.id.clone(), remote_version: r.version },
        )?;

        // Our copy goes up under its new name (if that fails, it's simply
        // a new local file next pass).
        let moved = LocalFile { rel: new_rel.clone(), abs: new_abs, size: l.size, mtime_ns: l.mtime_ns };
        let moved = match std::fs::metadata(&moved.abs) {
            Ok(m) => LocalFile { mtime_ns: mtime_ns(&m), ..moved },
            Err(_) => moved,
        };
        self.progress_up(bid, &moved, index, total);
        if let Ok(rf) = self.upload_new(bid, root_id, &moved, sha).await {
            self.pass().record(bid, &moved, sha, &rf)?;
            report.uploaded += 1;
            report.bytes_uploaded += moved.size;
        }
        Ok(())
    }

    // ---- 5. folders -------------------------------------------------------------

    #[allow(clippy::too_many_arguments)]
    async fn reconcile_dirs(
        &self,
        bid: &str,
        root: &Path,
        root_id: &str,
        tree: &RemoteTree,
        base_dirs: &HashMap<String, String>,
        local_dirs_at_start: &HashSet<String>,
        report: &mut Report,
    ) -> Result<(), PassError> {
        let p = self.pass();
        let mut remote_dirs: Vec<(&String, &String)> = tree.dirs.iter().collect();
        remote_dirs.sort_by_key(|(rel, _)| rel.matches('/').count());

        // On the drive, not here.
        let mut removed: Vec<String> = Vec::new();
        for (rel, id) in remote_dirs {
            if root.join(rel).is_dir() || removed.iter().any(|r| rel.starts_with(&format!("{r}/"))) {
                continue;
            }
            let known = base_dirs.get(rel).is_some_and(|b| b == id);
            let prefix = format!("{rel}/");
            let still_tracked = self.state.files(bid)?.iter().any(|f| f.rel_path.starts_with(&prefix));
            if known && !local_dirs_at_start.contains(rel) && still_tracked {
                // Files inside were held back this pass (see above).
                continue;
            }
            if known && !local_dirs_at_start.contains(rel) {
                // Deleted here. Anything inside that was new or edited on the
                // drive was downloaded above (which recreated the folder), so
                // if it's still missing, it really is unwanted.
                match self.api.delete_folder(id).await {
                    Ok(()) => {}
                    Err(e) if e.is_not_found() => {}
                    Err(e) => return Err(e.into()),
                }
                self.state.remove_dir_tree(bid, rel)?;
                removed.push(rel.clone());
                report.deleted += 1;
            } else {
                std::fs::create_dir_all(root.join(rel)).map_err(|e| PassError::Other(format!("{rel}: {e}")))?;
            }
        }

        // Here, not on the drive.
        let mut here: Vec<String> = {
            let root = root.to_path_buf();
            tokio::task::spawn_blocking(move || scan(&root).1).await.map_err(|e| PassError::Other(e.to_string()))?.into_iter().collect()
        };
        here.sort_by_key(|rel| rel.matches('/').count());
        let mut trashed: Vec<String> = Vec::new();
        for rel in here {
            if tree.dirs.contains_key(&rel) || trashed.iter().any(|t| rel.starts_with(&format!("{t}/"))) {
                continue;
            }
            if base_dirs.contains_key(&rel) && !has_files(&root.join(&rel)) {
                // Deleted on the drive and nothing of ours left inside.
                self.remove_local(root, &rel)?;
                self.state.remove_dir_tree(bid, &rel)?;
                trashed.push(rel);
                report.removed_here += 1;
            } else {
                p.ensure_dir(bid, root_id, &rel).await?;
            }
        }
        Ok(())
    }

    // ---- helpers -------------------------------------------------------------------

    async fn hash(&self, l: &LocalFile, hashes: &mut HashMap<String, String>) -> Result<String, PassError> {
        if let Some(h) = hashes.get(&l.rel) {
            return Ok(h.clone());
        }
        let p = l.abs.clone();
        let h = tokio::task::spawn_blocking(move || sha256_file(&p))
            .await
            .map_err(|e| PassError::Other(e.to_string()))?
            .map_err(|e| PassError::Other(format!("can't read: {e}")))?;
        hashes.insert(l.rel.clone(), h.clone());
        Ok(h)
    }

    async fn local_changed(&self, l: &LocalFile, b: &FileEntry, hashes: &mut HashMap<String, String>) -> Result<bool, PassError> {
        if l.size == b.size && l.mtime_ns == b.mtime_ns {
            return Ok(false);
        }
        Ok(self.hash(l, hashes).await? != b.sha256)
    }

    fn progress_up(&self, bid: &str, l: &LocalFile, index: u64, total: u64) {
        (self.on_event)(Event::Uploading { backup_id: bid.into(), path: l.rel.clone(), size: l.size, index, total });
    }

    /// Uploads a file that's new to the drive. Unlike backup mode, a name
    /// clash is never resolved by overwriting: something appeared on the
    /// drive since we looked, and the next pass sorts it out.
    async fn upload_new(&self, bid: &str, root_id: &str, l: &LocalFile, sha: &str) -> Result<RemoteFile, PassError> {
        let dir = self.pass().ensure_dir(bid, root_id, parent_rel(&l.rel)).await?;
        self.api
            .upload(UploadTarget::New { folder_id: &dir, name: file_name(&l.rel) }, &l.abs, l.size, sha)
            .await
            .map_err(|e| retry_later(e, "a file with this name just appeared on the drive; will sort it out on the next pass"))
    }

    /// Downloads into a hidden temp file next to `rel`. Returns (temp
    /// path, sha256, size). Checks the fingerprint if the drive has one.
    async fn fetch(&self, root: &Path, rel: &str, r: &RemoteFile) -> Result<(PathBuf, String, u64), PassError> {
        let target = root.join(rel);
        let dir = target.parent().unwrap_or(root).to_path_buf();
        std::fs::create_dir_all(&dir).map_err(|e| PassError::Other(format!("can't create the folder: {e}")))?;
        let tmp = dir.join(format!(".racknas-tmp-{}", uuid::Uuid::new_v4().simple()));
        let res = self.api.download(&r.id, &tmp).await;
        let (sha, size) = match res {
            Ok(v) => v,
            Err(e) => {
                let _ = std::fs::remove_file(&tmp);
                return Err(e.into());
            }
        };
        if r.content_hash.as_deref().is_some_and(|h| h != sha) || size != r.size_bytes {
            let _ = std::fs::remove_file(&tmp);
            return Err(PassError::Other("download didn't match the drive's copy; will retry".into()));
        }
        Ok((tmp, sha, size))
    }

    /// Fetches `r` and puts it at `rel`, but only if the local file there
    /// is still what we expect (`expect` = the base it should match, or
    /// nothing at all).
    #[allow(clippy::too_many_arguments)]
    async fn download(
        &self,
        bid: &str,
        root: &Path,
        rel: &str,
        r: &RemoteFile,
        expect: Option<&FileEntry>,
        report: &mut Report,
        index: u64,
        total: u64,
    ) -> Result<(), PassError> {
        (self.on_event)(Event::Downloading { backup_id: bid.into(), path: rel.into(), size: r.size_bytes, index, total });
        let target = root.join(rel);
        let (tmp, sha, size) = self.fetch(root, rel, r).await?;
        let ok = match expect {
            Some(b) => unchanged_since(&target, b.size, b.mtime_ns),
            None => !target.exists(),
        };
        if !ok {
            let _ = std::fs::remove_file(&tmp);
            return Err(PassError::Other("changed here while downloading; will sort it out on the next pass".into()));
        }
        if let Err(e) = std::fs::rename(&tmp, &target) {
            let _ = std::fs::remove_file(&tmp);
            return Err(PassError::Other(format!("can't save: {e}")));
        }
        let m = std::fs::metadata(&target).map_err(|e| PassError::Other(e.to_string()))?;
        self.state.put_file(
            bid,
            &FileEntry { rel_path: rel.into(), size: m.len(), mtime_ns: mtime_ns(&m), sha256: sha, remote_id: r.id.clone(), remote_version: r.version },
        )?;
        report.bytes_downloaded += size;
        Ok(())
    }

    /// Removes a file or folder here because it was deleted on the drive:
    /// to the system Recycle Bin / Trash, or if there isn't one, to the
    /// app's own trash folder. Never a hard delete.
    fn remove_local(&self, root: &Path, rel: &str) -> Result<(), PassError> {
        let path = root.join(rel);
        if trash::delete(&path).is_ok() {
            return Ok(());
        }
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        let dest = self.fallback_trash.join(stamp.to_string()).join(rel);
        if let Some(p) = dest.parent() {
            std::fs::create_dir_all(p).map_err(|e| PassError::Other(format!("can't move {rel} to the trash: {e}")))?;
        }
        std::fs::rename(&path, &dest).map_err(|e| PassError::Other(format!("can't move {rel} to the trash: {e}")))
    }
}

fn entry(l: &LocalFile, sha: &str, r: &RemoteFile) -> FileEntry {
    FileEntry { rel_path: l.rel.clone(), size: l.size, mtime_ns: l.mtime_ns, sha256: sha.into(), remote_id: r.id.clone(), remote_version: r.version }
}

/// Did the drive's *contents* move away from the base? Either a different
/// file now sits at that path, or the fingerprint changed. The server only
/// accepts a content replacement together with its fingerprint, so a file
/// with no fingerprint (uploaded from the browser) still has its original
/// contents, and a new version of it is a rename or move.
fn remote_changed(b: &FileEntry, r: &RemoteFile) -> bool {
    r.id != b.remote_id || r.content_hash.as_deref().is_some_and(|h| h != b.sha256)
}

fn unchanged_since(path: &Path, size: u64, mtime: i64) -> bool {
    std::fs::metadata(path).map(|m| m.len() == size && mtime_ns(&m) == mtime).unwrap_or(false)
}

/// Any real (not ignored) file anywhere under `dir`?
fn has_files(dir: &Path) -> bool {
    walkdir::WalkDir::new(dir)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| e.depth() == 0 || e.file_name().to_str().map(|n| !is_ignored(n)).unwrap_or(false))
        .filter_map(|e| e.ok())
        .any(|e| e.file_type().is_file() || e.file_type().is_symlink())
}

fn retry_later(e: ApiError, msg: &str) -> PassError {
    if e.is_conflict() || e.is_version_conflict() || e.is_not_found() {
        PassError::Other(msg.into())
    } else {
        e.into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::{RemoteFolder, Snapshot};

    fn folder(id: &str, name: &str, parent: Option<&str>) -> RemoteFolder {
        RemoteFolder { id: id.into(), name: name.into(), parent_id: parent.map(Into::into), version: 1, device_id: None, is_root: false, system: None }
    }
    fn file(id: &str, name: &str, folder: &str) -> RemoteFile {
        RemoteFile { id: id.into(), name: name.into(), folder_id: folder.into(), size_bytes: 1, status: "complete".into(), version: 1, content_hash: None }
    }

    #[test]
    fn remote_tree_paths_and_skips() {
        let snap = Snapshot {
            cursor: 5,
            folders: vec![folder("root", "Docs", Some("up")), folder("a", "Work", Some("root")), folder("b", "node_modules", Some("root")), folder("c", "Deep", Some("a"))],
            files: vec![file("1", "x.txt", "root"), file("2", "y.txt", "c"), file("3", "z.js", "b"), file("4", ".DS_Store", "a"), file("5", "bad/name", "a")],
        };
        let mut errors = vec![];
        let t = build_remote_tree("root", &snap, &mut errors);
        assert_eq!(t.dirs.get("Work").map(String::as_str), Some("a"));
        assert_eq!(t.dirs.get("Work/Deep").map(String::as_str), Some("c"));
        assert!(!t.dirs.contains_key("node_modules"));
        assert_eq!(t.files.get("x.txt").map(|f| f.id.as_str()), Some("1"));
        assert_eq!(t.files.get("Work/Deep/y.txt").map(|f| f.id.as_str()), Some("2"));
        assert_eq!(t.files.len(), 2);
        assert!(t.all_file_ids.contains("5"));
        assert_eq!(errors.len(), 1, "{errors:?}");
    }

    #[test]
    fn remote_change_detection() {
        let b = FileEntry { rel_path: "a".into(), size: 1, mtime_ns: 1, sha256: "h".into(), remote_id: "1".into(), remote_version: 3 };
        let mut r = file("1", "a", "root");
        r.version = 3;
        assert!(!remote_changed(&b, &r));
        r.version = 4;
        assert!(!remote_changed(&b, &r), "new version, no fingerprint: renamed, not edited");
        r.content_hash = Some("h".into());
        assert!(!remote_changed(&b, &r), "new version, same content (a rename)");
        r.content_hash = Some("other".into());
        assert!(remote_changed(&b, &r));
        let mut r2 = file("2", "a", "root");
        r2.version = 3;
        assert!(remote_changed(&b, &r2), "different file at that path");
    }
}
