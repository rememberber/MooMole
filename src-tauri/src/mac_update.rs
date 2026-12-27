//! macOS-only, non-privileged restart installer. Never touches Mole data or system files.
use crate::update::{self, Verified};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant, SystemTime},
};

type Result<T> = std::result::Result<T, String>;
const IDENTIFIER: &str = "io.github.rememberber.moomole";
const EXECUTABLE: &str = "moomole";
const PREFIX: &str = ".moomole-restart-update-";
const MAX_EXPANDED: u64 = 2 * 1024 * 1024 * 1024;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string().chars().take(500).collect()
}
fn manual(message: &str) -> String {
    format!("{message}. Download the official DMG, quit MooMole and replace the app manually.")
}
fn regular(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.is_file() && !m.file_type().is_symlink())
}
fn real_dir(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.is_dir() && !m.file_type().is_symlink())
        && fs::canonicalize(path).is_ok_and(|p| p == path)
}
fn exe(app: &Path) -> PathBuf {
    app.join("Contents/MacOS").join(EXECUTABLE)
}
fn plist_value(app: &Path, key: &str) -> Result<String> {
    let p = app.join("Contents/Info.plist");
    if !regular(&p) || fs::metadata(&p).map_err(err)?.len() > 1024 * 1024 {
        return Err(manual("Application identity is unavailable"));
    }
    plist::Value::from_file(p)
        .map_err(err)?
        .as_dictionary()
        .and_then(|d| d.get(key))
        .and_then(|v| v.as_string())
        .map(str::to_owned)
        .ok_or_else(|| manual("Application identity is unavailable"))
}
fn identity(app: &Path, version: &str) -> Result<()> {
    if !real_dir(app)
        || !regular(&exe(app))
        || plist_value(app, "CFBundleIdentifier")? != IDENTIFIER
        || plist_value(app, "CFBundleExecutable")? != EXECUTABLE
        || plist_value(app, "CFBundleShortVersionString")? != version
        || plist_value(app, "CFBundlePackageType")? != "APPL"
    {
        return Err(manual("Application product or version does not match"));
    }
    Ok(())
}
// Inspect the Mach-O header directly; users do not need Xcode/lipo.
fn native_architecture(path: &Path) -> Result<bool> {
    let wanted = if cfg!(target_arch = "aarch64") {
        0x0100000c_u32
    } else {
        0x01000007_u32
    };
    let mut file = File::open(path).map_err(err)?;
    let mut header = [0u8; 8];
    file.read_exact(&mut header).map_err(err)?;
    let magic = &header[..4];
    let value: [u8; 4] = header[4..8].try_into().map_err(err)?;
    if magic == [0xcf, 0xfa, 0xed, 0xfe] {
        return Ok(u32::from_le_bytes(value) == wanted);
    }
    if magic == [0xfe, 0xed, 0xfa, 0xcf] {
        return Ok(u32::from_be_bytes(value) == wanted);
    }
    let (little, wide) = match magic {
        [0xca, 0xfe, 0xba, 0xbe] => (false, false),
        [0xca, 0xfe, 0xba, 0xbf] => (false, true),
        [0xbe, 0xba, 0xfe, 0xca] => (true, false),
        [0xbf, 0xba, 0xfe, 0xca] => (true, true),
        _ => return Ok(false),
    };
    let read_u32 = |b: [u8; 4]| {
        if little {
            u32::from_le_bytes(b)
        } else {
            u32::from_be_bytes(b)
        }
    };
    let count = read_u32(value);
    if count == 0 || count > 128 {
        return Ok(false);
    }
    let entry_size = if wide { 32 } else { 20 };
    let mut entry = [0u8; 32];
    for _ in 0..count {
        file.read_exact(&mut entry[..entry_size]).map_err(err)?;
        let cpu = read_u32(entry[..4].try_into().map_err(err)?);
        if cpu == wanted {
            return Ok(true);
        }
    }
    Ok(false)
}
fn verify_app(app: &Path, version: &str) -> Result<()> {
    identity(app, version)?;
    if !native_architecture(&exe(app))? {
        return Err(manual("Application architecture does not match"));
    }
    let signed = Command::new("/usr/bin/codesign")
        .args(["--verify", "--deep", "--strict"])
        .arg(app)
        .output()
        .map_err(err)?;
    if !signed.status.success() {
        return Err(manual("Application code signature integrity check failed"));
    }
    Ok(())
}
pub fn installed(version: &str) -> Result<PathBuf> {
    let current = fs::canonicalize(std::env::current_exe().map_err(err)?).map_err(err)?;
    let app = current
        .ancestors()
        .nth(3)
        .ok_or_else(|| manual("Application is not installed as a bundle"))?
        .to_owned();
    if app.file_name().and_then(|x| x.to_str()) != Some("MooMole.app")
        || current != exe(&app)
        || app.to_string_lossy().contains("/AppTranslocation/")
        || app.to_string_lossy().starts_with("/Volumes/")
    {
        return Err(manual(
            "Move the application out of the mounted DMG or App Translocation before updating",
        ));
    }
    let parent = app
        .parent()
        .ok_or_else(|| manual("Application parent is unavailable"))?;
    use std::os::unix::ffi::OsStrExt;
    let parent_path = std::ffi::CString::new(parent.as_os_str().as_bytes()).map_err(err)?;
    if !real_dir(parent)
        || unsafe { libc::access(parent_path.as_ptr(), libc::W_OK | libc::X_OK) } != 0
    {
        return Err(manual("The application directory is not writable"));
    }
    verify_app(&app, version)?;
    Ok(app)
}
// The packaged application and independent helper use the same per-user lock.
// Never enter Mole commands while a replacement is in progress.
fn home() -> Result<PathBuf> {
    let home =
        fs::canonicalize(std::env::var_os("HOME").ok_or("Missing user home")?).map_err(err)?;
    if !real_dir(&home) || fs::metadata(&home).map_err(err)?.uid() != unsafe { libc::geteuid() } {
        return Err("Unsafe home directory".into());
    }
    Ok(home)
}
fn ensure_dir(path: &Path, private: bool) -> Result<()> {
    if !path.exists() && fs::symlink_metadata(path).is_err() {
        let mut builder = fs::DirBuilder::new();
        builder.mode(0o700);
        match builder.create(path) {
            Ok(()) => {}
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(err(e)),
        }
    }
    if !real_dir(path) {
        return Err("Unsafe linked update directory".into());
    }
    let metadata = fs::metadata(path).map_err(err)?;
    if metadata.uid() != unsafe { libc::geteuid() } || (private && metadata.mode() & 0o077 != 0) {
        return Err("Update directory is not private".into());
    }
    Ok(())
}
fn user_directory(category: &str, leaf: &str) -> Result<PathBuf> {
    let mut dir = home()?;
    for part in ["Library", category, IDENTIFIER, leaf] {
        dir.push(part);
        ensure_dir(&dir, part == leaf)?;
    }
    Ok(dir)
}
pub fn cache_dir() -> Result<PathBuf> {
    user_directory("Caches", "restart-updates")
}
fn instance_dir() -> Result<PathBuf> {
    // A cache cleaner may remove cache files while Mole is running. Keep the
    // per-user lock in Application Support, never inside the cleaned cache.
    user_directory("Application Support", "restart-state")
}
pub struct InstanceGuard {
    _file: File,
}
pub fn instance_lock() -> Result<InstanceGuard> {
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(instance_dir()?.join("instance.lock"))
        .map_err(err)?;
    let meta = file.metadata().map_err(err)?;
    if !meta.is_file() || meta.uid() != unsafe { libc::geteuid() } || meta.mode() & 0o077 != 0 {
        return Err("Unsafe update lock".into());
    }
    use std::os::fd::AsRawFd;
    if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
        return Err("Another MooMole instance or restart updater is running.".into());
    }
    Ok(InstanceGuard { _file: file })
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Plan {
    stage: PathBuf,
    target: PathBuf,
    home: PathBuf,
    old_version: String,
    new_version: String,
    token: String,
    parent: u32,
}

