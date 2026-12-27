//! Locates the bundled Mole CLI and runs its read-only JSON commands.

use serde::Deserialize;
use serde_json::Value;
use std::{
    collections::HashMap,
    ffi::OsStr,
    fs::{self, DirBuilder, OpenOptions},
    io::{self, Cursor, Read},
    os::{
        fd::AsRawFd,
        unix::{
            fs::{DirBuilderExt, OpenOptionsExt},
            process::CommandExt,
        },
    },
    path::{Path, PathBuf},
    process::{Child, Command, ExitStatus, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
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

/// Do not inherit internal CLI control/test switches or shell startup hooks
/// from a process that happened to launch MooMole. Normal user configuration
/// (HOME, legitimate environment, Mole's on-disk whitelist) stays intact.
pub fn internal_env(key: &OsStr) -> bool {
    let key = key.to_string_lossy();
    key.starts_with("MOLE_")
        || key.starts_with("_MOLE_")
        || key.starts_with("BASH_FUNC_")
        || matches!(
            key.as_ref(),
            "BASH_ENV" | "ENV" | "SHELLOPTS" | "BASHOPTS" | "MO_DEBUG" | "MO_TEST_MODE"
        )
}

pub fn nonblocking(fd: std::os::fd::RawFd) -> io::Result<()> {
    // The descriptor belongs to our own pipe/PTY, and remains owned until
    // after the nonblocking event loop has completed.
    let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
    if flags == -1 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } == -1 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/// Read-only queries. Each maps to exactly one Mole command line.
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Query {
    Apps,
    Analyze { path: Option<String> },
    History { limit: u32 },
    Status,
}

#[derive(Clone, Copy, Hash, PartialEq, Eq)]
enum Kind {
    Apps,
    Analyze,
    History,
    Status,
    ChooseDirectory,
}

impl Query {
    fn kind(&self) -> Kind {
        match self {
            Query::Apps => Kind::Apps,
            Query::Analyze { .. } => Kind::Analyze,
            Query::History { .. } => Kind::History,
            Query::Status => Kind::Status,
        }
    }

    fn args(&self) -> Result<Vec<String>, String> {
        Ok(match self {
            Query::Apps => vec!["uninstall".into(), "--list".into()],
            Query::Analyze { path } => {
                let mut args = vec!["analyze".into(), "--json".into()];
                if let Some(path) = path {
                    if !Path::new(path).is_absolute() || !Path::new(path).exists() {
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

    fn timeout(&self) -> Duration {
        Duration::from_secs(match self.kind() {
            Kind::Apps => 120,
            Kind::Analyze => 180,
            Kind::Status => 25,
            Kind::History => 30,
            Kind::ChooseDirectory => 300,
        })
    }
}

/// Cooperative cancellation belongs to the invocation, never to a remembered
/// PID. Read-only workers own and reap their children themselves.
#[derive(Clone, Default)]
pub struct Scans {
    active: Arc<Mutex<HashMap<Kind, Arc<AtomicBool>>>>,
    analyze: Arc<Mutex<()>>,
    icon_inventory: Arc<Mutex<HashMap<String, String>>>,
    icons: Arc<AtomicUsize>,
}

pub(crate) struct ReadLease {
    scans: Scans,
    kind: Kind,
    pub(crate) cancelled: Arc<AtomicBool>,
}

impl Scans {
    fn begin(&self, kind: Kind) -> Result<ReadLease, String> {
        let mut active = self.active.lock().map_err(|_| "Query state unavailable")?;
        if let Some(previous) = active.get(&kind) {
            if kind != Kind::Analyze {
                return Err("This Mole query is already running. Please wait.".into());
            }
            previous.store(true, Ordering::Release);
        }
        let cancelled = Arc::new(AtomicBool::new(false));
        active.insert(kind, cancelled.clone());
        Ok(ReadLease {
            scans: self.clone(),
            kind,
            cancelled,
        })
    }

    pub(crate) fn app_list(&self) -> Result<ReadLease, String> {
        self.begin(Kind::Apps)
    }

    fn remember_icon_inventory(&self, inventory: &Value) {
        let mut trusted = HashMap::new();
        if let Some(rows) = inventory.as_array() {
            for row in rows.iter().take(10_000) {
                if let (Some(path), Some(bundle)) = (
                    row.get("path").and_then(Value::as_str),
                    row.get("bundle_id").and_then(Value::as_str),
                ) {
                    if Path::new(path).is_absolute() && !bundle.is_empty() {
                        trusted.insert(path.to_owned(), bundle.to_owned());
                    }
                }
            }
        }
        if let Ok(mut cache) = self.icon_inventory.lock() {
            *cache = trusted;
        }
    }

    fn cancel(&self) {
        if let Ok(active) = self.active.lock() {
            if let Some(scan) = active.get(&Kind::Analyze) {
                scan.store(true, Ordering::Release);
            }
        }
    }
}

impl Drop for ReadLease {
    fn drop(&mut self) {
        if let Ok(mut active) = self.scans.active.lock() {
            // A completed old scan must never clear a newer scan.
            if active
                .get(&self.kind)
                .is_some_and(|entry| Arc::ptr_eq(entry, &self.cancelled))
            {
                active.remove(&self.kind);
            }
        }
    }
}

struct OwnedChild {
    child: Child,
    status: Option<ExitStatus>,
    wait_lost: bool,
}

impl OwnedChild {
    fn poll(&mut self) -> io::Result<Option<ExitStatus>> {
        if self.status.is_none() {
            self.status = match self.child.try_wait() {
                Ok(status) => status,
                Err(e) => {
                    // ECHILD means ownership was lost; never signal a
                    // potentially recycled PID in that case.
                    self.wait_lost = e.raw_os_error() == Some(libc::ECHILD);
                    return Err(e);
                }
            };
        }
        Ok(self.status)
    }
}

impl Drop for OwnedChild {
    fn drop(&mut self) {
        if self.status.is_none() && !self.wait_lost {
            // Give read-only Mole scripts time to clean their own temporary
            // scanner state before escalation. The child remains owned until
            // this worker reaps it; no remembered PID crosses invocations.
            unsafe {
                libc::kill(-(self.child.id() as libc::pid_t), libc::SIGTERM);
            }
            let deadline = Instant::now() + Duration::from_millis(300);
            while Instant::now() < deadline {
                if self.poll().is_ok_and(|status| status.is_some()) || self.wait_lost {
                    return;
                }
                thread::sleep(Duration::from_millis(15));
            }
            if !self.wait_lost && self.status.is_none() {
                unsafe {
                    libc::kill(-(self.child.id() as libc::pid_t), libc::SIGKILL);
                }
                let _ = self.child.kill();
                let _ = self.child.wait();
            }
        }
    }
}

const MAX_STDOUT: usize = 32 * 1024 * 1024;
const MAX_STDERR: usize = 256 * 1024;

fn drain(mut reader: impl Read, output: &mut Vec<u8>, max: usize) -> Result<bool, String> {
    let mut buf = [0u8; 8192];
    for _ in 0..16 {
        match reader.read(&mut buf) {
            Ok(0) => return Ok(true),
            Ok(n) => {
                if output.len() + n > max {
                    return Err("Mole query output exceeds its safety limit.".into());
                }
                output.extend_from_slice(&buf[..n]);
            }
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => return Ok(false),
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e.to_string()),
        }
    }
    Ok(false)
}

fn run_command(
    mut command: Command,
    timeout: Duration,
    cancelled: impl Fn() -> bool,
) -> Result<(ExitStatus, Vec<u8>, Vec<u8>), String> {
    if cancelled() {
        return Err("Mole query cancelled.".into());
    }
    let child = command
        .process_group(0)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to start Mole: {e}"))?;
    let mut owned = OwnedChild {
        child,
        status: None,
        wait_lost: false,
    };
    let mut stdout = owned.child.stdout.take().ok_or("Mole stdout unavailable")?;
    let mut stderr = owned.child.stderr.take().ok_or("Mole stderr unavailable")?;
    nonblocking(stdout.as_raw_fd()).map_err(|e| e.to_string())?;
    nonblocking(stderr.as_raw_fd()).map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    let mut err = Vec::new();
    let (mut out_eof, mut err_eof) = (false, false);
    let deadline = Instant::now() + timeout;
    let mut drain_deadline = None;
    loop {
        if cancelled() {
            return Err("Mole query cancelled.".into());
        }
        if Instant::now() >= deadline {
            return Err("Mole query timed out.".into());
        }
        if !out_eof {
            out_eof = drain(&mut stdout, &mut out, MAX_STDOUT)?;
        }
        if !err_eof {
            err_eof = drain(&mut stderr, &mut err, MAX_STDERR)?;
        }
        if let Some(status) = owned.poll().map_err(|e| e.to_string())? {
            if out_eof && err_eof {
                return Ok((status, out, err));
            }
            let end = drain_deadline.get_or_insert_with(|| Instant::now() + Duration::from_secs(2));
            if Instant::now() >= *end {
                return Err("Mole query did not close its output pipes.".into());
            }
        }
        thread::sleep(Duration::from_millis(15));
    }
}

pub(crate) fn run_readonly(
    engine: &Path,
    query: Query,
    cancelled: impl Fn() -> bool,
) -> Result<Value, String> {
    let args = query.args()?;
    let mut command = Command::new(engine.join("mole"));
    for (key, _) in std::env::vars_os() {
        if internal_env(&key) {
            command.env_remove(key);
        }
    }
    command
        .args(&args)
        .current_dir(home())
        .env("PATH", PATH_ENV)
        .env("NO_COLOR", "1")
        .env("TERM", "dumb")
        .env("LANG", "en_US.UTF-8")
        .env("LC_ALL", "en_US.UTF-8");
    let (status, stdout, stderr) = run_command(command, query.timeout(), cancelled)?;
    if !status.success() {
        let err = String::from_utf8_lossy(&stderr);
        let tail: String = err
            .lines()
            .rev()
            .take(5)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join("\n");
        return Err(if tail.trim().is_empty() {
            format!("mole {} exited with {}", args.join(" "), status)
        } else {
            tail
        });
    }
    serde_json::from_slice(&stdout).map_err(|e| format!("Unexpected Mole output: {e}"))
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
    let lease = scans.begin(query.kind())?;
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        // While an old analyze invocation is cooperatively cancelling, newer
        // requests queue here; superseded requests never launch a child.
        let scan_lock = lease.scans.analyze.clone();
        let _scan_serial = if lease.kind == Kind::Analyze {
            Some(scan_lock.lock().map_err(|_| "Scan state unavailable")?)
        } else {
            None
        };
        let result = run_readonly(&engine, query, || lease.cancelled.load(Ordering::Acquire))?;
        if lease.kind == Kind::Apps {
            lease.scans.remember_icon_inventory(&result);
        }
        Ok(result)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn cancel_scan(scans: State<'_, Scans>) {
    scans.cancel();
}

// Standard Additions displays the system folder picker without targeting
// Finder/System Events. The prompt is always an argv value, never script source.
const CHOOSE_DIRECTORY_SCRIPT: &str = r#"
on run argv
    try
        set selectedFolder to choose folder with prompt (item 1 of argv)
        return POSIX path of selectedFolder
    on error errMessage number errNumber
        if errNumber is -128 then return ""
        error errMessage number errNumber
    end try
end run
"#;

fn directory_result(stdout: Vec<u8>) -> Result<Option<String>, String> {
    let path = String::from_utf8(stdout).map_err(|_| "Invalid directory path")?;
    // osascript appends exactly one output newline.
    let path = path.strip_suffix('\n').unwrap_or(&path);
    if path.is_empty() {
        return Ok(None);
    }
    if path.len() > 4096
        || path.chars().any(char::is_control)
        || !Path::new(path).is_absolute()
        || !Path::new(path).is_dir()
    {
        return Err("Choose an accessible absolute directory.".into());
    }
    Ok(Some(path.to_owned()))
}

#[tauri::command]
pub async fn choose_directory(
    scans: State<'_, Scans>,
    gate: State<'_, crate::operation_gate::OperationGate>,
    prompt: String,
) -> Result<Option<String>, String> {
    if prompt.is_empty() || prompt.len() > 512 || prompt.chars().any(char::is_control) {
        return Err("Invalid folder chooser prompt.".into());
    }
    let permit = gate.operation()?;
    let lease = scans.begin(Kind::ChooseDirectory)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        let _lease = lease;
        let mut command = Command::new("/usr/bin/osascript");
        command.args(["-e", CHOOSE_DIRECTORY_SCRIPT, "--", &prompt]);
        let (status, stdout, _) = run_command(command, Duration::from_secs(300), || false)?;
        if !status.success() {
            return Err("Could not open the macOS folder chooser. Enter a path directly.".into());
        }
        directory_result(stdout)
    })
    .await
    .map_err(|e| e.to_string())?
}

struct IconPermit(Arc<AtomicUsize>);
impl Drop for IconPermit {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

struct IconTemp(PathBuf);
impl IconTemp {
    fn new() -> io::Result<Self> {
        let path = std::env::temp_dir().join(format!("moomole-icon-{}", uuid::Uuid::new_v4()));
        DirBuilder::new().mode(0o700).create(&path)?;
        Ok(Self(path))
    }
}
impl Drop for IconTemp {
    fn drop(&mut self) {
        // This unique private directory was created by this invocation only.
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn bounded_file(path: &Path, max: usize) -> Option<Vec<u8>> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > max as u64 {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(max as u64 + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() <= max).then_some(bytes)
}

fn icon_file(path: &Path, bundle_id: &str) -> Option<(Vec<u8>, String)> {
    if !path.is_absolute()
        || !path.extension()?.to_str()?.eq_ignore_ascii_case("app")
        || bundle_id.is_empty()
    {
        return None;
    }
    let root = path.canonicalize().ok()?;
    if !root.is_dir() || !root.extension()?.to_str()?.eq_ignore_ascii_case("app") {
        return None;
    }
    let info = root.join("Contents/Info.plist");
    let resources = root.join("Contents/Resources");
    // Do not follow a bundle's metadata or resource directory outside the app.
    // A symlinked icon is left as an ordinary generic icon.
    if info.canonicalize().ok()? != info || resources.canonicalize().ok()? != resources {
        return None;
    }
    let plist = plist::Value::from_reader(Cursor::new(bounded_file(&info, 512 * 1024)?)).ok()?;
    let dict = plist.as_dictionary()?;
    if dict.get("CFBundleIdentifier")?.as_string()? != bundle_id {
        return None;
    }
    let file = dict
        .get("CFBundleIconFile")
        .or_else(|| dict.get("CFBundleIconName"))?
        .as_string()?;
    if file.is_empty()
        || file == "."
        || file == ".."
        || file
            .chars()
            .any(|c| c.is_control() || c == '/' || c == '\\')
    {
        return None;
    }
    let mut icon = resources.join(file);
    if icon.extension().is_none() {
        icon.set_extension("icns");
    }
    let ext = icon.extension()?.to_str()?.to_ascii_lowercase();
    if !matches!(ext.as_str(), "icns" | "png") || icon.canonicalize().ok()? != icon {
        return None;
    }
    let bytes = bounded_file(&icon, 10 * 1024 * 1024)?;
    if ext == "png" && !png_size_is_bounded(&bytes, 4096) {
        return None;
    }
    if ext == "icns"
        && (bytes.len() < 8
            || &bytes[..4] != b"icns"
            || u32::from_be_bytes(bytes[4..8].try_into().ok()?) as usize != bytes.len())
    {
        return None;
    }
    Some((bytes, ext))
}

fn png_size_is_bounded(png: &[u8], max: u32) -> bool {
    if png.len() < 24 || &png[..8] != b"\x89PNG\r\n\x1a\n" || &png[12..16] != b"IHDR" {
        return false;
    }
    let width = u32::from_be_bytes(png[16..20].try_into().unwrap());
    let height = u32::from_be_bytes(png[20..24].try_into().unwrap());
    width > 0 && width <= max && height > 0 && height <= max
}

fn load_icon(path: &Path, bundle_id: &str) -> Option<Vec<u8>> {
    let (bytes, ext) = icon_file(path, bundle_id)?;
    let temp = IconTemp::new().ok()?;
    let input = temp.0.join(format!("input.{ext}"));
    let output = temp.0.join("output.png");
    // Decode only the bounded, private copy. sips is the system image tool,
    // launched without a shell or application code, with a four-second limit.
    fs::write(&input, bytes).ok()?;
    let mut command = Command::new("/usr/bin/sips");
    command
        .args(["-s", "format", "png", "-Z", "64"])
        .arg(&input)
        .arg("--out")
        .arg(&output);
    let (status, _, _) = run_command(command, Duration::from_secs(4), || false).ok()?;
    if !status.success() {
        return None;
    }
    let png = bounded_file(&output, 128 * 1024)?;
    png_size_is_bounded(&png, 64).then_some(png)
}

/// Only icons in the last successful native application inventory may be
/// fetched. Invalid, missing, stale or unsupported icons degrade to generic.
#[tauri::command]
pub async fn app_icon(
    scans: State<'_, Scans>,
    gate: State<'_, crate::operation_gate::OperationGate>,
    path: String,
    bundle_id: String,
) -> Result<Option<Vec<u8>>, String> {
    let trusted = scans
        .icon_inventory
        .lock()
        .is_ok_and(|inventory| inventory.get(&path).is_some_and(|id| id == &bundle_id));
    if !trusted {
        return Ok(None);
    }
    let count = scans.icons.clone();
    if count
        .try_update(Ordering::AcqRel, Ordering::Acquire, |n| {
            (n < 4).then_some(n + 1)
        })
        .is_err()
    {
        return Ok(None);
    }
    let icon = IconPermit(count);
    let Ok(permit) = gate.operation() else {
        return Ok(None);
    };
    Ok(tauri::async_runtime::spawn_blocking(move || {
        let _icon = icon;
        let _permit = permit;
        load_icon(Path::new(&path), &bundle_id)
    })
    .await
    .ok()
    .flatten())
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
    let status = Command::new("/usr/bin/open")
        .arg("-R")
        .arg(path)
        .status()
        .map_err(|e| e.to_string())?;
    if !status.success() {
        return Err("Finder could not reveal this path".into());
    }
    Ok(())
}

#[tauri::command]
pub fn open_trash() -> Result<(), String> {
    let status = Command::new("/usr/bin/open")
        .arg(home().join(".Trash"))
        .status()
        .map_err(|e| e.to_string())?;
    if !status.success() {
        return Err("Finder could not open Trash".into());
    }
    Ok(())
}

#[tauri::command]
pub fn open_link(url: String) -> Result<(), String> {
    if !url.starts_with("https://") {
        return Err("Only https links are allowed".into());
    }
    let status = Command::new("/usr/bin/open")
        .arg(url)
        .status()
        .map_err(|e| e.to_string())?;
    if !status.success() {
        return Err("Could not open the link".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn queries_are_singleflight_and_scan_replacement_is_owned() {
        let scans = Scans::default();
        let status = scans.begin(Kind::Status).unwrap();
        assert!(scans.begin(Kind::Status).is_err());
        drop(status);
        assert!(scans.begin(Kind::Status).is_ok());
        let old = scans.begin(Kind::Analyze).unwrap();
        let new = scans.begin(Kind::Analyze).unwrap();
        assert!(old.cancelled.load(Ordering::Acquire));
        assert!(!new.cancelled.load(Ordering::Acquire));
        drop(old);
        scans.cancel();
        assert!(new.cancelled.load(Ordering::Acquire));
    }

    #[test]
    fn icon_inventory_and_bounded_app_bundle_are_validated() {
        let scans = Scans::default();
        scans.remember_icon_inventory(&serde_json::json!([
            {"path":"/Fixture.app","bundle_id":"fixture.icon"},
            {"path":"relative.app","bundle_id":"ignored"},
        ]));
        {
            let trusted = scans.icon_inventory.lock().unwrap();
            assert_eq!(
                trusted.get("/Fixture.app").map(String::as_str),
                Some("fixture.icon")
            );
            assert!(!trusted.contains_key("relative.app"));
        }
        let temp = IconTemp::new().unwrap();
        let app = temp.0.join("Fixture.app");
        let resources = app.join("Contents/Resources");
        fs::create_dir_all(&resources).unwrap();
        let plist = |icon: &str| {
            let mut dict = plist::Dictionary::new();
            dict.insert(
                "CFBundleIdentifier".into(),
                plist::Value::String("fixture.icon".into()),
            );
            dict.insert("CFBundleIconFile".into(), plist::Value::String(icon.into()));
            plist::Value::Dictionary(dict)
                .to_file_xml(app.join("Contents/Info.plist"))
                .unwrap();
        };
        plist("sample.png");
        let icon = resources.join("sample.png");
        fs::write(&icon, include_bytes!("../icons/32x32.png")).unwrap();
        assert!(load_icon(&app, "fixture.icon").is_some());
        assert!(icon_file(&app, "fixture.wrong").is_none());
        plist("../other.png");
        assert!(icon_file(&app, "fixture.icon").is_none());
        plist("sample.png");
        let outside = temp.0.join("outside.png");
        fs::write(&outside, include_bytes!("../icons/32x32.png")).unwrap();
        fs::remove_file(&icon).unwrap();
        std::os::unix::fs::symlink(outside, &icon).unwrap();
        assert!(icon_file(&app, "fixture.icon").is_none());
    }

    #[test]
    fn chooser_result_requires_real_absolute_dir_and_preserves_cancel() {
        let temp = IconTemp::new().unwrap();
        let result = directory_result(format!("{}\n", temp.0.display()).into_bytes()).unwrap();
        assert_eq!(result.as_deref(), temp.0.to_str());
        assert_eq!(directory_result(b"\n".to_vec()).unwrap(), None);
        assert!(directory_result(b"relative/path\n".to_vec()).is_err());
        assert!(directory_result(format!("{}/missing\n", temp.0.display()).into_bytes()).is_err());
        // Singleflight picker admission prevents multiple simultaneous dialogs.
        let scans = Scans::default();
        let lease = scans.begin(Kind::ChooseDirectory).unwrap();
        assert!(scans.begin(Kind::ChooseDirectory).is_err());
        drop(lease);
        assert!(scans.begin(Kind::ChooseDirectory).is_ok());
    }

    #[test]
    fn internal_control_env_is_not_inherited() {
        for key in [
            "MOLE_DELETE_MODE",
            "MOLE_DRY_RUN",
            "_MOLE_FIXTURE",
            "BASH_ENV",
            "BASH_FUNC_fake%%",
        ] {
            assert!(internal_env(OsStr::new(key)));
        }
        for key in ["HOME", "TMPDIR", "PATH", "XDG_CACHE_HOME"] {
            assert!(!internal_env(OsStr::new(key)));
        }
    }

    #[test]
    fn owned_query_timeout_cancel_and_output_are_bounded() {
        let mut command = Command::new("/usr/bin/printf");
        command.arg("fixture");
        let (status, out, _) = run_command(command, Duration::from_secs(2), || false).unwrap();
        assert!(status.success());
        assert_eq!(out, b"fixture");

        let mut command = Command::new("/bin/sleep");
        command.arg("30");
        let start = Instant::now();
        let error = run_command(command, Duration::from_millis(80), || false).unwrap_err();
        assert!(error.contains("timed out"));
        assert!(start.elapsed() < Duration::from_secs(3));

        let mut command = Command::new("/bin/sleep");
        command.arg("30");
        let start = Instant::now();
        let error = run_command(command, Duration::from_secs(5), || {
            start.elapsed() >= Duration::from_millis(80)
        })
        .unwrap_err();
        assert!(error.contains("cancelled"));
        assert!(start.elapsed() < Duration::from_secs(3));

        let mut output = vec![];
        assert!(drain(&b"12345"[..], &mut output, 4).is_err());
    }
}
