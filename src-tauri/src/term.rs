//! Runs Mole's modifying commands (clean / optimize / uninstall) inside a
//! pseudo-terminal so Mole's own previews, confirmations and sudo prompts are
//! shown to the user unchanged. The app never answers prompts on its own.

use crate::mole::{engine_dir, home, PATH_ENV};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use std::{
    io::{Read, Write},
    sync::{Arc, Mutex},
};
use tauri::{AppHandle, Emitter, State};

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Task {
    Clean { dry_run: bool },
    Optimize { dry_run: bool },
    Uninstall { names: Vec<String> },
}

impl Task {
    fn args(&self) -> Result<Vec<String>, String> {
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
            Task::Uninstall { names } => {
                if names.is_empty() {
                    return Err("No app selected".into());
                }
                if names
                    .iter()
                    .any(|n| n.trim().is_empty() || n.starts_with('-'))
                {
                    return Err("Invalid app name".into());
                }
                [vec!["uninstall".to_string()], names.clone()].concat()
            }
        })
    }
}

struct Session {
    id: u64,
    writer: Box<dyn Write + Send>,
    master: Box<dyn MasterPty + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

#[derive(Default)]
pub struct Terminal {
    session: Arc<Mutex<Option<Session>>>,
    next: Mutex<u64>,
}

impl Terminal {
    pub fn busy(&self) -> bool {
        self.session.lock().unwrap().is_some()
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

#[tauri::command]
pub fn term_start(
    app: AppHandle,
    term: State<'_, Terminal>,
    gate: State<'_, crate::operation_gate::OperationGate>,
    task: Task,
    cols: u16,
    rows: u16,
) -> Result<u64, String> {
    let permit = gate.operation()?;
    let args = task.args()?;
    let engine = engine_dir(&app)?;
    let mut guard = term.session.lock().unwrap();
    if guard.is_some() {
        return Err("Another task is still running".into());
    }
    let pair = native_pty_system()
        .openpty(PtySize {
            rows: rows.max(5),
            cols: cols.max(20),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| e.to_string())?;
    let mut cmd = CommandBuilder::new(engine.join("mole"));
    cmd.args(&args);
    cmd.cwd(home());
    cmd.env("PATH", PATH_ENV);
    cmd.env("TERM", "xterm-256color");
    cmd.env("LANG", "en_US.UTF-8");
    let mut child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let id = {
        let mut next = term.next.lock().unwrap();
        *next += 1;
        *next
    };
    *guard = Some(Session {
        id,
        writer,
        master: pair.master,
        killer: child.clone_killer(),
    });
    drop(guard);

    let out = app.clone();
    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        let mut pending: Vec<u8> = Vec::new();
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 {
                break;
            }
            pending.extend_from_slice(&buf[..n]);
            // Emit only complete UTF-8; keep a trailing partial sequence.
            let valid = match std::str::from_utf8(&pending) {
                Ok(_) => pending.len(),
                Err(e) if e.error_len().is_none() => e.valid_up_to(),
                Err(_) => pending.len(),
            };
            let chunk: Vec<u8> = pending.drain(..valid).collect();
            let data = String::from_utf8_lossy(&chunk).into_owned();
            let _ = out.emit("term-data", Data { id, data });
        }
    });

    let sessions = term.session.clone();
    std::thread::spawn(move || {
        let _permit = permit;
        let code = child.wait().ok().map(|s| s.exit_code());
        let mut guard = sessions.lock().unwrap();
        if guard.as_ref().map(|s| s.id) == Some(id) {
            *guard = None;
        }
        drop(guard);
        let _ = app.emit("term-exit", Exit { id, code });
    });
    Ok(id)
}

#[tauri::command]
pub fn term_input(term: State<'_, Terminal>, data: String) -> Result<(), String> {
    if let Some(s) = term.session.lock().unwrap().as_mut() {
        s.writer
            .write_all(data.as_bytes())
            .map_err(|e| e.to_string())?;
        s.writer.flush().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn term_resize(term: State<'_, Terminal>, cols: u16, rows: u16) {
    if let Some(s) = term.session.lock().unwrap().as_ref() {
        let _ = s.master.resize(PtySize {
            rows: rows.max(5),
            cols: cols.max(20),
            pixel_width: 0,
            pixel_height: 0,
        });
    }
}

/// Sends Ctrl-C first (Mole handles SIGINT and stops cleanly), the UI can
/// call again with `force` if the process does not exit.
#[tauri::command]
pub fn term_stop(term: State<'_, Terminal>, force: bool) -> Result<(), String> {
    if let Some(s) = term.session.lock().unwrap().as_mut() {
        if force {
            s.killer.kill().map_err(|e| e.to_string())?;
        } else {
            let _ = s.writer.write_all(&[3]);
            let _ = s.writer.flush();
        }
    }
    Ok(())
}

#[tauri::command]
pub fn term_busy(term: State<'_, Terminal>) -> bool {
    term.busy()
}