pub struct InstallPlan {
    plan: Plan,
    spawned: bool,
    launched: bool,
}
fn write_private(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut f = OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)
        .map_err(err)?;
    f.write_all(bytes).map_err(err)?;
    f.sync_all().map_err(err)
}
fn bounded_file(path: &Path, max: u64) -> Result<Vec<u8>> {
    if !regular(path) || fs::metadata(path).map_err(err)?.len() > max {
        return Err("Invalid update file".into());
    }
    let mut r = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)
        .map_err(err)?
        .take(max + 1);
    let mut data = Vec::new();
    r.read_to_end(&mut data).map_err(err)?;
    if data.len() as u64 > max {
        return Err("Update file too large".into());
    }
    Ok(data)
}
fn load_plan(stage: &Path) -> Result<Plan> {
    if !real_dir(stage) {
        return Err("Invalid update stage".into());
    }
    let meta = fs::metadata(stage).map_err(err)?;
    if meta.uid() != unsafe { libc::geteuid() } || meta.mode() & 0o077 != 0 {
        return Err("Update stage is not private".into());
    }
    let plan: Plan =
        serde_json::from_slice(&bounded_file(&stage.join("plan.json"), 8192)?).map_err(err)?;
    if plan.stage != stage
        || plan.target.parent() != stage.parent()
        || plan.target.file_name().and_then(|n| n.to_str()) != Some("MooMole.app")
        || stage.file_name().and_then(|n| n.to_str())
            != Some(format!("{PREFIX}{}", plan.token).as_str())
        || uuid::Uuid::parse_str(&plan.token).is_err()
        || plan.home != home()?
        || plan.parent == 0
        || plan.parent > i32::MAX as u32
        || plan.parent == std::process::id()
        || semver::Version::parse(&plan.new_version).map_err(err)?
            <= semver::Version::parse(&plan.old_version).map_err(err)?
    {
        return Err("Invalid update plan identity".into());
    }
    Ok(plan)
}
fn receipt_matches(path: &Path, token: &str) -> bool {
    bounded_file(path, 128).is_ok_and(|b| b == token.as_bytes())
}
fn receipt(path: &Path, token: &str) -> Result<()> {
    write_private(path, token.as_bytes())
}
fn record(plan: &Plan, text: &str) {
    let _ = fs::write(
        plan.stage.join("result.txt"),
        text.chars().take(3000).collect::<String>(),
    );
}
fn live(pid: u32) -> bool {
    // Signal 0 only probes existence; never signal a real process.
    unsafe {
        libc::kill(pid as i32, 0) == 0
            || io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
    }
}

