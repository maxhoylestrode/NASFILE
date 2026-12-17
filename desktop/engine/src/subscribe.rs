//! "Sync a folder from your drive": checks for picking a drive folder and
//! a place for it on this computer. Shared by the app and the CLI.

use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::api::{Client, RemoteFolder};
use crate::config::{Backup, Config, Mode};

/// A drive folder someone picked, with what the UI should say about it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemotePick {
    pub folder: RemoteFolder,
    /// e.g. "Computers / Main PC / Documents".
    pub label: String,
    /// Set when the folder is (inside) another computer's backup: that
    /// computer only sends changes up unless it syncs the folder two way
    /// too, so edits made here won't reach it.
    pub other_computer: Option<String>,
    pub files: usize,
    pub bytes: u64,
}

#[derive(Debug, thiserror::Error)]
pub enum PickError {
    #[error("only your own folders can be synced (this one isn't, or it was deleted)")]
    NotYours,
    #[error("that's the Computers folder itself; pick one computer's folder inside it")]
    ComputersRoot,
    #[error("that's this computer's own backup folder; its folders are already here")]
    OwnDeviceFolder,
    #[error("{0} is already synced or backed up on this computer")]
    Overlaps(String),
    #[error(transparent)]
    Api(#[from] crate::api::ApiError),
}

/// Looks at a drive folder before syncing it here.
pub async fn inspect(api: &Client, cfg: &Config, folder_id: &str) -> Result<RemotePick, PickError> {
    let listing = api.get_folder(folder_id).await.map_err(|e| if e.is_not_found() { PickError::NotYours } else { e.into() })?;
    // Snapshot only works on your own folders, and lists everything inside.
    let snap = api.snapshot(folder_id).await.map_err(|e| if e.is_not_found() || e.status() == Some(403) { PickError::NotYours } else { e.into() })?;
    if listing.folder.system.as_deref() == Some("computers") {
        return Err(PickError::ComputersRoot);
    }
    if listing.folder.device_id.is_some() && listing.folder.device_id == cfg.device_id {
        return Err(PickError::OwnDeviceFolder);
    }

    let label = label_for(&listing);
    // Overlaps: the same folder, one inside it, or one it's inside.
    let inside: std::collections::HashSet<&str> = snap.folders.iter().map(|f| f.id.as_str()).collect();
    let above: std::collections::HashSet<&str> = listing.ancestors.iter().map(|a| a.id.as_str()).collect();
    for b in &cfg.backups {
        if let Some(id) = &b.remote_folder_id {
            if id == folder_id || inside.contains(id.as_str()) || above.contains(id.as_str()) {
                return Err(PickError::Overlaps(b.local_path.display().to_string()));
            }
        }
    }

    // Is it (in) another computer's folder under Computers?
    let mut other_computer = None;
    if listing.ancestors.len() >= 2 {
        let in_computers = api.roots().await.ok().and_then(|r| r.computers_folder_id).is_some_and(|c| listing.ancestors[0].id == c);
        if in_computers {
            other_computer = Some(listing.ancestors[1].name.clone());
        }
    }
    Ok(RemotePick {
        folder: listing.folder,
        label,
        other_computer,
        files: snap.files.len(),
        bytes: snap.files.iter().map(|f| f.size_bytes).sum(),
    })
}

fn label_for(listing: &crate::api::FolderContents) -> String {
    let mut parts: Vec<String> = listing.ancestors.iter().map(|a| if a.is_root { "My Drive".to_string() } else { a.name.clone() }).collect();
    if parts.is_empty() {
        parts.push(if listing.folder.is_root { "My Drive".into() } else { listing.folder.name.clone() });
    }
    parts.join(" / ")
}

/// Suggested place on this computer: ~/RackNAS/<name>, numbered if taken.
pub fn default_local_path(home: &Path, pick: &RemotePick) -> PathBuf {
    let base = if pick.folder.is_root { "My Drive".to_string() } else { pick.folder.name.clone() };
    let base: String = base.chars().map(|c| if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') { '_' } else { c }).collect();
    let parent = home.join("RackNAS");
    for n in 1..100 {
        let name = if n == 1 { base.clone() } else { format!("{base} ({n})") };
        let p = parent.join(&name);
        if !p.exists() || p.read_dir().map(|mut d| d.next().is_none()).unwrap_or(false) {
            return p;
        }
    }
    parent.join(format!("{base} ({})", uuid::Uuid::new_v4().simple()))
}

/// Adds the folder pair to the config (doesn't save). Creates the local
/// folder if needed.
pub fn add_subscription(cfg: &mut Config, pick: &RemotePick, local: &Path) -> anyhow::Result<Backup> {
    std::fs::create_dir_all(local)?;
    let local = std::fs::canonicalize(local)?;
    if let Some(b) = cfg.backups.iter().find(|b| b.local_path == local || local.starts_with(&b.local_path) || b.local_path.starts_with(&local)) {
        anyhow::bail!("{} overlaps {}, which is already synced or backed up", local.display(), b.local_path.display());
    }
    let b = Backup {
        id: uuid::Uuid::new_v4().to_string(),
        local_path: local,
        remote_folder_id: Some(pick.folder.id.clone()),
        enabled: true,
        mode: Mode::Sync,
        remote_label: Some(pick.label.clone()),
    };
    cfg.backups.push(b.clone());
    Ok(b)
}
