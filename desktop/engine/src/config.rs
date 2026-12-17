//! What the user chose: which server, which folders. Stored as JSON in
//! the app's config directory. The device token is NOT stored here; see
//! `TokenStore`.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// How a folder is kept in step with the drive.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    /// One way: this computer -> drive. The drive copy follows the computer.
    #[default]
    Backup,
    /// Two way: changes on either side reach the other; clashes become
    /// "conflicted copy" files, never silent overwrites.
    Sync,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Backup {
    /// Stable local id (also the key in the state database).
    pub id: String,
    pub local_path: PathBuf,
    /// The folder on the server this backs up into (under this device's
    /// folder in Computers). Filled in on first sync.
    #[serde(default)]
    pub remote_folder_id: Option<String>,
    #[serde(default = "yes")]
    pub enabled: bool,
    #[serde(default)]
    pub mode: Mode,
    /// For folders synced *from* the drive (e.g. another computer's
    /// Documents): where it lives on the drive, for display.
    #[serde(default)]
    pub remote_label: Option<String>,
}

fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    #[serde(default)]
    pub server_url: Option<String>,
    #[serde(default)]
    pub device_id: Option<String>,
    #[serde(default)]
    pub device_name: Option<String>,
    #[serde(default)]
    pub device_folder_id: Option<String>,
    #[serde(default)]
    pub backups: Vec<Backup>,
    /// When a file is deleted here, move the backup copy to the server's
    /// Bin (recoverable for 30 days) instead of keeping it forever.
    #[serde(default = "yes")]
    pub mirror_deletes: bool,
    #[serde(default)]
    pub paused: bool,
}

impl Config {
    pub fn load(path: &Path) -> anyhow::Result<Self> {
        match std::fs::read_to_string(path) {
            Ok(s) => Ok(serde_json::from_str(&s)?),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Self { mirror_deletes: true, ..Default::default() }),
            Err(e) => Err(e.into()),
        }
    }

    /// Atomic save: write a temp file, then rename over the old one, so a
    /// crash mid-save can't leave a half-written config.
    pub fn save(&self, path: &Path) -> anyhow::Result<()> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let tmp = path.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_vec_pretty(self)?)?;
        std::fs::rename(&tmp, path)?;
        Ok(())
    }

    pub fn signed_in(&self) -> bool {
        self.server_url.is_some() && self.device_id.is_some()
    }
}

/// Where the device token lives. The desktop app uses the OS keychain
/// (Windows Credential Manager, macOS Keychain, Secret Service); the
/// headless CLI uses a file only its user can read.
pub trait TokenStore: Send + Sync {
    fn get(&self) -> anyhow::Result<Option<String>>;
    fn set(&self, token: &str) -> anyhow::Result<()>;
    fn clear(&self) -> anyhow::Result<()>;
}

pub struct FileTokenStore(pub PathBuf);

impl TokenStore for FileTokenStore {
    fn get(&self) -> anyhow::Result<Option<String>> {
        match std::fs::read_to_string(&self.0) {
            Ok(s) => Ok(Some(s.trim().to_string()).filter(|s| !s.is_empty())),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        }
    }
    fn set(&self, token: &str) -> anyhow::Result<()> {
        if let Some(dir) = self.0.parent() {
            std::fs::create_dir_all(dir)?;
        }
        std::fs::write(&self.0, token)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&self.0, std::fs::Permissions::from_mode(0o600))?;
        }
        Ok(())
    }
    fn clear(&self) -> anyhow::Result<()> {
        match std::fs::remove_file(&self.0) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.into()),
        }
    }
}