pub fn prepare(path: &Path, verified: &Verified, current: &str) -> Result<InstallPlan> {
    let target = installed(current)?;
    let parent = target.parent().ok_or("Missing application directory")?;
    let token = uuid::Uuid::new_v4().to_string();
    let stage = parent.join(format!("{PREFIX}{token}"));
    let mut builder = fs::DirBuilder::new();
    builder.mode(0o700);
    builder
        .create(&stage)
        .map_err(|_| manual("The application directory is not writable"))?;
    let result = (|| {
        let plan = Plan {
            stage: stage.clone(),
            target,
            home: home()?,
            old_version: current.into(),
            new_version: verified.available.version.clone(),
            token,
            parent: std::process::id(),
        };
        // Copy into a new private transaction; verify again after copying and in helper before mounting.
        let checked = update::verify_manifest(
            &verified.body,
            &verified.signature,
            &plan.new_version,
            current,
        )?;
        update::validate_file(path, &checked.asset)?;
        fs::copy(path, stage.join("update.dmg")).map_err(err)?;
        fs::set_permissions(stage.join("update.dmg"), fs::Permissions::from_mode(0o600))
            .map_err(err)?;
        update::validate_file(&stage.join("update.dmg"), &checked.asset)?;
        write_private(&stage.join("manifest.json"), &verified.body)?;
        write_private(&stage.join("manifest.sig"), &verified.signature)?;
        fs::copy(exe(&plan.target), stage.join("helper")).map_err(err)?;
        write_private(
            &stage.join("plan.json"),
            &serde_json::to_vec(&plan).map_err(err)?,
        )?;
        Ok(InstallPlan {
            plan,
            spawned: false,
            launched: false,
        })
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&stage);
    }
    result
}

