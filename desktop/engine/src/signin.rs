//! Signing this computer in: get a code, the user approves it in the
//! browser, we poll for our token. The user's password never touches
//! this app.

use std::time::Duration;

use crate::api::{ApiError, Client, DeviceInfo, LinkStart};

pub fn platform() -> &'static str {
    if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "linux") {
        "linux"
    } else {
        "unknown"
    }
}

/// A sensible default name for this computer ("MAX-PC", "Max's MacBook").
pub fn default_device_name() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| std::fs::read_to_string("/etc/hostname").ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()))
        .unwrap_or_else(|| "My computer".into())
}

#[derive(Debug, thiserror::Error)]
pub enum SignInError {
    #[error("the request was declined in the browser")]
    Denied,
    #[error("the code expired before it was approved; try again")]
    Expired,
    #[error(transparent)]
    Api(#[from] ApiError),
}

pub struct SignedIn {
    pub token: String,
    pub device: DeviceInfo,
}

/// Starts a sign-in. Show `link.code` and open `link.approve_url`, then
/// call `wait_for_approval`.
pub async fn start(api: &Client, device_name: &str) -> Result<LinkStart, ApiError> {
    api.start_link(device_name, platform()).await
}

pub async fn wait_for_approval(api: &Client, link: &LinkStart) -> Result<SignedIn, SignInError> {
    let interval = Duration::from_secs(link.poll_interval_seconds.clamp(1, 10));
    loop {
        let p = match api.poll_link(link).await {
            Ok(p) => p,
            // Brief network blips while waiting shouldn't abort the sign-in.
            Err(ApiError::Network(_)) => {
                tokio::time::sleep(interval).await;
                continue;
            }
            Err(e) => return Err(e.into()),
        };
        match p.status.as_str() {
            "approved" => {
                return Ok(SignedIn {
                    token: p.token.ok_or_else(|| ApiError::Other("approved but no token".into()))?,
                    device: p.device.ok_or_else(|| ApiError::Other("approved but no device".into()))?,
                })
            }
            "denied" => return Err(SignInError::Denied),
            "expired" => return Err(SignInError::Expired),
            _ => tokio::time::sleep(interval).await,
        }
    }
}
