use serde::Deserialize;
use std::io::Write;
use tauri_plugin_dialog::DialogExt;
use tempfile::NamedTempFile;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExportKind {
    Profiles,
    Commands,
    Transcript,
    Notes,
}

#[tauri::command]
pub async fn save_text(
    app: tauri::AppHandle,
    kind: ExportKind,
    text: String,
) -> Result<bool, String> {
    if text.len() > 20 * 1024 * 1024 {
        return Err("This export exceeds 20 MB. Try exporting a smaller selection.".into());
    }
    let (filename, label, extension) = match kind {
        ExportKind::Profiles => ("switchyard-devices.json", "Device backup", "json"),
        ExportKind::Commands => ("switchyard-commands.json", "Command backup", "json"),
        ExportKind::Transcript => ("switchyard-transcript.txt", "Text transcript", "txt"),
        ExportKind::Notes => ("switchyard-notes.txt", "Text file", "txt"),
    };
    tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = app
            .dialog()
            .file()
            .set_title(label)
            .set_file_name(filename)
            .add_filter(label, &[extension])
            .blocking_save_file()
        else {
            return Ok(false);
        };
        let path = path.into_path().map_err(|err| err.to_string())?;
        let parent = path
            .parent()
            .ok_or("Select a local folder for this export.")?;
        let mut output = NamedTempFile::new_in(parent).map_err(|err| err.to_string())?;
        output
            .write_all(text.as_bytes())
            .map_err(|err| err.to_string())?;
        output.persist(path).map_err(|err| err.to_string())?;
        Ok(true)
    })
    .await
    .map_err(|err| err.to_string())?
}
