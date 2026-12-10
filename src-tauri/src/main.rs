#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod askpass;
mod cli;
mod exports;
mod known_hosts;
mod logging;
mod profiles;
mod settings_export;
mod ssh;
mod telnet;
mod updates;
mod vault;

use tauri::{Manager, WindowEvent};

fn main() {
    if askpass::is_helper() {
        std::process::exit(if askpass::run_helper().is_ok() { 0 } else { 1 });
    }
    // `--export`, `--import` and `--list-sessions` run headlessly; no flags
    // starts the desktop workspace.
    if let Some(code) = cli::run_from_args(std::env::args().skip(1).collect()) {
        std::process::exit(code);
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(ssh::Sessions::default())
        .setup(|app| {
            let directory = app.path().app_data_dir()?;
            app.manage(profiles::Profiles::new(directory.clone()));
            app.manage(vault::Vault::new(directory));
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, WindowEvent::Destroyed) {
                window.state::<ssh::Sessions>().close_all();
            }
        })
        .invoke_handler(tauri::generate_handler![
            profiles::list_profiles,
            profiles::rename_profile_folder,
            profiles::move_profile_entries,
            profiles::delete_profile_folders,
            profiles::save_profile,
            profiles::update_profiles,
            profiles::delete_profile,
            profiles::import_profiles,
            vault::list_credentials,
            vault::save_credential,
            vault::delete_credential,
            settings_export::import_settings_logins,
            exports::save_text,
            exports::open_printable,
            known_hosts::list_known_hosts,
            known_hosts::remove_known_host,
            ssh::validate_endpoint,
            ssh::start_session,
            ssh::start_network_session,
            ssh::list_serial_ports,
            ssh::start_serial_session,
            ssh::write_session,
            ssh::resize_session,
            ssh::close_session,
            ssh::set_session_logging,
            updates::check_for_update,
            updates::open_release_page,
            updates::open_issue_page,
            updates::install_update,
            updates::restart_app,
        ])
        .run(tauri::generate_context!())
        .expect("could not launch Switchyard SSH");
}
