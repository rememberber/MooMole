//! Signed, stable-release-only updates. Download is safe and silent; restart is explicit.
use ed25519_dalek::{Signature, VerifyingKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha512};
use std::{
    fs::{self, OpenOptions},
    io::{self, Read, Write},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::{Duration, SystemTime},
};
use tauri::{AppHandle, Emitter, State};

pub const PRODUCT: &str = "io.github.rememberber.moomole";
const REPO: &str = "rememberber/MooMole";
const API: &str = "https://api.github.com/repos/rememberber/MooMole/releases/latest";
const DOMAIN: &[u8] = b"moomole-restart-update-v1\n";
const MAX_PACKAGE: u64 = 1024 * 1024 * 1024;
const MAX_MANIFEST: usize = 128 * 1024;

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
async fn response(client: &reqwest::Client, url: &str) -> Result<reqwest::Response, String> {
    if !allowed_url(&reqwest::Url::parse(url).map_err(err)?) {
        return Err("Untrusted update URL".into());
    }
    client
        .get(url)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(err)
}
async fn bounded(client: &reqwest::Client, url: &str, max: usize) -> Result<Vec<u8>, String> {
    let mut r = response(client, url).await?;
    let mut bytes = Vec::new();
    while let Some(chunk) = r.chunk().await.map_err(err)? {
        if chunk.len() > max.saturating_sub(bytes.len()) {
            return Err("Update metadata exceeds size limit".into());
        }
        bytes.extend(chunk);
    }
    Ok(bytes)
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
        let mut r = response(&client()?, &asset.url).await?;
        let mut h = Sha512::new();
        let mut received = 0u64;
        while let Some(chunk) = r.chunk().await.map_err(err)? {
            received = received
                .checked_add(chunk.len() as u64)
                .ok_or("Invalid package length")?;
            if received > asset.size {
                return Err("Downloaded package exceeds signed size".into());
            }
            h.update(&chunk);
            file.write_all(&chunk).map_err(err)?;
            let _ = app.emit("update-progress", (received, asset.size));
        }
        if received != asset.size || hex::encode(h.finalize()) != asset.sha512 {
            return Err(
                "Downloaded package does not match signature-bound size and SHA-512".into(),
            );
        }
        file.sync_all().map_err(err)?;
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
        validate_file(&path, &checked.asset)?;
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
