#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod exports;
mod profiles;
mod ssh;

use tauri::{Manager, WindowEvent};

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(ssh::Sessions::default())
        .setup(|app| {
            app.manage(profiles::Profiles::new(app.path().app_data_dir()?));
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
            profiles::save_profile,
            profiles::update_profiles,
            profiles::delete_profile,
            profiles::import_profiles,
            exports::save_text,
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
