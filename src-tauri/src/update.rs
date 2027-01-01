//! Signed, stable-release-only updates. Download is safe and silent; restart is explicit.
use ed25519_dalek::{Signature, VerifyingKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha512};
use std::{
    fs::{self, OpenOptions},
    io::{self, Read, Seek, SeekFrom, Write},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::{Duration, Instant, SystemTime},
};
use tauri::{AppHandle, Emitter, State};

pub const PRODUCT: &str = "io.github.rememberber.moomole";
const REPO: &str = "rememberber/MooMole";
const API: &str = "https://api.github.com/repos/rememberber/MooMole/releases/latest";
const DOMAIN: &[u8] = b"moomole-restart-update-v1\n";
const MAX_PACKAGE: u64 = 1024 * 1024 * 1024;
const MAX_MANIFEST: usize = 128 * 1024;
const NETWORK_ATTEMPTS: usize = 3;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Asset {
    platform: String,
    architecture: String,
    package_type: String,
    pub file_name: String,
    url: String,
    pub size: u64,
    sha512: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Manifest {
    schema_version: u32,
    product_id: String,
    repository: String,
    tag: String,
    commit: String,
    version: String,
    notes: String,
    assets: Vec<Asset>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Available {
    pub version: String,
    notes: String,
    release_url: String,
    pub asset: Asset,
    auto_install: bool,
}

#[derive(Clone)]
pub struct Verified {
    pub available: Available,
    pub body: Vec<u8>,
    pub signature: Vec<u8>,
}

#[derive(Default)]
struct Store {
    verified: Option<Verified>,
    downloaded: Option<PathBuf>,
}

#[derive(Default)]
pub struct Updates {
    state: Mutex<Store>,
    busy: AtomicBool,
    last_cleanup: Mutex<Option<SystemTime>>,
}

struct Busy<'a>(&'a AtomicBool);
impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}
impl Updates {
    fn begin(&self) -> Result<Busy<'_>, String> {
        self.busy
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map(|_| Busy(&self.busy))
            .map_err(|_| "An update operation is already running".into())
    }
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string().chars().take(300).collect()
}
pub fn arch() -> &'static str {
    if cfg!(target_arch = "aarch64") {
        "arm64"
    } else {
        "x64"
    }
}
fn stable(value: &str) -> Result<semver::Version, String> {
    let v = semver::Version::parse(value).map_err(err)?;
    if !v.pre.is_empty() || !v.build.is_empty() || v.to_string() != value {
        return Err("Only exact stable releases can be installed".into());
    }
    Ok(v)
}
fn release_page(v: &str) -> String {
    format!("https://github.com/{REPO}/releases/tag/v{v}")
}
fn asset_url(v: &str, name: &str) -> String {
    format!("https://github.com/{REPO}/releases/download/v{v}/{name}")
}
fn package_name(v: &str, arch: &str) -> String {
    format!("MooMole-{v}-mac-{arch}.dmg")
}
fn trusted_key() -> Result<VerifyingKey, String> {
    let key = hex::decode(include_str!("update-public-key.hex").trim()).map_err(err)?;
    VerifyingKey::from_bytes(&key.try_into().map_err(|_| "Invalid pinned public key")?).map_err(err)
}
fn verify_with_key(
    body: &[u8],
    signature: &[u8],
    expected: &str,
    current: &str,
    key: &VerifyingKey,
) -> Result<Available, String> {
    if body.len() > MAX_MANIFEST || signature.len() != 64 {
        return Err("Invalid signed release manifest size".into());
    }
    let mut message = Vec::with_capacity(DOMAIN.len() + body.len());
    message.extend_from_slice(DOMAIN);
    message.extend_from_slice(body);
    key.verify_strict(&message, &Signature::from_slice(signature).map_err(err)?)
        .map_err(|_| "MooMole update signature is invalid. Use the official release page.")?;
    let m: Manifest = serde_json::from_slice(body).map_err(err)?;
    let v = stable(expected)?;
    if v <= stable(current)?
        || m.version != expected
        || m.tag != format!("v{expected}")
        || m.schema_version != 1
        || m.product_id != PRODUCT
        || m.repository != REPO
        || m.commit.len() != 40
        || !m
            .commit
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        || m.assets.len() != 2
    {
        return Err("Signed manifest product, version or release identity mismatch".into());
    }
    for architecture in ["arm64", "x64"] {
        let mut matching = m.assets.iter().filter(|a| a.architecture == architecture);
        let a = matching.next().ok_or("Incomplete signed platform set")?;
        if matching.next().is_some()
            || a.platform != "darwin"
            || a.package_type != "dmg"
            || a.file_name != package_name(expected, architecture)
            || a.url != asset_url(expected, &a.file_name)
            || a.size == 0
            || a.size > MAX_PACKAGE
            || a.sha512.len() != 128
            || !a
                .sha512
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        {
            return Err("Invalid signed update asset identity".into());
        }
    }
    let asset = m
        .assets
        .into_iter()
        .find(|a| a.architecture == arch())
        .ok_or("Missing native update asset")?;
    Ok(Available {
        version: m.version,
        notes: m.notes,
        release_url: release_page(expected),
        asset,
        auto_install: false,
    })
}
pub fn verify_manifest(
    body: &[u8],
    sig: &[u8],
    expected: &str,
    current: &str,
) -> Result<Available, String> {
    verify_with_key(body, sig, expected, current, &trusted_key()?)
}

