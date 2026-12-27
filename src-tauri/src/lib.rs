mod cli_manage;
mod mac_update;
mod mole;
mod operation_gate;
mod term;
mod update;

use tauri::{Emitter, Manager, RunEvent, WindowEvent};

pub fn run() {
    if mac_update::run_helper_if_requested() {
        return;
    }
    let instance = match mac_update::instance_lock() {
        Ok(lock) => lock,
        Err(error) => {
            eprintln!("MooMole: {error}");
            return;
        }
    };
    if let Err(error) = mac_update::mark_booting() {
        eprintln!("MooMole update boot identity: {error}");
        return;
    }
    tauri::Builder::default()
        .manage(instance)
        .manage(operation_gate::OperationGate::default())
        .manage(mole::Scans::default())
        .manage(term::Terminal::default())
        .manage(update::Updates::default())
        .invoke_handler(tauri::generate_handler![
            mole::query,
            mole::cancel_scan,
            mole::choose_directory,
            mole::engine_info,
            cli_manage::mole_cli_local,
            cli_manage::mole_cli_latest,
            mole::app_icon,
            mole::reveal,
            mole::open_trash,
            mole::open_link,
            term::term_start,
            term::term_input,
            term::term_resize,
            term::term_stop,
            term::term_busy,
            operation_gate::operation_busy,
            update::update_check,
            update::update_download,
            update::update_install,
            update::update_ready,
            update::update_maintenance,
            update::update_recovery_notice,
        ])
        .build(tauri::generate_context!())
        .expect("error while building MooMole")
        .run(|app, event| match event {
            RunEvent::WindowEvent {
                event: WindowEvent::CloseRequested { api, .. },
                ..
            } if !app
                .state::<operation_gate::OperationGate>()
                .begin_close(false) =>
            {
                api.prevent_close();
                let _ = app.emit("operation-exit-blocked", ());
            }
            RunEvent::ExitRequested { code, api, .. }
                if !app
                    .state::<operation_gate::OperationGate>()
                    .begin_close(code.is_some()) =>
            {
                api.prevent_exit();
                let _ = app.emit("operation-exit-blocked", ());
            }
            _ => {}
        });
}
