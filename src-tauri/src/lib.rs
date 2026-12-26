mod mole;
mod term;
mod update;

pub fn run() {
    tauri::Builder::default()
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
        ])
        .run(tauri::generate_context!())
        .expect("error while running MooMole");
}
