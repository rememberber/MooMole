mod mac_update;
mod mole;
mod operation_gate;
mod term;
mod update;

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
            mole::engine_info,
            mole::reveal,
            mole::open_trash,
            mole::open_link,
            term::term_start,
            term::term_input,
            term::term_resize,
            term::term_stop,
            term::term_busy,
            update::update_check,
            update::update_download,
            update::update_install,
            update::update_ready,
            update::update_maintenance,
            update::update_recovery_notice,
        ])
        .run(tauri::generate_context!())
        .expect("error while running MooMole");
}