impl InstallPlan {
    pub fn launch(&mut self) -> Result<()> {
        if self.spawned {
            return Err("Update helper already started".into());
        }
        let mut child = Command::new(self.plan.stage.join("helper"))
            .arg("--moomole-restart-helper")
            .arg(&self.plan.stage)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(err)?;
        self.spawned = true;
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(120) {
            if receipt_matches(&self.plan.stage.join("started"), &self.plan.token) {
                // Parent can exit only after helper independently verifies and stages the package.
                self.launched = true;
                return Ok(());
            }
            if child.try_wait().map_err(err)?.is_some() {
                return Err(manual(
                    "Update helper failed before acknowledging; the original app is unchanged",
                ));
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        receipt(&self.plan.stage.join("cancel"), &self.plan.token)?;
        Err(manual(
            "Update helper timed out; the original app is unchanged",
        ))
    }
}
impl Drop for InstallPlan {
    fn drop(&mut self) {
        // Once a helper exists, never delete its stage or possible mounted disk image from the parent.
        if !self.spawned && !self.launched {
            let _ = fs::remove_dir_all(&self.plan.stage);
        }
    }
}

fn check_tree(root: &Path) -> Result<()> {
    if !real_dir(root) {
        return Err("Invalid package bundle directory".into());
    }
    let mut stack = vec![root.to_owned()];
    let mut files = 0usize;
    let mut bytes = 0u64;
    while let Some(dir) = stack.pop() {
        for entry in fs::read_dir(dir).map_err(err)? {
            let path = entry.map_err(err)?.path();
            files += 1;
            if files > 35000 {
                return Err("Package has too many files".into());
            }
            let meta = fs::symlink_metadata(&path).map_err(err)?;
            if meta.file_type().is_symlink() {
                let link = fs::read_link(&path).map_err(err)?;
                if link.is_absolute() || !fs::canonicalize(&path).map_err(err)?.starts_with(root) {
                    return Err("Package contains external symlink".into());
                }
            } else if meta.is_dir() {
                stack.push(path)
            } else if meta.is_file() {
                bytes = bytes
                    .checked_add(meta.len())
                    .ok_or("Invalid package size")?;
                if bytes > MAX_EXPANDED {
                    return Err("Package too large".into());
                }
            } else {
                return Err("Unexpected special file in application".into());
            }
        }
    }
    Ok(())
}
fn stage_verified_dmg(plan: &Plan) -> Result<()> {
    let body = bounded_file(&plan.stage.join("manifest.json"), 128 * 1024)?;
    let sig = bounded_file(&plan.stage.join("manifest.sig"), 64)?;
    let checked = update::verify_manifest(&body, &sig, &plan.new_version, &plan.old_version)?;
    let archive = plan.stage.join("update.dmg");
    update::validate_file(&archive, &checked.asset)?;
    let mount = plan.stage.join("mounted");
    fs::create_dir(&mount).map_err(err)?;
    let status = Command::new("/usr/bin/hdiutil")
        .args([
            "attach",
            "-readonly",
            "-nobrowse",
            "-noautoopen",
            "-mountpoint",
        ])
        .arg(&mount)
        .arg(&archive)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(err)?;
    if !status.success() {
        return Err(manual("Could not mount verified update image"));
    }
    let result = (|| {
        let app = mount.join("MooMole.app");
        let candidate = plan.stage.join("new.app");
        check_tree(&app)?;
        verify_app(&app, &plan.new_version)?;
        let status = Command::new("/usr/bin/ditto")
            .arg(&app)
            .arg(&candidate)
            .status()
            .map_err(err)?;
        if !status.success() {
            return Err("Copying verified application failed".into());
        }
        check_tree(&candidate)?;
        verify_app(&candidate, &plan.new_version)
    })();
    let detached = Command::new("/usr/bin/hdiutil")
        .arg("detach")
        .arg(&mount)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(err)?;
    if !detached.success() {
        return Err(manual(
            "Update image could not be detached; nothing replaced",
        ));
    }
    fs::remove_dir(&mount).map_err(err)?;
    result
}
fn launch(target: &Path, token: Option<&str>) -> io::Result<std::process::Child> {
    let mut cmd = Command::new("/usr/bin/open");
    cmd.args(["-n", "-W", "-a"]).arg(target);
    // LaunchServices does not reliably inherit HOME for isolated profiles.
    if let Some(home) = std::env::var_os("HOME") {
        let mut value = std::ffi::OsString::from("HOME=");
        value.push(home);
        cmd.arg("--env").arg(value);
    }
    if let Some(home) = std::env::var_os("CFFIXED_USER_HOME") {
        let mut value = std::ffi::OsString::from("CFFIXED_USER_HOME=");
        value.push(home);
        cmd.arg("--env").arg(value);
    }
    if let Some(token) = token {
        cmd.arg("--args")
            .arg(format!("--moomole-update-ready={token}"));
    }
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
}
fn rollback(plan: &Plan, previous: &Path) -> Result<()> {
    let failed = plan.stage.join("failed-new.app");
    if failed.exists() || !real_dir(previous) {
        return Err("Previous app retained; unsafe recovery state".into());
    }
    fs::rename(&plan.target, &failed).map_err(err)?;
    if let Err(error) = fs::rename(previous, &plan.target) {
        let _ = fs::rename(&failed, &plan.target);
        return Err(format!(
            "Restore failed: {error}. Recovery files retained in {}",
            plan.stage.display()
        ));
    }
    Ok(())
}
fn install(plan: &Plan) -> Result<()> {
    let wait = Instant::now();
    while live(plan.parent) {
        if receipt_matches(&plan.stage.join("cancel"), &plan.token) {
            return Err("Update cancelled; original app unchanged".into());
        }
        if wait.elapsed() > Duration::from_secs(90) {
            return Err(manual(
                "Original desktop did not exit; no app files replaced",
            ));
        }
        std::thread::sleep(Duration::from_millis(200))
    }
    if receipt_matches(&plan.stage.join("cancel"), &plan.token) {
        return Err("Update cancelled; original app unchanged".into());
    }
    let lock = instance_lock().map_err(|_| {
        "Another MooMole process is active; no application files replaced".to_owned()
    })?;
    let first = verify_app(&plan.target, &plan.old_version)
        .and_then(|_| verify_app(&plan.stage.join("new.app"), &plan.new_version));
    if let Err(e) = first {
        drop(lock);
        let _ = launch(&plan.target, None);
        return Err(e);
    }
    let previous = plan.stage.join("previous.app");
    if previous.exists() || fs::symlink_metadata(&previous).is_ok() {
        return Err("Unsafe previous-application path".into());
    }
    if let Err(e) = fs::rename(&plan.target, &previous) {
        drop(lock);
        let _ = launch(&plan.target, None);
        return Err(manual(&format!("Could not move old app: {e}")));
    }
    if let Err(e) = fs::rename(plan.stage.join("new.app"), &plan.target) {
        fs::rename(&previous, &plan.target).map_err(err)?;
        drop(lock);
        let _ = launch(&plan.target, None);
        return Err(manual(&format!(
            "Replacement failed: {e}; previous app restored"
        )));
    }
    // No application data migration: Mole CLI data, user files and WebKit preferences stay untouched.
    drop(lock);
    if let Ok(mut child) = launch(&plan.target, Some(&plan.token)) {
        let start = Instant::now();
        loop {
            if receipt_matches(&plan.stage.join("ready"), &plan.token) {
                record(plan, "Update completed; new UI ready.");
                return Ok(());
            }
            if child.try_wait().map_err(err)?.is_some() {
                break;
            }
            if start.elapsed() > Duration::from_secs(90) {
                return Err(format!("New app readiness is uncertain. Both applications retained in {}. No process was killed.",plan.stage.display()));
            }
            std::thread::sleep(Duration::from_millis(250))
        }
        // LaunchServices can return before the new process claims its lock.
        std::thread::sleep(Duration::from_secs(5));
        if receipt_matches(&plan.stage.join("ready"), &plan.token) {
            record(plan, "Update completed; new UI ready.");
            return Ok(());
        }
    }
    if let Ok(boot) = bounded_file(&plan.stage.join("boot-pid"), 32) {
        if String::from_utf8_lossy(&boot)
            .parse::<u32>()
            .is_ok_and(live)
        {
            return Err("New app is still running without readiness; both apps retained".into());
        }
    }
    let lock = instance_lock()
        .map_err(|_| "Another MooMole process is active; both apps retained".to_owned())?;
    rollback(plan, &previous)?;
    drop(lock);
    let _ = launch(&plan.target, None);
    Err("New app exited before readiness; previous app restored. Mole data was not changed.".into())
}

pub fn run_helper_if_requested() -> bool {
    let args: Vec<_> = std::env::args_os().collect();
    if args.get(1).and_then(|a| a.to_str()) != Some("--moomole-restart-helper") {
        return false;
    }
    let outcome = (|| -> Result<()> {
        let stage =
            fs::canonicalize(PathBuf::from(args.get(2).ok_or("Missing stage")?)).map_err(err)?;
        if fs::canonicalize(std::env::current_exe().map_err(err)?).map_err(err)?
            != stage.join("helper")
        {
            return Err("Invalid updater helper location".into());
        }
        let plan = load_plan(&stage)?;
        if !live(plan.parent) {
            return Err("Original app not running; no update started".into());
        }
        verify_app(&plan.target, &plan.old_version)?;
        let result = (|| {
            stage_verified_dmg(&plan)?;
            if !live(plan.parent) || receipt_matches(&stage.join("cancel"), &plan.token) {
                return Err("Update handoff abandoned".into());
            }
            receipt(&stage.join("started"), &plan.token)?;
            install(&plan)
        })();
        if let Err(ref e) = result {
            record(&plan, e);
        }
        let marker = format!(
            "{}:{}",
            if result.is_ok() { "success" } else { "failed" },
            plan.token
        );
        let _ = receipt(&stage.join("completed"), &marker);
        result
    })();
    if let Err(e) = outcome {
        eprintln!("MooMole restart updater: {e}");
    }
    true
}
fn boot_plan() -> Result<Option<Plan>> {
    let Some(token) = std::env::args_os()
        .filter_map(|a| a.into_string().ok())
        .find_map(|a| a.strip_prefix("--moomole-update-ready=").map(str::to_owned))
    else {
        return Ok(None);
    };
    uuid::Uuid::parse_str(&token).map_err(err)?;
    let target = installed(env!("CARGO_PKG_VERSION"))?;
    let stage = target
        .parent()
        .ok_or("Missing parent")?
        .join(format!("{PREFIX}{token}"));
    let plan = load_plan(&stage)?;
    if plan.target != target
        || plan.token != token
        || plan.new_version != env!("CARGO_PKG_VERSION")
        || !receipt_matches(&stage.join("started"), &token)
    {
        return Err("Update startup identity mismatch".into());
    }
    Ok(Some(plan))
}
pub fn mark_booting() -> Result<()> {
    if let Some(plan) = boot_plan()? {
        receipt(
            &plan.stage.join("boot-pid"),
            &std::process::id().to_string(),
        )?;
    }
    Ok(())
}
pub fn mark_ready() {
    if let Ok(Some(plan)) = boot_plan() {
        if receipt_matches(
            &plan.stage.join("boot-pid"),
            &std::process::id().to_string(),
        ) {
            let _ = receipt(&plan.stage.join("ready"), &plan.token);
        }
    }
}

fn current_target() -> Option<PathBuf> {
    installed(env!("CARGO_PKG_VERSION")).ok()
}
pub fn recovery_notice() -> Option<String> {
    let target = current_target()?;
    let parent = target.parent()?;
    let mut latest = None;
    for e in fs::read_dir(parent).ok()?.take(128).flatten() {
        let stage = e.path();
        if !stage
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.starts_with(PREFIX))
        {
            continue;
        }
        let Ok(plan) = load_plan(&stage) else {
            continue;
        };
        if plan.target != target {
            continue;
        }
        let completion = stage.join("completed");
        let success = receipt_matches(&completion, &format!("success:{}", plan.token));
        let failed = receipt_matches(&completion, &format!("failed:{}", plan.token));
        if !success && !failed {
            continue;
        }
        let Ok(time) = fs::metadata(&completion).and_then(|m| m.modified()) else {
            continue;
        };
        if latest.as_ref().is_none_or(|(t, _)| time > *t) {
            let notice = if failed {
                bounded_file(&stage.join("result.txt"), 4096)
                    .ok()
                    .map(|b| format!("{}\n{}", String::from_utf8_lossy(&b), stage.display()))
            } else {
                None
            };
            latest = Some((time, notice))
        }
    }
    latest.and_then(|(_, n)| n)
}
pub fn clean_completed_stages() {
    let Some(target) = current_target() else {
        return;
    };
    let Some(parent) = target.parent() else {
        return;
    };
    let Ok(entries) = fs::read_dir(parent) else {
        return;
    };
    let mut removed = 0;
    for entry in entries.take(128).flatten() {
        if removed >= 2 {
            break;
        }
        let stage = entry.path();
        if !stage
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.starts_with(PREFIX))
        {
            continue;
        }
        let Ok(plan) = load_plan(&stage) else {
            continue;
        };
        if plan.target != target
            || !matches!((semver::Version::parse(env!("CARGO_PKG_VERSION")),semver::Version::parse(&plan.new_version)),(Ok(c),Ok(v)) if c>=v)
        {
            continue;
        }
        let completed = stage.join("completed");
        if !receipt_matches(&completed, &format!("success:{}", plan.token))
            || !receipt_matches(&stage.join("ready"), &plan.token)
            || fs::metadata(&completed)
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| SystemTime::now().duration_since(t).ok())
                .is_none_or(|d| d < Duration::from_secs(7 * 86400))
            || identity(&stage.join("previous.app"), &plan.old_version).is_err()
        {
            continue;
        }
        let Ok(children) = fs::read_dir(&stage) else {
            continue;
        };
        if children.flatten().any(|e| {
            !e.file_name().to_str().is_some_and(|n| {
                matches!(
                    n,
                    "previous.app"
                        | "helper"
                        | "update.dmg"
                        | "manifest.json"
                        | "manifest.sig"
                        | "plan.json"
                        | "started"
                        | "boot-pid"
                        | "ready"
                        | "completed"
                        | "result.txt"
                )
            })
        }) {
            continue;
        }
        if fs::remove_dir_all(&stage).is_ok() {
            removed += 1;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("moomole-restart-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        fs::canonicalize(dir).unwrap()
    }
    #[test]
    fn package_tree_rejects_external_symlinks() {
        let root = fixture();
        fs::write(root.join("resource"), b"fixture").unwrap();
        std::os::unix::fs::symlink("resource", root.join("link")).unwrap();
        assert!(check_tree(&root).is_ok());
        std::os::unix::fs::symlink("/tmp", root.join("external")).unwrap();
        assert!(check_tree(&root).is_err());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn rollback_retains_failed_new_app_and_user_files() {
        let dir = fixture();
        let target = dir.join("MooMole.app");
        let stage = dir.join("stage");
        fs::create_dir(&target).unwrap();
        fs::write(target.join("fixture"), "new").unwrap();
        fs::create_dir(&stage).unwrap();
        let previous = stage.join("previous.app");
        fs::create_dir(&previous).unwrap();
        fs::write(previous.join("fixture"), "old").unwrap();
        let profile = dir.join("user-file");
        fs::write(&profile, "keep").unwrap();
        let plan = Plan {
            stage: stage.clone(),
            target: target.clone(),
            home: dir.clone(),
            old_version: "0.4.0".into(),
            new_version: "0.4.1".into(),
            token: uuid::Uuid::new_v4().to_string(),
            parent: 1,
        };
        rollback(&plan, &previous).unwrap();
        assert_eq!(fs::read_to_string(target.join("fixture")).unwrap(), "old");
        assert_eq!(
            fs::read_to_string(stage.join("failed-new.app/fixture")).unwrap(),
            "new"
        );
        assert_eq!(fs::read_to_string(profile).unwrap(), "keep");
        fs::remove_dir_all(dir).unwrap();
    }
}
