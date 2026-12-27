//! Standalone Mole CLI metadata and explicit official package-manager handoff.
//! Never execute an arbitrary PATH match to discover a version or overwrite the bundled engine.
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs::{self, OpenOptions},
    io::Read,
    os::unix::fs::{OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    time::Duration,
};

const RELEASE_API: &str = "https://api.github.com/repos/tw93/Mole/releases/latest";
const RELEASE_LIST: &str = "https://api.github.com/repos/tw93/Mole/releases?per_page=20";
const FORMULA_API: &str = "https://formulae.brew.sh/api/formula/mole.json";
const BREW_FORMULA: &str = "homebrew/core/mole";

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Manager {
    Homebrew,
    Script,
    Unknown,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Installation {
    path: String,
    version: Option<String>,
    manager: Manager,
    can_update: bool,
    // Native-only paths are recomputed immediately before launch.
    #[serde(skip)]
    canonical: PathBuf,
    #[serde(skip)]
    brew: Option<PathBuf>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalCli {
    installations: Vec<Installation>,
    brew_path: Option<String>,
}

fn stable(text: &str) -> Option<String> {
    let v = semver::Version::parse(text).ok()?;
    (v.pre.is_empty() && v.build.is_empty() && v.to_string() == text).then(|| v.to_string())
}
fn executable(path: &Path) -> bool {
    fs::metadata(path).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}
fn read_script(path: &Path) -> Option<String> {
    let f = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .ok()?;
    let m = f.metadata().ok()?;
    if !m.is_file() || m.len() > 256 * 1024 {
        return None;
    }
    let mut data = Vec::new();
    f.take(256 * 1024 + 1).read_to_end(&mut data).ok()?;
    if data.len() > 256 * 1024 {
        return None;
    }
    String::from_utf8(data).ok()
}
fn script_version(text: &str) -> Option<String> {
    // The upstream installer itself reads the literal VERSION assignment when
    // probing versions. No local scripts are sourced merely to show settings.
    if !text.starts_with("#!") || !text.contains("Mole") || !text.contains("SCRIPT_DIR") {
        return None;
    }
    let mut candidates = text
        .lines()
        .filter_map(|l| l.strip_prefix("VERSION=\"")?.strip_suffix('"'));
    let v = stable(candidates.next()?)?;
    if candidates.next().is_some() {
        return None;
    }
    Some(v)
}
fn brew_for(prefix: &Path) -> Option<PathBuf> {
    let brew = prefix.join("bin/brew");
    let physical = brew.canonicalize().ok()?;
    let root = prefix.canonicalize().ok()?;
    (physical.starts_with(root) && executable(&brew)).then_some(brew)
}
fn prefixes() -> [PathBuf; 2] {
    if cfg!(target_arch = "aarch64") {
        ["/opt/homebrew".into(), "/usr/local".into()]
    } else {
        ["/usr/local".into(), "/opt/homebrew".into()]
    }
}

fn inspect_cli(path: &Path, home: &Path, roots: &[PathBuf]) -> Option<Installation> {
    if !path.is_absolute() || !executable(path) {
        return None;
    }
    let physical = path.canonicalize().ok()?;
    // A PATH symlink into an app or this source checkout is not a standalone installation.
    if physical.ancestors().any(|p| {
        p.extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("app"))
    }) || physical.ends_with("src-tauri/resources/mole/mole")
    {
        return None;
    }
    let text = read_script(&physical);
    let version = text.as_deref().and_then(script_version);
    let mut manager = Manager::Unknown;
    let mut brew = None;
    for prefix in roots {
        let Ok(root) = prefix.canonicalize() else {
            continue;
        };
        let cellar = root.join("Cellar/mole");
        if let Ok(rest) = physical.strip_prefix(&cellar) {
            // Homebrew Core installs the actual script in libexec/mole and
            // exposes mo/mole via links. Confirm formula layout and ownership.
            let parts: Vec<_> = rest.components().collect();
            if parts.len() == 3
                && parts[1].as_os_str() == "libexec"
                && parts[2].as_os_str() == "mole"
            {
                let receipt = cellar
                    .join(parts[0].as_os_str())
                    .join("INSTALL_RECEIPT.json");
                if version.is_some()
                    && read_script(&receipt)
                        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
                        .and_then(|value| {
                            value
                                .pointer("/source/tap")
                                .and_then(|v| v.as_str())
                                .map(str::to_owned)
                        })
                        .is_some_and(|tap| {
                            matches!(tap.as_str(), "homebrew/core" | "tw93/tap" | "tw93/mole")
                        })
                {
                    manager = Manager::Homebrew;
                    brew = brew_for(prefix);
                    break;
                }
            }
        }
    }
    if manager == Manager::Unknown
        && version.is_some()
        && physical.file_name().is_some_and(|f| f == "mole")
    {
        // Official install.sh places the executable in the selected bin prefix
        // and points SCRIPT_DIR at ~/.config/mole. Never treat another app's
        // bundled or arbitrary custom executable as an independently updatable CLI.
        let dirs = [
            home.join(".local/bin"),
            home.join("bin"),
            PathBuf::from("/usr/local/bin"),
            PathBuf::from("/opt/homebrew/bin"),
        ];
        let allowed = dirs.iter().any(|d| {
            d.canonicalize()
                .ok()
                .is_some_and(|d| physical.parent() == Some(d.as_path()))
        });
        let config = home.join(".config/mole");
        let config_lib = config.join("lib/core/common.sh");
        let pinned = config
            .canonicalize()
            .ok()
            .and_then(|p| p.to_str().map(str::to_owned));
        if allowed
            && config_lib.is_file()
            && pinned.as_deref().is_some_and(|dir| {
                text.as_deref().is_some_and(|s| {
                    s.lines().any(|line| {
                        line == format!("SCRIPT_DIR={dir}")
                            || line == format!("SCRIPT_DIR=\"{dir}\"")
                            || line == format!("SCRIPT_DIR='{dir}'")
                    })
                })
            })
        {
            manager = Manager::Script;
        }
    }
    let can_update = match manager {
        Manager::Homebrew => brew.is_some(),
        Manager::Script => true,
        Manager::Unknown => false,
    };
    Some(Installation {
        path: path.to_string_lossy().into_owned(),
        version,
        manager,
        can_update,
        canonical: physical,
        brew,
    })
}

fn inventory(home: &Path, roots: &[PathBuf]) -> LocalCli {
    let brew_path = roots
        .iter()
        .find_map(|r| brew_for(r))
        .map(|p| p.to_string_lossy().into_owned());
    let mut dirs: Vec<PathBuf> = roots.iter().map(|p| p.join("bin")).collect();
    dirs.extend([home.join(".local/bin"), home.join("bin")]);
    // Find unlinked Homebrew formulae through opt/mole too.
    dirs.extend(roots.iter().map(|p| p.join("opt/mole/bin")));
    if let Some(path) = std::env::var_os("PATH") {
        dirs.extend(
            std::env::split_paths(&path)
                .filter(|p| p.is_absolute())
                .take(32),
        );
    }
    let mut seen = HashSet::new();
    let mut installations = Vec::new();
    for dir in dirs {
        // The actual "mole" script is preferred over a separate alias wrapper.
        let path = dir.join("mole");
        if let Some(entry) = inspect_cli(&path, home, roots) {
            if seen.insert(entry.canonical.clone()) {
                installations.push(entry)
            }
        } else if let Some(entry) = inspect_cli(&dir.join("mo"), home, roots) {
            if seen.insert(entry.canonical.clone()) {
                installations.push(entry)
            }
        }
    }
    // Unlinked formulae may no longer have either bin/mole or opt/mole.
    // Find the newest recognizable installed keg without touching Homebrew state.
    for prefix in roots {
        let Ok(physical_prefix) = prefix.canonicalize() else {
            continue;
        };
        let cellar = physical_prefix.join("Cellar/mole");
        if installations
            .iter()
            .any(|i| i.manager == Manager::Homebrew && i.canonical.starts_with(&cellar))
        {
            continue;
        }
        if let Ok(kegs) = fs::read_dir(&cellar) {
            let latest = kegs
                .take(64)
                .filter_map(Result::ok)
                .filter_map(|keg| inspect_cli(&keg.path().join("libexec/mole"), home, roots))
                .filter(|i| i.manager == Manager::Homebrew)
                .max_by_key(|i| {
                    i.version
                        .as_deref()
                        .and_then(|v| semver::Version::parse(v).ok())
                });
            if let Some(item) = latest.filter(|i| seen.insert(i.canonical.clone())) {
                installations.push(item);
            }
        }
    }
    LocalCli {
        installations,
        brew_path,
    }
}

#[tauri::command]
pub async fn mole_cli_local() -> Result<LocalCli, String> {
    tauri::async_runtime::spawn_blocking(|| inventory(&crate::mole::home(), &prefixes()))
        .await
        .map_err(|e| e.to_string())
}

#[derive(Debug, Deserialize)]
struct Release {
    tag_name: String,
    draft: bool,
    prerelease: bool,
}
#[derive(Debug, Deserialize)]
struct Formula {
    name: String,
    tap: String,
    versions: Versions,
}
#[derive(Debug, Deserialize)]
struct Versions {
    stable: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LatestCli {
    version: Option<String>,
    release_url: Option<String>,
    brew_version: Option<String>,
    release_error: Option<String>,
    brew_error: Option<String>,
}

async fn metadata<T: serde::de::DeserializeOwned>(
    client: &reqwest::Client,
    url: &str,
) -> Result<T, String> {
    let mut r = client
        .get(url)
        .send()
        .await
        .map_err(|_| "Network connection failed".to_string())?;
    if !r.status().is_success() {
        return Err(format!("HTTP {}", r.status().as_u16()));
    }
    let cap = 1024 * 1024;
    if r.content_length().is_some_and(|n| n > cap as u64) {
        return Err("Version metadata too large".into());
    }
    let mut out = Vec::new();
    while let Some(chunk) = r.chunk().await.map_err(|_| "Metadata transfer failed")? {
        if out.len() + chunk.len() > cap {
            return Err("Version metadata too large".into());
        }
        out.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&out).map_err(|_| "Invalid version metadata".into())
}
fn latest_release(r: Release) -> Option<(String, String)> {
    if r.draft || r.prerelease {
        return None;
    }
    let v = stable(
        r.tag_name
            .strip_prefix('V')
            .or_else(|| r.tag_name.strip_prefix('v'))
            .unwrap_or(&r.tag_name),
    )?;
    Some((
        v,
        format!("https://github.com/tw93/Mole/releases/tag/{}", r.tag_name),
    ))
}
fn formula_version(f: Formula) -> Option<String> {
    (f.name == "mole" && f.tap == "homebrew/core")
        .then(|| stable(&f.versions.stable))
        .flatten()
}

#[tauri::command]
pub async fn mole_cli_latest() -> Result<LatestCli, String> {
    let client = reqwest::Client::builder()
        .user_agent("MooMole CLI version check")
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| e.to_string())?;
    // Read the official endpoints independently: if one fails, the other can still be displayed.
    let release = match metadata::<Release>(&client, RELEASE_API).await {
        Ok(release) => match latest_release(release) {
            Some(release) => Ok(release),
            None => metadata::<Vec<Release>>(&client, RELEASE_LIST)
                .await
                .and_then(|releases| {
                    releases
                        .into_iter()
                        .filter_map(latest_release)
                        .max_by_key(|(v, _)| semver::Version::parse(v).ok())
                        .ok_or("No stable macOS Mole release returned".into())
                }),
        },
        Err(e) => Err(e),
    };
    let formula = metadata::<Formula>(&client, FORMULA_API)
        .await
        .and_then(|f| formula_version(f).ok_or("Invalid official Homebrew formula".into()));
    Ok(LatestCli {
        version: release.as_ref().ok().map(|x| x.0.clone()),
        release_url: release.as_ref().ok().map(|x| x.1.clone()),
        brew_version: formula.as_ref().ok().cloned(),
        release_error: release.err(),
        brew_error: formula.err(),
    })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Install,
    Update,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManageRequest {
    action: Action,
    manager: Manager,
    path: String,
    version: Option<String>,
}

pub struct CliCommand {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub homebrew: bool,
}
fn command_for(request: &ManageRequest, local: &LocalCli) -> Result<CliCommand, String> {
    match request.action {
        Action::Install => {
            if request.manager != Manager::Homebrew
                || !local.installations.is_empty()
                || request.version.is_some()
                || local.brew_path.as_deref() != Some(&request.path)
            {
                return Err("Local Mole installation changed; refresh before installing.".into());
            }
            Ok(CliCommand {
                program: request.path.clone().into(),
                args: vec!["install".into(), BREW_FORMULA.into()],
                homebrew: true,
            })
        }
        Action::Update => {
            let item = local
                .installations
                .iter()
                .find(|i| {
                    i.path == request.path
                        && i.manager == request.manager
                        && i.version == request.version
                        && i.can_update
                        && i.version.is_some()
                })
                .ok_or("Local Mole installation changed or is not a supported update target.")?;
            match item.manager {
                Manager::Homebrew => Ok(CliCommand {
                    program: item.brew.clone().ok_or("Homebrew unavailable")?,
                    args: vec!["upgrade".into(), BREW_FORMULA.into()],
                    homebrew: true,
                }),
                Manager::Script => Ok(CliCommand {
                    program: item.canonical.clone(),
                    args: vec!["update".into()],
                    homebrew: false,
                }),
                Manager::Unknown => Err("Unsupported CLI installation".into()),
            }
        }
    }
}
pub fn manage_command(request: &ManageRequest) -> Result<CliCommand, String> {
    command_for(request, &inventory(&crate::mole::home(), &prefixes()))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn versions_are_literal_and_only_stable_cli_release_is_accepted() {
        assert_eq!(
            script_version("#!/bin/bash\n# Mole\nSCRIPT_DIR=foo\nVERSION=\"1.65.0\"\n"),
            Some("1.65.0".into())
        );
        assert!(script_version("#!/bin/bash\nVERSION=\"1.0.0\"\n").is_none());
        assert!(
            script_version("#!/bin/bash\n# Mole\nSCRIPT_DIR=foo\nVERSION=\"1.0.0-dev\"\n")
                .is_none()
        );
        assert_eq!(
            latest_release(Release {
                tag_name: "V1.78.0".into(),
                draft: false,
                prerelease: false
            })
            .unwrap()
            .0,
            "1.78.0"
        );
        for tag in ["v1.0.0-windows", "v1.2.0-beta", "main", "v1.2.0+build"] {
            assert!(latest_release(Release {
                tag_name: tag.into(),
                draft: false,
                prerelease: false
            })
            .is_none());
        }
        assert!(latest_release(Release {
            tag_name: "V1.0.0".into(),
            draft: true,
            prerelease: false
        })
        .is_none());
        assert!(formula_version(Formula {
            name: "mole-app".into(),
            tap: "homebrew/cask".into(),
            versions: Versions {
                stable: "1.0.0".into()
            }
        })
        .is_none());
    }
    #[test]
    fn only_fresh_explicit_official_command_is_constructed() {
        let empty = LocalCli {
            installations: vec![],
            brew_path: Some("/opt/homebrew/bin/brew".into()),
        };
        let install = ManageRequest {
            action: Action::Install,
            manager: Manager::Homebrew,
            path: "/opt/homebrew/bin/brew".into(),
            version: None,
        };
        assert_eq!(
            command_for(&install, &empty).unwrap().args,
            ["install", "homebrew/core/mole"]
        );
        let forged = ManageRequest {
            path: "/bin/sh".into(),
            ..install
        };
        assert!(command_for(&forged, &empty).is_err());
        let entry = Installation {
            path: "/usr/local/bin/mole".into(),
            version: Some("1.65.0".into()),
            manager: Manager::Script,
            can_update: true,
            canonical: "/usr/local/bin/mole".into(),
            brew: None,
        };
        let local = LocalCli {
            installations: vec![entry],
            brew_path: empty.brew_path,
        };
        let request = ManageRequest {
            action: Action::Update,
            manager: Manager::Script,
            path: "/usr/local/bin/mole".into(),
            version: Some("1.65.0".into()),
        };
        assert_eq!(command_for(&request, &local).unwrap().args, ["update"]);
        let stale = ManageRequest {
            version: Some("1.64.0".into()),
            ..request
        };
        assert!(command_for(&stale, &local).is_err());
    }
    #[test]
    fn detects_supported_installations_without_executing_their_entrypoint() {
        let temp =
            std::env::temp_dir().join(format!("moomole-cli-fixture-{}", uuid::Uuid::new_v4()));
        struct Cleanup(PathBuf);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.0);
            }
        }
        fs::create_dir(&temp).unwrap();
        let _cleanup = Cleanup(temp.clone());
        let home = temp.join("home");
        let prefix = temp.join("brew");
        let config = home.join(".config/mole");
        fs::create_dir_all(config.join("lib/core")).unwrap();
        fs::write(config.join("lib/core/common.sh"), "# fixture").unwrap();
        let dir = home.join(".local/bin");
        fs::create_dir_all(&dir).unwrap();
        let manual = dir.join("mole");
        fs::write(
            &manual,
            format!(
                "#!/bin/bash\n# Mole fixture\nSCRIPT_DIR={}\nVERSION=\"1.65.0\"\nexit 91\n",
                config.canonicalize().unwrap().display()
            ),
        )
        .unwrap();
        fs::set_permissions(&manual, fs::Permissions::from_mode(0o755)).unwrap();
        let item = inspect_cli(&manual, &home, std::slice::from_ref(&prefix)).unwrap();
        assert_eq!(item.manager, Manager::Script);
        assert_eq!(item.version.as_deref(), Some("1.65.0"));
        assert!(item.can_update);
        let bin = prefix.join("bin");
        let keg = prefix.join("Cellar/mole/1.78.0");
        let lib = keg.join("libexec");
        fs::create_dir_all(&bin).unwrap();
        fs::create_dir_all(&lib).unwrap();
        let brew = bin.join("brew");
        fs::write(&brew, "#!/bin/bash\nexit 92\n").unwrap();
        fs::set_permissions(&brew, fs::Permissions::from_mode(0o755)).unwrap();
        let installed = lib.join("mole");
        fs::write(
            &installed,
            "#!/bin/bash\n# Mole fixture\nSCRIPT_DIR=fixture\nVERSION=\"1.78.0\"\nexit 93\n",
        )
        .unwrap();
        fs::set_permissions(&installed, fs::Permissions::from_mode(0o755)).unwrap();
        fs::write(
            keg.join("INSTALL_RECEIPT.json"),
            r#"{"source":{"tap":"homebrew/core"}}"#,
        )
        .unwrap();
        std::os::unix::fs::symlink(&installed, bin.join("mole")).unwrap();
        let item = inspect_cli(&bin.join("mole"), &home, std::slice::from_ref(&prefix)).unwrap();
        assert_eq!(item.manager, Manager::Homebrew);
        assert_eq!(item.version.as_deref(), Some("1.78.0"));
        assert!(item.can_update);
        fs::write(
            keg.join("INSTALL_RECEIPT.json"),
            r#"{"source":{"tap":"someone/other"}}"#,
        )
        .unwrap();
        let item = inspect_cli(&bin.join("mole"), &home, std::slice::from_ref(&prefix)).unwrap();
        assert_eq!(item.manager, Manager::Unknown);
        assert!(!item.can_update);
    }

    #[test]
    #[ignore = "explicit read-only live official version and local inventory check"]
    fn live_readonly_cli_metadata() {
        let local = tauri::async_runtime::block_on(mole_cli_local()).unwrap();
        let latest = tauri::async_runtime::block_on(mole_cli_latest()).unwrap();
        println!(
            "Detected standalone installations: {}",
            local.installations.len()
        );
        println!(
            "Official stable: {:?}, Homebrew stable: {:?}",
            latest.version, latest.brew_version
        );
        assert!(latest.version.is_some(), "{:?}", latest.release_error);
        assert!(latest.brew_version.is_some(), "{:?}", latest.brew_error);
    }
}