fn allowed_url(url: &reqwest::Url) -> bool {
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port_or_known_default() == Some(443)
        && matches!(
            url.host_str(),
            Some(
                "api.github.com"
                    | "github.com"
                    | "release-assets.githubusercontent.com"
                    | "objects.githubusercontent.com"
                    | "github-releases.githubusercontent.com"
            )
        )
}
fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(concat!("MooMole/", env!("CARGO_PKG_VERSION")))
        .https_only(true)
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(30))
        .timeout(Duration::from_secs(180))
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() < 6 && allowed_url(attempt.url()) {
                attempt.follow()
            } else {
                attempt.error("Untrusted update redirect")
            }
        }))
        .build()
        .map_err(err)
}

/// Do not expose credential-bearing CDN redirect URLs in network diagnostics.
#[derive(Debug)]
struct TransferError {
    message: String,
    transient: bool,
}
impl TransferError {
    fn fatal(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            transient: false,
        }
    }
    fn transient(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            transient: true,
        }
    }
    fn network(e: reqwest::Error) -> Self {
        // Never retry a redirect policy rejection, an invalid HTTP request, or a
        // non-network validation failure. A broken transport/body may recover.
        let transient = !e.is_redirect() && (e.is_timeout() || e.is_connect() || e.is_body());
        Self {
            transient,
            message: err(e.without_url()),
        }
    }
    fn status(status: reqwest::StatusCode) -> Self {
        let transient = matches!(status.as_u16(), 408 | 429 | 500 | 502 | 503 | 504);
        Self {
            transient,
            message: format!("Update server returned HTTP {}", status.as_u16()),
        }
    }
}
async fn retry_pause(attempt: usize) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        std::thread::sleep(Duration::from_secs(attempt as u64));
    })
    .await;
}
fn request(client: &reqwest::Client, url: &str) -> Result<reqwest::RequestBuilder, TransferError> {
    if !allowed_url(
        &reqwest::Url::parse(url).map_err(|_| TransferError::fatal("Invalid update URL"))?,
    ) {
        return Err(TransferError::fatal("Untrusted update URL"));
    }
    Ok(client
        .get(url)
        .header(reqwest::header::ACCEPT_ENCODING, "identity"))
}
async fn checked_response(
    request: reqwest::RequestBuilder,
) -> Result<reqwest::Response, TransferError> {
    let r = request.send().await.map_err(TransferError::network)?;
    if !allowed_url(r.url()) {
        return Err(TransferError::fatal("Untrusted update response URL"));
    }
    if !r.status().is_success() {
        return Err(TransferError::status(r.status()));
    }
    Ok(r)
}
fn require_identity(headers: &reqwest::header::HeaderMap) -> Result<(), TransferError> {
    if headers
        .get(reqwest::header::CONTENT_ENCODING)
        .is_some_and(|value| value.as_bytes() != b"identity")
    {
        return Err(TransferError::fatal("Unexpected update content encoding"));
    }
    Ok(())
}
async fn metadata_attempt(
    client: &reqwest::Client,
    url: &str,
    max: usize,
) -> Result<Vec<u8>, TransferError> {
    let mut r = checked_response(request(client, url)?.timeout(Duration::from_secs(30))).await?;
    if r.status() != reqwest::StatusCode::OK {
        return Err(TransferError::fatal("Unexpected update metadata response"));
    }
    require_identity(r.headers())?;
    if r.content_length().is_some_and(|length| length > max as u64) {
        return Err(TransferError::fatal("Update metadata exceeds size limit"));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = r.chunk().await.map_err(TransferError::network)? {
        if chunk.len() > max.saturating_sub(bytes.len()) {
            return Err(TransferError::fatal("Update metadata exceeds size limit"));
        }
        bytes.extend(chunk);
    }
    Ok(bytes)
}
async fn bounded(client: &reqwest::Client, url: &str, max: usize) -> Result<Vec<u8>, String> {
    for attempt in 1..=NETWORK_ATTEMPTS {
        match metadata_attempt(client, url, max).await {
            Ok(bytes) => return Ok(bytes),
            Err(e) if e.transient && attempt < NETWORK_ATTEMPTS => retry_pause(attempt).await,
            Err(e) => return Err(e.message),
        }
    }
    unreachable!("bounded metadata attempts")
}

fn strong_etag(headers: &reqwest::header::HeaderMap) -> Option<reqwest::header::HeaderValue> {
    let value = headers.get(reqwest::header::ETAG)?;
    let tag = value.as_bytes();
    // Only a strong validator can authorize resuming a partially received
    // representation. Weak and malformed tags force a fresh download.
    (tag.len() >= 2
        && tag[0] == b'"'
        && tag[tag.len() - 1] == b'"'
        && tag[1..tag.len() - 1]
            .iter()
            .all(|b| *b == 0x21 || (0x23..=0x7e).contains(b)))
    .then(|| value.clone())
}
#[derive(Debug, PartialEq, Eq)]
enum BodyMode {
    StartOver,
    Append,
}
fn package_response_mode(
    status: reqwest::StatusCode,
    headers: &reqwest::header::HeaderMap,
    length: Option<u64>,
    size: u64,
    offset: u64,
    validator: Option<&reqwest::header::HeaderValue>,
) -> Result<BodyMode, TransferError> {
    require_identity(headers)?;
    if status == reqwest::StatusCode::OK {
        if length.is_some_and(|n| n != size) || headers.contains_key(reqwest::header::CONTENT_RANGE)
        {
            return Err(TransferError::fatal(
                "Update size does not match signed manifest",
            ));
        }
        // A server may ignore Range, or If-Range may intentionally return a
        // new full representation. In either case discard the previous bytes.
        return Ok(BodyMode::StartOver);
    }
    if status != reqwest::StatusCode::PARTIAL_CONTENT || offset == 0 || offset >= size {
        return Err(TransferError::fatal("Unexpected update package response"));
    }
    if validator.is_none() || strong_etag(headers).as_ref() != validator {
        return Err(TransferError::fatal(
            "Update resume validator does not match",
        ));
    }
    let expected = format!("bytes {}-{}/{}", offset, size - 1, size);
    if headers
        .get(reqwest::header::CONTENT_RANGE)
        .and_then(|v| v.to_str().ok())
        != Some(expected.as_str())
        || length.is_some_and(|n| n != size - offset)
    {
        return Err(TransferError::fatal(
            "Update resume range does not match signed size",
        ));
    }
    Ok(BodyMode::Append)
}

struct PartialTransfer {
    received: u64,
    hash: Sha512,
    validator: Option<reqwest::header::HeaderValue>,
}
impl Default for PartialTransfer {
    fn default() -> Self {
        Self {
            received: 0,
            hash: Sha512::new(),
            validator: None,
        }
    }
}
async fn package_attempt(
    client: &reqwest::Client,
    asset: &Asset,
    file: &mut fs::File,
    partial: &mut PartialTransfer,
    progress: &mut impl FnMut(u64),
) -> Result<(), TransferError> {
    let offset = if partial.validator.is_some() && partial.received < asset.size {
        partial.received
    } else {
        0
    };
    let mut req = request(client, &asset.url)?;
    if offset > 0 {
        req = req
            .header(reqwest::header::RANGE, format!("bytes={offset}-"))
            .header(
                reqwest::header::IF_RANGE,
                partial.validator.as_ref().unwrap().clone(),
            );
    }
    let mut r = checked_response(req).await?;
    let mode = package_response_mode(
        r.status(),
        r.headers(),
        r.content_length(),
        asset.size,
        offset,
        partial.validator.as_ref(),
    )?;
    if mode == BodyMode::StartOver {
        file.set_len(0).map_err(|e| TransferError::fatal(err(e)))?;
        file.seek(SeekFrom::Start(0))
            .map_err(|e| TransferError::fatal(err(e)))?;
        *partial = PartialTransfer::default();
        partial.validator = strong_etag(r.headers());
        progress(0);
    }
    while let Some(chunk) = r.chunk().await.map_err(TransferError::network)? {
        let received = partial
            .received
            .checked_add(chunk.len() as u64)
            .ok_or_else(|| TransferError::fatal("Invalid package length"))?;
        if received > asset.size {
            return Err(TransferError::fatal(
                "Downloaded package exceeds signed size",
            ));
        }
        file.write_all(&chunk)
            .map_err(|e| TransferError::fatal(err(e)))?;
        partial.hash.update(&chunk);
        partial.received = received;
        progress(received);
    }
    if partial.received < asset.size {
        return Err(TransferError::transient(
            "Update download ended before the signed size",
        ));
    }
    if hex::encode(partial.hash.clone().finalize()) != asset.sha512 {
        return Err(TransferError::fatal(
            "Downloaded package does not match signature-bound SHA-512",
        ));
    }
    Ok(())
}
async fn download_verified(
    client: &reqwest::Client,
    asset: &Asset,
    file: &mut fs::File,
    mut progress: impl FnMut(u64),
) -> Result<(), String> {
    let mut partial = PartialTransfer::default();
    for attempt in 1..=NETWORK_ATTEMPTS {
        match package_attempt(client, asset, file, &mut partial, &mut progress).await {
            Ok(()) => return Ok(()),
            Err(e) if e.transient && attempt < NETWORK_ATTEMPTS => retry_pause(attempt).await,
            Err(e) => return Err(e.message),
        }
    }
    unreachable!("bounded package attempts")
}
#[derive(Deserialize)]
struct Latest {
    tag_name: String,
    draft: bool,
    prerelease: bool,
}
fn latest_version(latest: Latest, current: &str) -> Result<Option<String>, String> {
    if latest.draft || latest.prerelease {
        return Err("Only published stable releases may be used".into());
    }
    let version = latest
        .tag_name
        .strip_prefix('v')
        .ok_or("Invalid stable release tag")?;
    Ok((stable(version)? > stable(current)?).then(|| version.to_owned()))
}

pub fn validate_file(path: &Path, asset: &Asset) -> Result<(), String> {
    let meta = fs::symlink_metadata(path).map_err(err)?;
    if !meta.is_file()
        || meta.file_type().is_symlink()
        || meta.len() != asset.size
        || meta.uid() != unsafe { libc::geteuid() }
    {
        return Err("Update package size or file identity does not match".into());
    }
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)
        .map_err(err)?;
    let mut h = Sha512::new();
    let count = io::copy(&mut file.take(asset.size + 1), &mut h).map_err(err)?;
    if count != asset.size || hex::encode(h.finalize()) != asset.sha512 {
        return Err("SHA-512 checksum does not match".into());
    }
    Ok(())
}
fn clean_cache(dir: &Path, current: &str, keep: Option<&Path>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut removed = 0;
    for entry in entries.take(128).flatten() {
        if removed >= 32 {
            break;
        }
        let path = entry.path();
        if keep == Some(path.as_path()) {
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.is_file()
            || meta.file_type().is_symlink()
            || meta.uid() != unsafe { libc::geteuid() }
        {
            continue;
        }
        let Ok(age) = meta
            .modified()
            .and_then(|t| t.elapsed().map_err(io::Error::other))
        else {
            continue;
        };
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let expired = if let Some(token) = name
            .strip_prefix("part-")
            .and_then(|s| s.strip_suffix(".tmp"))
        {
            uuid::Uuid::parse_str(token).is_ok() && age >= Duration::from_secs(86400)
        } else if let Some(stem) = name
            .strip_prefix("MooMole-")
            .and_then(|s| s.strip_suffix(".dmg"))
        {
            if let Some((v, a)) = stem.rsplit_once("-mac-") {
                matches!(a, "arm64" | "x64")
                    && stable(v).is_ok_and(|v| {
                        stable(current)
                            .is_ok_and(|c| v <= c || age >= Duration::from_secs(30 * 86400))
                    })
                    && age >= Duration::from_secs(86400)
            } else {
                false
            }
        } else {
            false
        };
        if expired && fs::remove_file(path).is_ok() {
            removed += 1;
        }
    }
}

async fn maintenance(updates: &Updates, current: &str) -> Result<(), String> {
    let cleanup_due = {
        let mut last = updates.last_cleanup.lock().map_err(err)?;
        let due = last.is_none_or(|t| t.elapsed().is_ok_and(|d| d >= Duration::from_secs(86400)));
        if due {
            *last = Some(SystemTime::now());
        }
        due
    };
    if cleanup_due {
        let keep = updates.state.lock().map_err(err)?.downloaded.clone();
        let current = current.to_owned();
        let _ = tauri::async_runtime::spawn_blocking(move || {
            if let Ok(dir) = crate::mac_update::cache_dir() {
                clean_cache(&dir, &current, keep.as_deref());
            }
            crate::mac_update::clean_completed_stages();
        })
        .await;
    }
    Ok(())
}
#[tauri::command]
pub async fn update_maintenance(app: AppHandle, updates: State<'_, Updates>) -> Result<(), String> {
    let _busy = updates.begin()?;
    maintenance(&updates, &app.package_info().version.to_string()).await
}

#[tauri::command]
pub async fn update_check(
    app: AppHandle,
    updates: State<'_, Updates>,
) -> Result<Option<Available>, String> {
    let _busy = updates.begin()?;
    let current = app.package_info().version.to_string();
    maintenance(&updates, &current).await?;
    let client = client()?;
    let latest: Latest =
        serde_json::from_slice(&bounded(&client, API, 1024 * 1024).await?).map_err(err)?;
    let Some(version) = latest_version(latest, &current)? else {
        *updates.state.lock().map_err(err)? = Store::default();
        return Ok(None);
    };
    let body = bounded(
        &client,
        &asset_url(&version, "restart-update.json"),
        MAX_MANIFEST,
    )
    .await?;
    let signature = bounded(&client, &asset_url(&version, "restart-update.json.sig"), 64).await?;
    let mut available = verify_manifest(&body, &signature, &version, &current)?;
    available.auto_install = crate::mac_update::installed(&current).is_ok();
    let mut store = updates.state.lock().map_err(err)?;
    if store
        .verified
        .as_ref()
        .is_none_or(|v| v.available.asset != available.asset)
    {
        store.downloaded = None;
    }
    store.verified = Some(Verified {
        available: available.clone(),
        body,
        signature,
    });
    Ok(Some(available))
}

// Always report a restarted transfer and its last byte, even on fast connections.
fn progress_due(last: &mut Instant, now: Instant, received: u64, total: u64) -> bool {
    if received != 0 && received != total && now.duration_since(*last) < Duration::from_millis(150)
    {
        return false;
    }
    *last = now;
    true
}

#[tauri::command]
pub async fn update_download(
    app: AppHandle,
    updates: State<'_, Updates>,
) -> Result<String, String> {
    let _busy = updates.begin()?;
    let verified = updates
        .state
        .lock()
        .map_err(err)?
        .verified
        .clone()
        .ok_or("No verified update available")?;
    let asset = verified.available.asset;
    let dir = crate::mac_update::cache_dir()?;
    let target = dir.join(&asset.file_name);
    if target.exists() || fs::symlink_metadata(&target).is_ok() {
        if validate_file(&target, &asset).is_ok() {
            let _ = app.emit("update-progress", (asset.size, asset.size));
            updates.state.lock().map_err(err)?.downloaded = Some(target.clone());
            return Ok(target.to_string_lossy().into_owned());
        }
        let metadata = fs::symlink_metadata(&target).map_err(err)?;
        if !metadata.is_file()
            || metadata.file_type().is_symlink()
            || metadata.uid() != unsafe { libc::geteuid() }
        {
            return Err("Unsafe cached update file".into());
        }
        fs::remove_file(&target).map_err(err)?;
    }
    let part = dir.join(format!("part-{}.tmp", uuid::Uuid::new_v4()));
    let mut file = OpenOptions::new()
        .mode(0o600)
        .create_new(true)
        .write(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(&part)
        .map_err(err)?;
    let result = async {
        let client = client()?;
        let mut last = Instant::now();
        download_verified(&client, &asset, &mut file, |received| {
            if progress_due(&mut last, Instant::now(), received, asset.size) {
                let _ = app.emit("update-progress", (received, asset.size));
            }
        })
        .await?;
        file.sync_all().map_err(err)?;
        // Revalidate the actual on-disk bytes before publishing a ready cache.
        // Mole may have cleared cache files while the download was in flight.
        validate_file(&part, &asset)?;
        fs::rename(&part, &target).map_err(err)?;
        Ok::<(), String>(())
    }
    .await;
    if let Err(e) = result {
        let _ = fs::remove_file(&part);
        return Err(e);
    }
    updates.state.lock().map_err(err)?.downloaded = Some(target.clone());
    Ok(target.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn update_install(
    app: AppHandle,
    updates: State<'_, Updates>,
    gate: State<'_, crate::operation_gate::OperationGate>,
) -> Result<(), String> {
    let _busy = updates.begin()?;
    let permit = gate.update()?;
    let (verified, path) = {
        let store = updates.state.lock().map_err(err)?;
        (
            store.verified.clone().ok_or("No verified update")?,
            store
                .downloaded
                .clone()
                .ok_or("No verified downloaded package")?,
        )
    };
    let current = app.package_info().version.to_string();
    // Keep gate reserved across preparation and until the process exits; no new Mole operation may start.
    tauri::async_runtime::spawn_blocking(move || {
        let checked = verify_manifest(
            &verified.body,
            &verified.signature,
            &verified.available.version,
            &current,
        )?;
        if checked.asset != verified.available.asset {
            return Err("Update selection changed".into());
        }
        validate_file(&path, &checked.asset)
            .map_err(|e| format!("Update package is no longer usable: {e}"))?;
        let mut plan = crate::mac_update::prepare(&path, &verified, &current)?;
        plan.launch()?;
        std::mem::forget(permit);
        app.exit(0);
        Ok(())
    })
    .await
    .map_err(err)?
}

#[tauri::command]
pub fn update_ready(app: AppHandle) {
    if crate::mole::engine_dir(&app).is_ok() {
        crate::mac_update::mark_ready();
    }
}
#[tauri::command]
pub fn update_recovery_notice() -> Option<String> {
    crate::mac_update::recovery_notice()
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};
    #[test]
    fn progress_throttles_chunks_but_reports_restarts_and_completion() {
        let start = Instant::now();
        let mut last = start;
        let mut due =
            |ms, bytes| progress_due(&mut last, start + Duration::from_millis(ms), bytes, 100);
        assert!(due(0, 0));
        assert!(!due(100, 25));
        assert!(due(150, 50));
        assert!(due(155, 0));
        assert!(!due(300, 75));
        assert!(due(301, 100));
    }

    fn fixture(version: &str) -> Vec<u8> {
        let assets = ["arm64","x64"].map(|a|serde_json::json!({"platform":"darwin","architecture":a,"packageType":"dmg","fileName":package_name(version,a),"url":asset_url(version,&package_name(version,a)),"size":3,"sha512":"a".repeat(128)}));
        serde_json::to_vec(&serde_json::json!({"schemaVersion":1,"productId":PRODUCT,"repository":REPO,"tag":format!("v{version}"),"version":version,"commit":"a".repeat(40),"notes":"fixture","assets":assets})).unwrap()
    }
    #[test]
    fn signature_is_product_tag_and_architecture_bound() {
        let key = SigningKey::from_bytes(&[7u8; 32]);
        let body = fixture("0.4.2");
        let sign = |body: &[u8]| key.sign(&[DOMAIN, body].concat()).to_bytes();
        assert!(
            verify_with_key(&body, &sign(&body), "0.4.2", "0.4.1", &key.verifying_key()).is_ok()
        );
        assert!(
            verify_with_key(&body, &sign(&body), "0.4.3", "0.4.1", &key.verifying_key()).is_err()
        );
        assert!(
            verify_with_key(&body, &sign(&body), "0.4.2", "0.4.2", &key.verifying_key()).is_err()
        );
        let mut other: serde_json::Value = serde_json::from_slice(&body).unwrap();
        other["repository"] = "rememberber/MooTool".into();
        let other = serde_json::to_vec(&other).unwrap();
        assert!(verify_with_key(
            &other,
            &sign(&other),
            "0.4.2",
            "0.4.1",
            &key.verifying_key()
        )
        .is_err());
        let mut changed: serde_json::Value = serde_json::from_slice(&body).unwrap();
        changed["assets"][0]["url"] = "https://example.invalid/file.dmg".into();
        let changed = serde_json::to_vec(&changed).unwrap();
        assert!(verify_with_key(
            &changed,
            &sign(&body),
            "0.4.2",
            "0.4.1",
            &key.verifying_key()
        )
        .is_err());
        assert!(verify_with_key(
            &changed,
            &sign(&changed),
            "0.4.2",
            "0.4.1",
            &key.verifying_key()
        )
        .is_err());
        assert!(!allowed_url(
            &reqwest::Url::parse("https://github.com.evil.example/x").unwrap()
        ));
    }
    #[test]
    fn stable_and_hash_checks() {
        assert!(latest_version(
            Latest {
                tag_name: "v0.4.2".into(),
                draft: true,
                prerelease: false
            },
            "0.4.1"
        )
        .is_err());
        assert_eq!(
            latest_version(
                Latest {
                    tag_name: "v0.4.0".into(),
                    draft: false,
                    prerelease: false
                },
                "0.4.1"
            )
            .unwrap(),
            None
        );
        let path = std::env::temp_dir().join(format!("moomole-hash-test-{}", uuid::Uuid::new_v4()));
        fs::write(&path, b"abc").unwrap();
        let mut asset: Asset = serde_json::from_value(
            serde_json::from_slice::<serde_json::Value>(&fixture("0.4.2")).unwrap()["assets"][0]
                .clone(),
        )
        .unwrap();
        asset.sha512 = hex::encode(Sha512::digest(b"abc"));
        assert!(validate_file(&path, &asset).is_ok());
        fs::write(&path, b"abd").unwrap();
        assert!(validate_file(&path, &asset).is_err());
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn transient_retry_status_is_bounded_and_not_validation() {
        for code in [408, 429, 500, 502, 503, 504] {
            assert!(TransferError::status(reqwest::StatusCode::from_u16(code).unwrap()).transient);
        }
        for code in [400, 401, 403, 404, 416, 422] {
            assert!(!TransferError::status(reqwest::StatusCode::from_u16(code).unwrap()).transient);
        }
        assert!(!TransferError::fatal("wrong SHA-512").transient);
        assert_eq!(NETWORK_ATTEMPTS, 3);
    }

    #[test]
    fn resume_requires_a_strong_validator_and_exact_signed_range() {
        use reqwest::{header, StatusCode};
        let mut headers = header::HeaderMap::new();
        for bad in ["W/\"abc\"", "abc", "\"a b\"", "\"a\"b\""] {
            headers.insert(header::ETAG, header::HeaderValue::from_str(bad).unwrap());
            assert!(strong_etag(&headers).is_none(), "{bad}");
        }
        headers.insert(header::ETAG, header::HeaderValue::from_static("\"abc\""));
        let validator = strong_etag(&headers).unwrap();
        headers.insert(
            header::CONTENT_RANGE,
            header::HeaderValue::from_static("bytes 3-9/10"),
        );
        assert_eq!(
            package_response_mode(
                StatusCode::PARTIAL_CONTENT,
                &headers,
                Some(7),
                10,
                3,
                Some(&validator)
            )
            .unwrap(),
            BodyMode::Append
        );
        assert!(
            package_response_mode(StatusCode::PARTIAL_CONTENT, &headers, Some(7), 10, 3, None)
                .is_err()
        );
        assert!(package_response_mode(
            StatusCode::PARTIAL_CONTENT,
            &headers,
            Some(8),
            10,
            3,
            Some(&validator)
        )
        .is_err());
        assert!(package_response_mode(
            StatusCode::PARTIAL_CONTENT,
            &headers,
            Some(7),
            10,
            2,
            Some(&validator)
        )
        .is_err());
        headers.insert(header::ETAG, header::HeaderValue::from_static("\"other\""));
        assert!(package_response_mode(
            StatusCode::PARTIAL_CONTENT,
            &headers,
            Some(7),
            10,
            3,
            Some(&validator)
        )
        .is_err());
        headers.remove(header::CONTENT_RANGE);
        assert_eq!(
            package_response_mode(StatusCode::OK, &headers, Some(10), 10, 3, Some(&validator))
                .unwrap(),
            BodyMode::StartOver
        );
        assert!(
            package_response_mode(StatusCode::OK, &headers, Some(7), 10, 3, Some(&validator))
                .is_err()
        );
        headers.insert(
            header::CONTENT_ENCODING,
            header::HeaderValue::from_static("gzip"),
        );
        assert!(package_response_mode(StatusCode::OK, &headers, Some(10), 10, 0, None).is_err());
    }

    #[test]
    fn cleanup_only_old_owned_update_files() {
        let dir = std::env::temp_dir().join(format!("moomole-clean-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let old = dir.join("MooMole-0.4.0-mac-arm64.dmg");
        let future = dir.join("MooMole-0.4.2-mac-arm64.dmg");
        let partial = dir.join(format!("part-{}.tmp", uuid::Uuid::new_v4()));
        let unrelated = dir.join("personal-backup.dmg");
        let linked = dir.join("MooMole-0.3.0-mac-arm64.dmg");
        for p in [&old, &future, &partial, &unrelated] {
            fs::write(p, b"fixture").unwrap();
            let time = SystemTime::now() - Duration::from_secs(3 * 86400);
            OpenOptions::new()
                .write(true)
                .open(p)
                .unwrap()
                .set_times(fs::FileTimes::new().set_modified(time))
                .unwrap();
        }
        std::os::unix::fs::symlink(&unrelated, &linked).unwrap();
        clean_cache(&dir, "0.4.1", None);
        assert!(!old.exists() && !partial.exists());
        assert!(future.exists() && unrelated.exists() && linked.exists());
        assert_eq!(fs::read(&unrelated).unwrap(), b"fixture");
        fs::remove_dir_all(dir).unwrap();
    }
}
