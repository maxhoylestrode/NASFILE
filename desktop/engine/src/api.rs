//! HTTP client for the Silo server API (the endpoints RackNAS needs).

use std::path::Path;
use std::time::Duration;

use reqwest::header::{AUTHORIZATION, CONTENT_LENGTH, ETAG};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio_util::io::ReaderStream;

#[derive(Debug, thiserror::Error)]
pub enum ApiError {
    /// The server answered with an error: HTTP status + machine code + message.
    #[error("{message} ({status} {code})")]
    Server { status: u16, code: String, message: String },
    /// Couldn't reach the server at all (offline, DNS, TLS...).
    #[error("can't reach the server: {0}")]
    Network(String),
    #[error("{0}")]
    Other(String),
}

impl ApiError {
    pub fn status(&self) -> Option<u16> {
        match self {
            ApiError::Server { status, .. } => Some(*status),
            _ => None,
        }
    }
    pub fn code(&self) -> Option<&str> {
        match self {
            ApiError::Server { code, .. } => Some(code.as_str()),
            _ => None,
        }
    }
    pub fn is_not_found(&self) -> bool {
        self.status() == Some(404)
    }
    pub fn is_conflict(&self) -> bool {
        self.status() == Some(409)
    }
    pub fn is_version_conflict(&self) -> bool {
        self.code() == Some("VERSION_CONFLICT")
    }
    /// The device was signed out (or the token is otherwise dead).
    pub fn is_unauthorized(&self) -> bool {
        self.status() == Some(401)
    }
}

impl From<reqwest::Error> for ApiError {
    fn from(e: reqwest::Error) -> Self {
        ApiError::Network(e.to_string())
    }
}

