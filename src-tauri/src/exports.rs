use serde::Deserialize;
use std::io::Write;
use std::process::Command;
use tauri_plugin_dialog::DialogExt;
use tempfile::NamedTempFile;
use uuid::Uuid;

fn escape_html(text: &str) -> String {
    let mut output = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '&' => output.push_str("&amp;"),
            '<' => output.push_str("&lt;"),
            '>' => output.push_str("&gt;"),
            '"' => output.push_str("&quot;"),
            _ => output.push(ch),
        }
    }
    output
}

fn printable_html(text: &str) -> String {
    format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><title>Switchyard transcript</title>\
         <style>body{{margin:24px;font:12px/1.45 ui-monospace,Consolas,monospace}}\
         pre{{white-space:pre-wrap;word-break:break-word}}</style></head>\
         <body><h1 style=\"font:600 16px system-ui\">Switchyard transcript</h1>\
         <pre>{}</pre></body></html>",
        escape_html(text)
    )
}

/// Write the transcript to a printable page and hand it to the OS viewer.
#[tauri::command]
pub async fn open_printable(text: String) -> Result<bool, String> {
    if text.len() > 20 * 1024 * 1024 {
        return Err("This transcript exceeds 20 MB. Save it instead.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let path = std::env::temp_dir().join(format!("switchyard-transcript-{}.html", Uuid::new_v4()));
        std::fs::write(&path, printable_html(&text))
            .map_err(|err| format!("Could not write the printable transcript: {err}"))?;
        #[cfg(windows)]
        let opened = Command::new("cmd").arg("/C").arg("start").arg("").arg(&path).spawn();
        #[cfg(target_os = "macos")]
        let opened = Command::new("open").arg(&path).spawn();
        #[cfg(all(unix, not(target_os = "macos")))]
        let opened = Command::new("xdg-open").arg(&path).spawn();
        opened
            .map(|_| true)
            .map_err(|err| format!("Could not open the printable transcript: {err}"))
    })
    .await
    .map_err(|_| "Could not prepare the printable transcript.".to_string())?
}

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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn printable_pages_escape_markup_from_terminal_output() {
        let html = printable_html("<script>alert('x')</script> & \"quoted\"");
        assert!(html.contains("&lt;script&gt;alert('x')&lt;/script&gt; &amp; &quot;quoted&quot;"));
        assert!(!html.contains("<script>"));
        assert!(html.starts_with("<!doctype html>"));
    }
}
