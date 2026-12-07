#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod askpass;
mod exports;
mod profiles;
mod ssh;
mod vault;

use tauri::{Manager, WindowEvent};

fn main() {
    if askpass::is_helper() {
        std::process::exit(if askpass::run_helper().is_ok() { 0 } else { 1 });
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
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
            profiles::delete_profile_folder,
            profiles::save_profile,
            profiles::update_profiles,
            profiles::delete_profile,
            profiles::import_profiles,
            vault::list_credentials,
            vault::save_credential,
            vault::delete_credential,
            exports::save_text,
            ssh::validate_endpoint,
            ssh::start_session,
            ssh::list_serial_ports,
            ssh::start_serial_session,
            ssh::write_session,
            ssh::resize_session,
            ssh::close_session,
            ssh::set_session_logging,
        ])
        .run(tauri::generate_context!())
        .expect("could not launch Switchyard SSH");
}
