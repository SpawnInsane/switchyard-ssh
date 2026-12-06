#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod profiles;
mod ssh;

use tauri::{Manager, WindowEvent};

fn main() {
    tauri::Builder::default()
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
            profiles::save_profile,
            profiles::delete_profile,
            ssh::start_session,
            ssh::write_session,
            ssh::resize_session,
            ssh::close_session,
        ])
        .run(tauri::generate_context!())
        .expect("could not launch Switchyard SSH");
}
