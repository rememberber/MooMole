//! Runs Mole commands in a real PTY. The GUI validates app-list identity and
//! coordinates sessions, but never answers or replaces Mole's own prompts.

use crate::{
    mole::{engine_dir, home, internal_env, nonblocking, run_readonly, Query, Scans, PATH_ENV},
    operation_gate::{OperationGate, Permit},
};
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, State};

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SelectedApp {
    name: String,
    path: String,
    bundle_id: String,
    uninstall_name: String,
}

#[derive(Deserialize)]
struct InventoryApp {
    name: String,
    path: String,
    bundle_id: String,
    uninstall_name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum WhitelistTarget {
    Clean,
    Optimize,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Task {
    Clean {
        dry_run: bool,
    },
    Optimize {
        dry_run: bool,
    },
    Uninstall {
        apps: Vec<SelectedApp>,
        dry_run: bool,
    },
    UninstallInteractive {
        dry_run: bool,
    },
    Whitelist {
        target: WhitelistTarget,
    },
    MoleCliManage {
        request: crate::cli_manage::ManageRequest,
    },
}

const AMBIGUOUS: &str =
    "Selected app could not be matched uniquely and exactly. Refresh the list or use Mole's interactive selection.";
const STALE: &str =
    "Selected app identity changed. Refresh the app list and review your selection.";

fn safe_name(name: &str) -> bool {
    !name.is_empty()
        && name.trim() == name
        && !name.starts_with('-')
        && !name
            .chars()
            .any(|c| c.is_control() || matches!(c, '*' | '?' | '[' | ']' | '\\' | '|'))
}

fn stem(path: &str) -> Option<String> {
    let name = Path::new(path).file_name()?.to_str()?;
    let lower = name.to_lowercase();
    lower.strip_suffix(".app").map(str::to_owned)
}

fn exact_match(app: &InventoryApp, target_folded: &str) -> bool {
    app.name.to_lowercase() == target_folded || stem(&app.path).as_deref() == Some(target_folded)
}

/// The bundled Mole accepts name arguments, not guaranteed path/ID arguments.
/// Its direct selector prefers display-name or .app basename matches, then
/// falls back to substring matching. Allow only the unique exact subset and
/// require the complete selected identity to agree with a fresh inventory.
/// This is an admission check, not a second uninstall implementation.
fn verify_direct_selection(
    selected: &[SelectedApp],
    inventory: &[InventoryApp],
) -> Result<Vec<String>, String> {
    if selected.is_empty() || selected.len() > 200 {
        return Err("Select between 1 and 200 apps.".into());
    }
    let mut paths = HashSet::new();
    let mut names = HashSet::new();
    let mut args = Vec::with_capacity(selected.len());
    for selected in selected {
        if !paths.insert(&selected.path)
            || !Path::new(&selected.path).is_absolute()
            || selected.path.chars().any(|c| c.is_control() || c == '|')
            || !safe_name(&selected.uninstall_name)
            // Match only ASCII direct names because Rust and the platform's
            // shell case mapping can differ on Unicode. Mole interactive mode
            // remains available for localized names and cask aliases.
            || !selected.uninstall_name.is_ascii()
        {
            return Err(AMBIGUOUS.into());
        }
        let mut same_path = inventory.iter().filter(|app| app.path == selected.path);
        let actual = same_path.next().ok_or(STALE)?;
        if same_path.next().is_some()
            || actual.name != selected.name
            || actual.bundle_id != selected.bundle_id
            || actual.uninstall_name != selected.uninstall_name
        {
            return Err(STALE.into());
        }
        let target = selected.uninstall_name.to_ascii_lowercase();
        if !names.insert(target.clone()) {
            return Err(AMBIGUOUS.into());
        }
        let mut candidates = inventory.iter().filter(|app| exact_match(app, &target));
        if candidates
            .next()
            .is_none_or(|app| app.path != selected.path)
            || candidates.next().is_some()
            || inventory.iter().any(|other| {
                other.path != selected.path && other.uninstall_name.to_lowercase() == target
            })
        {
            return Err(AMBIGUOUS.into());
        }
        args.push(selected.uninstall_name.clone());
    }
    Ok(args)
}

impl Task {
    fn args(
        &self,
        engine: &Path,
        scans: &Scans,
        cancelled: &AtomicBool,
    ) -> Result<Vec<String>, String> {
        let flag = |dry: bool| {
            if dry {
                vec!["--dry-run".to_string()]
            } else {
                vec![]
            }
        };
        Ok(match self {
            Task::Clean { dry_run } => [vec!["clean".into()], flag(*dry_run)].concat(),
            Task::Optimize { dry_run } => [vec!["optimize".into()], flag(*dry_run)].concat(),
            Task::Whitelist { target } => vec![
                match target {
                    WhitelistTarget::Clean => "clean",
                    WhitelistTarget::Optimize => "optimize",
                }
                .into(),
                "--whitelist".into(),
            ],
            Task::MoleCliManage { .. } => {
                return Err("Standalone CLI uses its own official update command".into())
            }
            Task::UninstallInteractive { dry_run } => {
                [vec!["uninstall".into()], flag(*dry_run)].concat()
            }
            Task::Uninstall { apps, dry_run } => {
                if apps.is_empty() || apps.len() > 200 {
                    return Err("Select between 1 and 200 apps.".into());
                }
                // Never rely on possibly stale UI names. The bundled read-only
                // listing uses the same scanner as direct uninstall.
                let _lease = scans.app_list()?;
                let fresh =
                    run_readonly(engine, Query::Apps, || cancelled.load(Ordering::Acquire))?;
                let inventory: Vec<InventoryApp> = serde_json::from_value(fresh)
                    .map_err(|e| format!("Unexpected Mole app list: {e}"))?;
                let names = verify_direct_selection(apps, &inventory)?;
                if apps.iter().any(|app| !Path::new(&app.path).is_dir()) {
                    return Err(STALE.into());
                }
                [vec!["uninstall".into()], flag(*dry_run), names].concat()
            }
        })
    }

    fn uninstall(&self) -> bool {
        matches!(
            self,
            Task::Uninstall { .. } | Task::UninstallInteractive { .. }
        )
    }
}

struct Pending {
    id: u64,
    cancelled: Arc<AtomicBool>,
}

struct Session {
    id: u64,
    writer: Box<dyn Write + Send>,
    master: Box<dyn MasterPty + Send>,
    stop_at: Option<Instant>,
    force_requested: Arc<AtomicBool>,
}

enum Slot {
    Pending(Pending),
    Running(Session),
    Finishing(Session),
}

impl Slot {
    fn id(&self) -> u64 {
        match self {
            Self::Pending(p) => p.id,
            Self::Running(s) | Self::Finishing(s) => s.id,
        }
    }
}

#[derive(Default)]
struct TermState {
    slot: Option<Slot>,
    last_id: u64,
}

#[derive(Clone, Default)]
pub struct Terminal(Arc<Mutex<TermState>>);

impl Terminal {
    pub fn busy(&self) -> bool {
        self.0.lock().map_or(true, |s| s.slot.is_some())
    }

    fn reserve(&self, id: u64) -> Result<Reservation, String> {
        let mut state = self.0.lock().map_err(|_| "Terminal state unavailable")?;
        if state.slot.is_some() {
            return Err("Another task is still running".into());
        }
        if id == 0 || id > 9_007_199_254_740_991 || id <= state.last_id {
            return Err("Invalid or stale terminal session ID".into());
        }
        state.last_id = id;
        let cancelled = Arc::new(AtomicBool::new(false));
        state.slot = Some(Slot::Pending(Pending {
            id,
            cancelled: cancelled.clone(),
        }));
        Ok(Reservation {
            term: self.clone(),
            id,
            cancelled,
            active: true,
        })
    }

    fn clear(&self, id: u64) {
        if let Ok(mut state) = self.0.lock() {
            if state.slot.as_ref().is_some_and(|slot| slot.id() == id) {
                state.slot = None;
            }
        }
    }
}

struct Reservation {
    term: Terminal,
    id: u64,
    cancelled: Arc<AtomicBool>,
    active: bool,
}

impl Drop for Reservation {
    fn drop(&mut self) {
        if self.active {
            self.term.clear(self.id);
        }
    }
}

#[derive(Clone, Serialize)]
struct Data {
    id: u64,
    data: String,
}

#[derive(Clone, Serialize)]
struct Exit {
    id: u64,
    code: Option<u32>,
}

struct OwnedPtyChild {
    child: Box<dyn Child + Send + Sync>,
    reaped: bool,
}

impl OwnedPtyChild {
    fn poll(&mut self) -> io::Result<Option<u32>> {
        let status = match self.child.try_wait() {
            Ok(status) => status,
            Err(e) => {
                if e.raw_os_error() == Some(libc::ECHILD) {
                    self.reaped = true;
                }
                return Err(e);
            }
        };
        if let Some(status) = status {
            self.reaped = true;
            return Ok(Some(status.exit_code()));
        }
        Ok(None)
    }

    /// portable-pty creates the child as its own session/process-group leader
    /// (setsid). This worker alone owns/reaps the child; never signal a PID
    /// after wait, and never signal another application's process group.
    fn force(&mut self) -> io::Result<()> {
        if self.reaped {
            return Ok(());
        }
        let pid = self
            .child
            .process_id()
            .ok_or_else(|| io::Error::other("Missing owned child identifier"))?
            as libc::pid_t;
        if unsafe { libc::kill(-pid, libc::SIGKILL) } == 0
            || unsafe { libc::kill(pid, libc::SIGKILL) } == 0
        {
            return Ok(());
        }
        Err(io::Error::last_os_error())
    }
}

impl Drop for OwnedPtyChild {
    fn drop(&mut self) {
        if !self.reaped {
            let _ = self.force();
            let _ = self.child.wait();
        }
    }
}

/// Retain a trailing partial UTF-8 codepoint between PTY reads. Invalid byte
/// sequences are rendered as U+FFFD, never interpreted as commands.
fn decode_output(pending: &mut Vec<u8>, eof: bool) -> String {
    let mut result = String::new();
    loop {
        match std::str::from_utf8(pending) {
            Ok(text) => {
                result.push_str(text);
                pending.clear();
                break;
            }
            Err(error) => {
                let valid = error.valid_up_to();
                if valid > 0 {
                    result.push_str(std::str::from_utf8(&pending[..valid]).unwrap_or(""));
                    pending.drain(..valid);
                }
                if let Some(n) = error.error_len() {
                    result.push('\u{fffd}');
                    pending.drain(..n);
                } else {
                    if eof {
                        result.push('\u{fffd}');
                        pending.clear();
                    }
                    break;
                }
            }
        }
    }
    result
}

fn emit_data(app: &AppHandle, id: u64, data: String) {
    if !data.is_empty() {
        let _ = app.emit("term-data", Data { id, data });
    }
}

fn run_session(
    app: AppHandle,
    term: Terminal,
    id: u64,
    mut child: OwnedPtyChild,
    mut reader: Box<dyn Read + Send>,
    force: Arc<AtomicBool>,
    permit: Permit,
) {
    let mut pending = Vec::new();
    let mut buffer = [0u8; 8192];
    let mut eof = false;
    let mut code = None;
    let mut finishing_notice = false;
    let mut child_exited_at = None;
    loop {
        // Read and emit output from this session on the same thread that
        // emits exit. Old output can no longer appear after a newer task.
        if !eof {
            for _ in 0..16 {
                match reader.read(&mut buffer) {
                    Ok(0) => {
                        eof = true;
                        break;
                    }
                    Ok(n) => {
                        pending.extend_from_slice(&buffer[..n]);
                        emit_data(&app, id, decode_output(&mut pending, false));
                    }
                    Err(e) if e.kind() == io::ErrorKind::WouldBlock => break,
                    Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                    // Darwin reports EIO once the last slave end closes.
                    Err(e) if e.raw_os_error() == Some(libc::EIO) => {
                        eof = true;
                        break;
                    }
                    Err(e) => {
                        emit_data(&app, id, format!("\r\nTerminal output error: {e}\r\n"));
                        eof = true;
                        break;
                    }
                }
            }
        }
        if !child.reaped {
            match child.poll() {
                Ok(Some(exit)) => {
                    code = Some(exit);
                    child_exited_at = Some(Instant::now());
                    if let Ok(mut state) = term.0.lock() {
                        state.slot = state.slot.take().map(|slot| match slot {
                            Slot::Running(session) if session.id == id => Slot::Finishing(session),
                            other => other,
                        });
                    }
                }
                Ok(None) => {
                    if force.swap(false, Ordering::AcqRel) {
                        if let Err(e) = child.force() {
                            emit_data(
                                &app,
                                id,
                                format!("\r\nCould not force stop this task: {e}\r\n"),
                            );
                        }
                    }
                }
                Err(e) => {
                    // Remain guarded. A failed poll is not proof of exit.
                    if !finishing_notice {
                        emit_data(
                            &app,
                            id,
                            format!("\r\nCould not read task exit status: {e}\r\n"),
                        );
                        finishing_notice = true;
                    }
                }
            }
        }
        if child.reaped && eof {
            break;
        }
        if child_exited_at.is_some_and(|t| t.elapsed() > Duration::from_secs(2))
            && !finishing_notice
        {
            // A descendant may still hold the PTY. Do not call this task done,
            // release the quit gate, or signal a reaped PID.
            emit_data(
                &app,
                id,
                "\r\nWaiting for remaining terminal processes to finish…\r\n".into(),
            );
            finishing_notice = true;
        }
        thread::sleep(Duration::from_millis(15));
    }
    emit_data(&app, id, decode_output(&mut pending, true));
    drop(reader);
    term.clear(id);
    drop(permit);
    let _ = app.emit("term-exit", Exit { id, code });
}

fn start_session(
    app: AppHandle,
    mut reservation: Reservation,
    permit: Permit,
    engine: PathBuf,
    scans: Scans,
    task: Task,
    size: PtySize,
) -> Result<u64, String> {
    let id = reservation.id;
    let (program, args, brew) = match &task {
        Task::MoleCliManage { request } => {
            let c = crate::cli_manage::manage_command(request)?;
            (c.program, c.args, c.homebrew)
        }
        _ => (
            engine.join("mole"),
            task.args(&engine, &scans, &reservation.cancelled)?,
            false,
        ),
    };
    if reservation.cancelled.load(Ordering::Acquire) {
        return Err("Task preparation cancelled.".into());
    }
    let term = reservation.term.clone();
    let mut guard = term.0.lock().map_err(|_| "Terminal state unavailable")?;
    if !matches!(guard.slot.as_ref(), Some(Slot::Pending(p)) if p.id == id && !p.cancelled.load(Ordering::Acquire))
    {
        return Err("Task preparation cancelled.".into());
    }
    let pair = native_pty_system()
        .openpty(size)
        .map_err(|e| e.to_string())?;
    // Obtain all fallible PTY handles before spawning the command.
    let reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    nonblocking(
        pair.master
            .as_raw_fd()
            .ok_or("PTY descriptor unavailable")?,
    )
    .map_err(|e| e.to_string())?;
    let mut cmd = CommandBuilder::new(program);
    for (key, _) in std::env::vars_os() {
        if internal_env(&key) {
            cmd.env_remove(key);
        }
    }
    cmd.args(&args);
    cmd.cwd(home());
    cmd.env("PATH", PATH_ENV);
    cmd.env("TERM", "xterm-256color");
    cmd.env("LANG", "en_US.UTF-8");
    cmd.env("LC_ALL", "en_US.UTF-8");
    if brew {
        cmd.env("HOMEBREW_NO_INSTALL_CLEANUP", "1");
        cmd.env("HOMEBREW_NO_ANALYTICS", "1");
    }
    if task.uninstall() {
        // Do not allow an inherited shell setting to disable Trash routing.
        cmd.env("MOLE_DELETE_MODE", "trash");
    }
    let child = OwnedPtyChild {
        child: pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?,
        reaped: false,
    };
    drop(pair.slave);
    let force = Arc::new(AtomicBool::new(false));
    guard.slot = Some(Slot::Running(Session {
        id,
        writer,
        master: pair.master,
        stop_at: None,
        force_requested: force.clone(),
    }));
    drop(guard);
    let worker_term = term.clone();
    // On thread creation failure the closure is dropped, including the owned
    // child guard, so no unmanaged child is left behind.
    thread::Builder::new()
        .name(format!("mole-pty-{id}"))
        .spawn(move || run_session(app, worker_term, id, child, reader, force, permit))
        .map_err(|e| e.to_string())?;
    reservation.active = false;
    Ok(id)
}

// The IPC shape keeps session identity and terminal dimensions explicit.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn term_start(
    app: AppHandle,
    term: State<'_, Terminal>,
    gate: State<'_, OperationGate>,
    scans: State<'_, Scans>,
    id: u64,
    task: Task,
    cols: u16,
    rows: u16,
) -> Result<u64, String> {
    let permit = if matches!(&task, Task::MoleCliManage { .. }) {
        gate.exclusive_operation()?
    } else {
        gate.operation()?
    };
    let engine = engine_dir(&app)?;
    let reservation = term.reserve(id)?;
    let scans = scans.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        start_session(
            app,
            reservation,
            permit,
            engine,
            scans,
            task,
            PtySize {
                rows: rows.max(5),
                cols: cols.max(20),
                pixel_width: 0,
                pixel_height: 0,
            },
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn term_input(term: State<'_, Terminal>, id: u64, data: String) -> Result<(), String> {
    if data.len() > 64 * 1024 {
        return Err("Terminal input too large.".into());
    }
    let mut state = term.0.lock().map_err(|_| "Terminal state unavailable")?;
    if let Some(Slot::Running(s) | Slot::Finishing(s)) = state.slot.as_mut() {
        if s.id == id {
            s.writer
                .write_all(data.as_bytes())
                .map_err(|e| e.to_string())?;
            s.writer.flush().map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn term_resize(term: State<'_, Terminal>, id: u64, cols: u16, rows: u16) {
    if let Ok(state) = term.0.lock() {
        if let Some(Slot::Running(s) | Slot::Finishing(s)) = state.slot.as_ref() {
            if s.id == id {
                let _ = s.master.resize(PtySize {
                    rows: rows.max(5),
                    cols: cols.max(20),
                    pixel_width: 0,
                    pixel_height: 0,
                });
            }
        }
    }
}

/// The first stop request sends Ctrl-C. Force is accepted only after a five
/// second grace period, and the frontend asks for explicit confirmation.
#[tauri::command]
pub fn term_stop(term: State<'_, Terminal>, id: u64, force: bool) -> Result<(), String> {
    let mut state = term.0.lock().map_err(|_| "Terminal state unavailable")?;
    if state.slot.is_none() && id > state.last_id && id <= 9_007_199_254_740_991 {
        state.last_id = id;
        return Ok(());
    }
    match state.slot.as_mut() {
        Some(Slot::Pending(p)) if p.id == id => p.cancelled.store(true, Ordering::Release),
        Some(slot @ (Slot::Running(_) | Slot::Finishing(_))) if slot.id() == id => {
            let finishing = matches!(slot, Slot::Finishing(_));
            let (Slot::Running(s) | Slot::Finishing(s)) = slot else {
                unreachable!()
            };
            if force {
                if finishing {
                    return Err("The main process already exited. Waiting for the remaining terminal output.".into());
                }
                if s.stop_at
                    .is_none_or(|at| at.elapsed() < Duration::from_secs(5))
                {
                    return Err("Wait five seconds after requesting a graceful stop.".into());
                }
                s.force_requested.store(true, Ordering::Release);
            } else if s.stop_at.is_none() {
                s.writer.write_all(&[3]).map_err(|e| e.to_string())?;
                s.writer.flush().map_err(|e| e.to_string())?;
                s.stop_at = Some(Instant::now());
            }
        }
        _ => {}
    }
    Ok(())
}

#[tauri::command]
pub fn term_busy(term: State<'_, Terminal>) -> bool {
    term.busy()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn app(path: &str, name: &str, uninstall_name: &str) -> InventoryApp {
        InventoryApp {
            path: path.into(),
            name: name.into(),
            bundle_id: format!("fixture.{name}"),
            uninstall_name: uninstall_name.into(),
        }
    }
    fn selected(app: &InventoryApp) -> SelectedApp {
        SelectedApp {
            path: app.path.clone(),
            name: app.name.clone(),
            bundle_id: app.bundle_id.clone(),
            uninstall_name: app.uninstall_name.clone(),
        }
    }

    #[test]
    fn selected_app_requires_fresh_unique_exact_match() {
        let a = app(
            "/Applications/Example Editor.app",
            "Example Editor",
            "Example Editor",
        );
        let b = app(
            "/Fixture/Applications/Example Editor.app",
            "Example Editor",
            "Example Editor",
        );
        assert!(verify_direct_selection(&[selected(&a)], &[a, b]).is_err());
        let a = app("/Applications/Fixture.app", "Fixture", "Fixture");
        let mut stale = selected(&a);
        stale.bundle_id = "unexpected".into();
        assert_eq!(verify_direct_selection(&[stale], &[a]).unwrap_err(), STALE);
        let a = app(
            "/Applications/Example Editor.app",
            "Example Editor",
            "example-editor",
        );
        assert!(verify_direct_selection(&[selected(&a)], &[a]).is_err()); // cask alias only, no exact match
        let a = app("/Applications/Fixture.app", "Localized Name", "Fixture");
        let b = app("/Applications/Other.app", "Other", "Other");
        assert_eq!(
            verify_direct_selection(&[selected(&a), selected(&b)], &[a, b]).unwrap(),
            ["Fixture", "Other"]
        );
        let a = app("/Applications/Fixture.app", "Fixture", "--permanent");
        assert!(verify_direct_selection(&[selected(&a)], &[a]).is_err());
        let a = app("/Applications/Fixture.app", "Fixture", "Fixt*");
        assert!(verify_direct_selection(&[selected(&a)], &[a]).is_err());
        let a = app("/Applications/Fixture.app", "Fixture", "Fixture");
        let b = app("/Applications/Other.app", "Fixture", "Other");
        assert!(verify_direct_selection(&[selected(&a)], &[a, b]).is_err());
    }

    #[test]
    fn reservations_never_reuse_ids_and_drop_only_their_session() {
        let term = Terminal::default();
        let reservation = term.reserve(5).unwrap();
        assert!(term.busy());
        assert!(term.reserve(6).is_err());
        term.clear(4);
        assert!(term.busy());
        drop(reservation);
        assert!(!term.busy());
        assert!(term.reserve(5).is_err());
        assert!(term.reserve(6).is_ok());
    }

    #[test]
    fn real_pty_fixture_drains_output_and_reaps_only_owned_child() {
        let pair = native_pty_system()
            .openpty(PtySize {
                cols: 80,
                rows: 20,
                pixel_width: 0,
                pixel_height: 0,
            })
            .unwrap();
        let mut reader = pair.master.try_clone_reader().unwrap();
        nonblocking(pair.master.as_raw_fd().unwrap()).unwrap();
        let mut cmd = CommandBuilder::new("/usr/bin/printf");
        cmd.arg("pty fixture");
        let mut child = OwnedPtyChild {
            child: pair.slave.spawn_command(cmd).unwrap(),
            reaped: false,
        };
        drop(pair.slave);
        let mut bytes = Vec::new();
        let mut buffer = [0u8; 256];
        let deadline = Instant::now() + Duration::from_secs(3);
        let mut eof = false;
        let mut code = None;
        while !(child.reaped && eof) {
            assert!(Instant::now() < deadline, "fixture did not drain");
            if !eof {
                match reader.read(&mut buffer) {
                    Ok(0) => eof = true,
                    Ok(n) => bytes.extend_from_slice(&buffer[..n]),
                    Err(e) if e.kind() == io::ErrorKind::WouldBlock => {}
                    Err(e) if e.raw_os_error() == Some(libc::EIO) => eof = true,
                    Err(e) => panic!("PTY fixture read: {e}"),
                }
            }
            if !child.reaped {
                code = child.poll().unwrap();
            }
            thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(code, Some(0));
        assert_eq!(bytes, b"pty fixture");

        let pair = native_pty_system()
            .openpty(PtySize {
                cols: 80,
                rows: 20,
                pixel_width: 0,
                pixel_height: 0,
            })
            .unwrap();
        let mut cmd = CommandBuilder::new("/bin/sleep");
        cmd.arg("30");
        let mut child = OwnedPtyChild {
            child: pair.slave.spawn_command(cmd).unwrap(),
            reaped: false,
        };
        drop(pair.slave);
        child.force().unwrap();
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            if let Some(code) = child.poll().unwrap() {
                assert_ne!(code, 0);
                break;
            }
            assert!(Instant::now() < deadline);
            thread::sleep(Duration::from_millis(10));
        }
        assert!(child.reaped);
    }

    #[test]
    fn output_retains_partial_codepoint_and_flushes_on_eof() {
        let bytes = "测试🦔".as_bytes();
        let mut pending = bytes[..bytes.len() - 1].to_vec();
        assert_eq!(decode_output(&mut pending, false), "测试");
        assert_eq!(pending.len(), 3);
        pending.push(*bytes.last().unwrap());
        assert_eq!(decode_output(&mut pending, false), "🦔");
        pending.extend_from_slice(&[0xff, 0xf0]);
        assert_eq!(decode_output(&mut pending, false), "�");
        assert_eq!(decode_output(&mut pending, true), "�");
    }
}
