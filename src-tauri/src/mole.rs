//! Locates the bundled Mole CLI and runs its read-only JSON commands.

use serde::Deserialize;
use serde_json::Value;
use std::{
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
};
use tauri::{AppHandle, Manager, State};

pub const PATH_ENV: &str = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";

pub fn engine_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let mut candidates = Vec::new();
    if let Ok(dir) = app.path().resource_dir() {
        candidates.push(dir.join("mole"));
    }
    if cfg!(debug_assertions) {
        candidates.push(Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/mole"));
    }
    candidates
        .into_iter()
        .find(|dir| dir.join("mole").is_file())
        .ok_or_else(|| "Mole engine not found. Run `npm run engine`.".into())
}

pub fn home() -> PathBuf {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| "/".into())
}

/// Read-only queries. Each maps to exactly one Mole command line.
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Query {
    /// `mole uninstall --list` (JSON when stdout is not a TTY)
    Apps,
    /// `mole analyze --json [path]`
    Analyze { path: Option<String> },
    /// `mole history --json --limit N`
    History { limit: u32 },
    /// `mole status --json`
    Status,
}

impl Query {
    fn args(&self) -> Result<Vec<String>, String> {
        Ok(match self {
            Query::Apps => vec!["uninstall".into(), "--list".into()],
            Query::Analyze { path } => {
                let mut args = vec!["analyze".into(), "--json".into()];
                if let Some(path) = path {
                    if !path.starts_with('/') || !Path::new(path).exists() {
                        return Err(format!("Invalid path: {path}"));
                    }
                    args.push(path.clone());
                }
                args
            }
            Query::History { limit } => vec![
                "history".into(),
                "--json".into(),
                "--limit".into(),
                (*limit).clamp(1, 200).to_string(),
            ],
            Query::Status => vec!["status".into(), "--json".into()],
        })
    }

    fn cancellable(&self) -> bool {
        matches!(self, Query::Analyze { .. })
    }
}

/// PID of the running analyze scan, so a new navigation can stop the old one.
#[derive(Default)]
pub struct Scans(Mutex<Option<u32>>);

fn kill_pid(pid: u32) {
    let _ = Command::new("/bin/kill").arg(pid.to_string()).status();
}

#[tauri::command]
pub async fn query(
    app: AppHandle,
    scans: State<'_, Scans>,
    gate: State<'_, crate::operation_gate::OperationGate>,
    query: Query,
) -> Result<Value, String> {
    let permit = gate.operation()?;
    let engine = engine_dir(&app)?;
    let args = query.args()?;
    let child = Command::new(engine.join("mole"))
        .args(&args)
        .current_dir(home())
        .env("PATH", PATH_ENV)
        .env("NO_COLOR", "1")
        .env("TERM", "dumb")
        .env("LANG", "en_US.UTF-8")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to start Mole: {e}"))?;
    if query.cancellable() {
        if let Some(old) = scans.0.lock().unwrap().replace(child.id()) {
            kill_pid(old);
        }
    }
    let pid = child.id();
    let output = tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        child.wait_with_output()
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;
    if query.cancellable() {
        let mut current = scans.0.lock().unwrap();
        if *current == Some(pid) {
            *current = None;
        }
    }
    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        let tail: String = err.lines().rev().take(5).collect::<Vec<_>>().join("\n");
        return Err(if tail.trim().is_empty() {
            format!("mole {} exited with {}", args.join(" "), output.status)
        } else {
            tail
        });
    }
    serde_json::from_slice(&output.stdout).map_err(|e| format!("Unexpected Mole output: {e}"))
}

#[tauri::command]
pub fn cancel_scan(scans: State<'_, Scans>) {
    if let Some(pid) = scans.0.lock().unwrap().take() {
        kill_pid(pid);
    }
}

#[tauri::command]
pub fn engine_info(app: AppHandle) -> Result<Value, String> {
    let dir = engine_dir(&app)?;
    let manifest: Value = std::fs::read(dir.join("UPSTREAM.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or(Value::Null);
    Ok(serde_json::json!({
        "version": manifest["version"],
        "revision": manifest["revision"],
        "path": dir,
    }))
}

#[tauri::command]
pub fn reveal(path: String) -> Result<(), String> {
    if !path.starts_with('/') || !Path::new(&path).exists() {
        return Err("Path does not exist".into());
    }
    Command::new("/usr/bin/open")
        .arg("-R")
        .arg(path)
        .status()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn open_trash() -> Result<(), String> {
    Command::new("/usr/bin/open")
        .arg(home().join(".Trash"))
        .status()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn open_link(url: String) -> Result<(), String> {
    if !url.starts_with("https://") {
        return Err("Only https links are allowed".into());
    }
    Command::new("/usr/bin/open")
        .arg(url)
        .status()
        .map_err(|e| e.to_string())?;
    Ok(())
}
