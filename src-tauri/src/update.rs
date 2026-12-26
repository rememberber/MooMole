//! Manual DMG updates: read the release manifest, download the matching DMG,
//! verify byte size and SHA-512, then open it for the user to drag-install.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha512};
use std::{io::Write, path::PathBuf, sync::Mutex};
use tauri::{AppHandle, Emitter, Manager, State};

const FEED: &str = "https://raw.githubusercontent.com/rememberber/MooMole/main/update-manifest.json";
const PRODUCT: &str = "io.github.rememberber.moomole";
const MAX_PACKAGE: u64 = 1024 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    product_id: String,
    releases: Vec<Release>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Release {
    version: String,
    #[serde(default)]
    notes: String,
    #[serde(default)]
    release_url: String,
    #[serde(default)]
    assets: Vec<Asset>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Asset {
    platform: String,
    architecture: String,
    package_type: String,
    file_name: String,
    url: String,
    size: u64,
    sha512: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Available {
    version: String,
    notes: String,
    release_url: String,
    asset: Asset,
}

#[derive(Default)]
pub struct Updates {
    available: Mutex<Option<Available>>,
    downloaded: Mutex<Option<PathBuf>>,
}

fn arch() -> &'static str {
    if cfg!(target_arch = "aarch64") {
        "arm64"
    } else {
        "x64"
    }
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(concat!("MooMole/", env!("CARGO_PKG_VERSION")))
        .https_only(true)
        .build()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn update_check(app: AppHandle, updates: State<'_, Updates>) -> Result<Option<Available>, String> {
    let current = semver::Version::parse(&app.package_info().version.to_string()).map_err(|e| e.to_string())?;
    let body = client()?
        .get(FEED)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| format!("Update check failed: {e}"))?
        .bytes()
        .await
        .map_err(|e| format!("Update check failed: {e}"))?;
    let manifest: Manifest =
        serde_json::from_slice(&body).map_err(|e| format!("Invalid update manifest: {e}"))?;
    if manifest.product_id != PRODUCT {
        return Err("Update manifest belongs to another product".into());
    }
    let best = manifest
        .releases
        .into_iter()
        .filter_map(|r| semver::Version::parse(&r.version).ok().map(|v| (v, r)))
        .filter(|(v, _)| v.pre.is_empty() && *v > current)
        .filter_map(|(v, r)| {
            let asset = r
                .assets
                .iter()
                .find(|a| a.platform == "darwin" && a.architecture == arch() && a.package_type == "dmg")?
                .clone();
            Some((v, Available { version: r.version, notes: r.notes, release_url: r.release_url, asset }))
        })
        .max_by(|a, b| a.0.cmp(&b.0))
        .map(|(_, a)| a);
    *updates.available.lock().unwrap() = best.clone();
    Ok(best)
}

#[tauri::command]
pub async fn update_download(app: AppHandle, updates: State<'_, Updates>) -> Result<String, String> {
    let available = updates.available.lock().unwrap().clone().ok_or("No update available")?;
    let asset = available.asset;
    if asset.size == 0 || asset.size > MAX_PACKAGE || !asset.url.starts_with("https://") {
        return Err("Invalid update package".into());
    }
    let name = std::path::Path::new(&asset.file_name)
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| n.ends_with(".dmg"))
        .ok_or("Invalid package name")?
        .to_string();
    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("updates");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let target = dir.join(&name);
    let part = dir.join(format!("{name}.part"));

    let mut response = client()?
        .get(&asset.url)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| format!("Download failed: {e}"))?;
    let mut file = std::fs::File::create(&part).map_err(|e| e.to_string())?;
    let mut hasher = Sha512::new();
    let mut received: u64 = 0;
    let result: Result<(), String> = async {
        while let Some(chunk) = response.chunk().await.map_err(|e| format!("Download failed: {e}"))? {
            received += chunk.len() as u64;
            if received > asset.size {
                return Err("Downloaded file is larger than expected".into());
            }
            hasher.update(&chunk);
            file.write_all(&chunk).map_err(|e| e.to_string())?;
            let _ = app.emit("update-progress", (received, asset.size));
        }
        if received != asset.size {
            return Err("Downloaded size does not match".into());
        }
        if hex::encode(hasher.finalize()) != asset.sha512.to_lowercase() {
            return Err("SHA-512 checksum does not match".into());
        }
        file.sync_all().map_err(|e| e.to_string())?;
        std::fs::rename(&part, &target).map_err(|e| e.to_string())
    }
    .await;
    if let Err(e) = result {
        let _ = std::fs::remove_file(&part);
        return Err(e);
    }
    *updates.downloaded.lock().unwrap() = Some(target.clone());
    Ok(target.to_string_lossy().into_owned())
}

/// Opens the verified DMG and quits so the user can replace the app.
#[tauri::command]
pub fn update_install(
    app: AppHandle,
    updates: State<'_, Updates>,
    term: State<'_, crate::term::Terminal>,
) -> Result<(), String> {
    if term.busy() {
        return Err("A task is still running. Wait for it to finish first.".into());
    }
    let path = updates.downloaded.lock().unwrap().clone().ok_or("No downloaded update")?;
    let status = std::process::Command::new("/usr/bin/open").arg(&path).status().map_err(|e| e.to_string())?;
    if !status.success() {
        return Err("Could not open the DMG".into());
    }
    app.exit(0);
    Ok(())
}