pub type ApiResult<T> = Result<T, ApiError>;

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteFolder {
    pub id: String,
    pub name: String,
    pub parent_id: Option<String>,
    #[serde(default)]
    pub version: i64,
    #[serde(default)]
    pub device_id: Option<String>,
    #[serde(default)]
    pub is_root: bool,
    /// "computers" for the Computers folder.
    #[serde(default)]
    pub system: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Ancestor {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub is_root: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteFile {
    pub id: String,
    pub name: String,
    pub folder_id: String,
    pub size_bytes: u64,
    pub status: String,
    #[serde(default)]
    pub version: i64,
    #[serde(default)]
    pub content_hash: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderContents {
    pub folder: RemoteFolder,
    /// Breadcrumb trail, outermost first, ending with this folder.
    #[serde(default)]
    pub ancestors: Vec<Ancestor>,
    pub subfolders: Vec<RemoteFolder>,
    pub files: Vec<RemoteFile>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkStart {
    pub link_id: String,
    pub poll_secret: String,
    pub code: String,
    pub approve_url: String,
    pub expires_at: String,
    #[serde(default = "default_poll")]
    pub poll_interval_seconds: u64,
}
fn default_poll() -> u64 {
    2
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo {
    pub id: String,
    pub name: String,
    pub platform: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkPoll {
    pub status: String,
    #[serde(default)]
    pub token: Option<String>,
    #[serde(default)]
    pub device: Option<DeviceInfo>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub cursor: i64,
    pub folders: Vec<RemoteFolder>,
    pub files: Vec<RemoteFile>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Changes {
    #[serde(default)]
    pub reset: bool,
    pub changes: Vec<serde_json::Value>,
    pub cursor: i64,
    #[serde(default)]
    pub has_more: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Roots {
    pub root_folder_id: Option<String>,
    pub computers_folder_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct DownloadUrl {
    url: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceFolder {
    pub computers_folder_id: String,
    pub folder: RemoteFolder,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InitiateResponse {
    #[serde(default)]
    completed: bool,
    #[serde(default)]
    file: Option<RemoteFile>,
    file_id: String,
    #[serde(default)]
    part_size: u64,
    #[serde(default)]
    parts: Vec<PartUrl>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PartUrl {
    part_number: u32,
    url: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CompletedPart {
    part_number: u32,
    e_tag: String,
}

#[derive(Deserialize)]
struct ErrorBody {
    error: ErrorInner,
}
#[derive(Deserialize)]
struct ErrorInner {
    code: String,
    message: String,
}

/// What to upload: a brand-new file, or new contents for an existing one.
pub enum UploadTarget<'a> {
    New { folder_id: &'a str, name: &'a str },
    Replace { file_id: &'a str, if_version: i64 },
}

#[derive(Clone)]
pub struct Client {
    base: String,
    token: Option<String>,
    http: reqwest::Client,
    /// Separate client without a total timeout: part uploads can take a while.
    upload_http: reqwest::Client,
}

impl Client {
    pub fn new(server_url: &str, token: Option<String>) -> ApiResult<Self> {
        let base = normalise_server_url(server_url)?;
        let ua = concat!("RackNAS/", env!("CARGO_PKG_VERSION"));
        let http = reqwest::Client::builder()
            .user_agent(ua)
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(60))
            .build()
            .map_err(|e| ApiError::Other(e.to_string()))?;
        let upload_http = reqwest::Client::builder()
            .user_agent(ua)
            .connect_timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| ApiError::Other(e.to_string()))?;
        Ok(Self { base, token, http, upload_http })
    }

    pub fn base_url(&self) -> &str {
        &self.base
    }

    pub fn with_token(&self, token: String) -> Self {
        let mut c = self.clone();
        c.token = Some(token);
        c
    }

    fn req(&self, method: reqwest::Method, path: &str) -> reqwest::RequestBuilder {
        let mut r = self.http.request(method, format!("{}{}", self.base, path));
        if let Some(t) = &self.token {
            r = r.header(AUTHORIZATION, format!("Bearer {t}"));
        }
        r
    }

    async fn send<T: DeserializeOwned>(&self, rb: reqwest::RequestBuilder) -> ApiResult<T> {
        let res = rb.send().await?;
        let status = res.status();
        if status.is_success() {
            if status == reqwest::StatusCode::NO_CONTENT {
                return serde_json::from_str("null").map_err(|e| ApiError::Other(e.to_string()));
            }
            return res.json::<T>().await.map_err(|e| ApiError::Other(format!("unexpected response: {e}")));
        }
        let text = res.text().await.unwrap_or_default();
        Err(match serde_json::from_str::<ErrorBody>(&text) {
            Ok(b) => ApiError::Server { status: status.as_u16(), code: b.error.code, message: b.error.message },
            Err(_) => ApiError::Server {
                status: status.as_u16(),
                code: "HTTP".into(),
                message: if text.is_empty() { status.to_string() } else { text.chars().take(200).collect() },
            },
        })
    }

    // ---- sign-in ---------------------------------------------------------
    pub async fn start_link(&self, name: &str, platform: &str) -> ApiResult<LinkStart> {
        self.send(self.req(reqwest::Method::POST, "/devices/link").json(&serde_json::json!({ "name": name, "platform": platform })))
            .await
    }

    pub async fn poll_link(&self, link: &LinkStart) -> ApiResult<LinkPoll> {
        self.send(
            self.req(reqwest::Method::POST, "/devices/link/poll")
                .json(&serde_json::json!({ "linkId": link.link_id, "pollSecret": link.poll_secret })),
        )
        .await
    }

    pub async fn device_folder(&self) -> ApiResult<DeviceFolder> {
        self.send(self.req(reqwest::Method::POST, "/sync/device-folder")).await
    }

    // ---- sync ----------------------------------------------------------------
    pub async fn roots(&self) -> ApiResult<Roots> {
        self.send(self.req(reqwest::Method::GET, "/sync/roots")).await
    }

    /// Every live folder and complete file under `folder_id`, plus a cursor.
    pub async fn snapshot(&self, folder_id: &str) -> ApiResult<Snapshot> {
        self.send(self.req(reqwest::Method::GET, &format!("/sync/snapshot?folderId={folder_id}"))).await
    }

    /// Long-polls the change feed (waits up to `wait_secs` for something to change).
    pub async fn changes(&self, cursor: i64, wait_secs: u32) -> ApiResult<Changes> {
        let rb = self
            .http
            .get(format!("{}/sync/changes?cursor={cursor}&wait={wait_secs}&limit=1000", self.base))
            .timeout(Duration::from_secs(wait_secs as u64 + 30));
        let rb = match &self.token {
            Some(t) => rb.header(AUTHORIZATION, format!("Bearer {t}")),
            None => rb,
        };
        self.send(rb).await
    }

    /// Downloads a file's current contents to `dest`, returning its SHA-256.
    pub async fn download(&self, file_id: &str, dest: &Path) -> ApiResult<(String, u64)> {
        use futures_util::StreamExt;
        use sha2::{Digest, Sha256};
        use tokio::io::AsyncWriteExt;
        let link: DownloadUrl = self.send(self.req(reqwest::Method::GET, &format!("/files/{file_id}/download"))).await?;
        let res = self.upload_http.get(&link.url).send().await?;
        if !res.status().is_success() {
            return Err(ApiError::Server { status: res.status().as_u16(), code: "STORAGE".into(), message: format!("download failed: {}", res.status()) });
        }
        let mut out = tokio::fs::File::create(dest).await.map_err(|e| ApiError::Other(format!("can't write {}: {e}", dest.display())))?;
        let mut hasher = Sha256::new();
        let mut size = 0u64;
        let mut stream = res.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk?;
            hasher.update(&chunk);
            size += chunk.len() as u64;
            out.write_all(&chunk).await.map_err(|e| ApiError::Other(e.to_string()))?;
        }
        out.flush().await.map_err(|e| ApiError::Other(e.to_string()))?;
        out.sync_all().await.map_err(|e| ApiError::Other(e.to_string()))?;
        Ok((hex::encode(hasher.finalize()), size))
    }

    // ---- folders -----------------------------------------------------------
    pub async fn get_folder(&self, id: &str) -> ApiResult<FolderContents> {
        self.send(self.req(reqwest::Method::GET, &format!("/folders/{id}"))).await
    }

    pub async fn create_folder(&self, name: &str, parent_id: &str) -> ApiResult<RemoteFolder> {
        self.send(self.req(reqwest::Method::POST, "/folders").json(&serde_json::json!({ "name": name, "parentId": parent_id })))
            .await
    }

    /// Moves a folder (and everything in it) to the Bin.
    pub async fn delete_folder(&self, id: &str) -> ApiResult<()> {
        self.send::<serde_json::Value>(self.req(reqwest::Method::DELETE, &format!("/folders/{id}"))).await.map(|_| ())
    }

    // ---- files ---------------------------------------------------------------
    /// Moves a file to the Bin (recoverable for 30 days on the server).
    pub async fn delete_file(&self, id: &str) -> ApiResult<()> {
        self.send::<serde_json::Value>(self.req(reqwest::Method::DELETE, &format!("/files/{id}"))).await.map(|_| ())
    }

    /// Rename and/or move a file without re-uploading it.
    pub async fn move_file(&self, id: &str, name: Option<&str>, folder_id: Option<&str>) -> ApiResult<RemoteFile> {
        let mut body = serde_json::Map::new();
        if let Some(n) = name {
            body.insert("name".into(), n.into());
        }
        if let Some(f) = folder_id {
            body.insert("folderId".into(), f.into());
        }
        self.send(self.req(reqwest::Method::PATCH, &format!("/files/{id}")).json(&body)).await
    }

    /// Uploads `path` (exactly `size` bytes) as a new file or as new
    /// contents of an existing one. Parts stream straight from disk to
    /// storage, one at a time, so memory use stays small whatever the size.
    pub async fn upload(&self, target: UploadTarget<'_>, path: &Path, size: u64, sha256: &str) -> ApiResult<RemoteFile> {
        let mut body = serde_json::json!({ "sizeBytes": size, "contentHash": sha256 });
        match target {
            UploadTarget::New { folder_id, name } => {
                body["folderId"] = folder_id.into();
                body["name"] = name.into();
            }
            UploadTarget::Replace { file_id, if_version } => {
                body["replaceFileId"] = file_id.into();
                body["ifVersion"] = if_version.into();
            }
        }
        let init: InitiateResponse = self.send(self.req(reqwest::Method::POST, "/files/uploads").json(&body)).await?;
        if init.completed {
            return init.file.ok_or_else(|| ApiError::Other("server said completed but sent no file".into()));
        }

        let mut done = Vec::with_capacity(init.parts.len());
        for part in &init.parts {
            let offset = (part.part_number as u64 - 1) * init.part_size;
            let len = init.part_size.min(size.saturating_sub(offset));
            let etag = self.put_part(&part.url, path, offset, len).await?;
            done.push(CompletedPart { part_number: part.part_number, e_tag: etag });
        }
        self.send(
            self.req(reqwest::Method::POST, &format!("/files/uploads/{}/complete", init.file_id))
                .json(&serde_json::json!({ "parts": done })),
        )
        .await
    }

    async fn put_part(&self, url: &str, path: &Path, offset: u64, len: u64) -> ApiResult<String> {
        let mut last_err = None;
        for attempt in 0..3u32 {
            if attempt > 0 {
                tokio::time::sleep(Duration::from_millis(500 * 2u64.pow(attempt))).await;
            }
            let mut f = tokio::fs::File::open(path).await.map_err(|e| ApiError::Other(format!("can't read file: {e}")))?;
            f.seek(std::io::SeekFrom::Start(offset)).await.map_err(|e| ApiError::Other(e.to_string()))?;
            let stream = ReaderStream::new(f.take(len));
            let res = self
                .upload_http
                .put(url)
                .header(CONTENT_LENGTH, len)
                .body(reqwest::Body::wrap_stream(stream))
                .send()
                .await;
            match res {
                Ok(r) if r.status().is_success() => {
                    return r
                        .headers()
                        .get(ETAG)
                        .and_then(|v| v.to_str().ok())
                        .map(|s| s.to_string())
                        .ok_or_else(|| ApiError::Other("storage didn't return an ETag (check MinIO CORS ExposeHeaders)".into()));
                }
                Ok(r) => last_err = Some(ApiError::Server { status: r.status().as_u16(), code: "STORAGE".into(), message: format!("part upload failed: {}", r.status()) }),
                Err(e) => last_err = Some(e.into()),
            }
        }
        Err(last_err.unwrap_or_else(|| ApiError::Other("part upload failed".into())))
    }
}

/// Accepts "drive.example.com", "https://drive.example.com/", etc.
pub fn normalise_server_url(input: &str) -> ApiResult<String> {
    let t = input.trim().trim_end_matches('/');
    if t.is_empty() {
        return Err(ApiError::Other("Enter your server's address".into()));
    }
    let with_scheme = if t.starts_with("http://") || t.starts_with("https://") { t.to_string() } else { format!("https://{t}") };
    let url = reqwest::Url::parse(&with_scheme).map_err(|_| ApiError::Other(format!("\"{input}\" isn't a valid address")))?;
    if url.host_str().is_none() {
        return Err(ApiError::Other(format!("\"{input}\" isn't a valid address")));
    }
    Ok(with_scheme)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn normalises_urls() {
        assert_eq!(normalise_server_url("drive.example.com").unwrap(), "https://drive.example.com");
        assert_eq!(normalise_server_url(" https://drive.example.com/ ").unwrap(), "https://drive.example.com");
        assert_eq!(normalise_server_url("http://192.168.1.10:3000").unwrap(), "http://192.168.1.10:3000");
        assert!(normalise_server_url("").is_err());
    }
}
