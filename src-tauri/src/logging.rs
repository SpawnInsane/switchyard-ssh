use chrono::{Local, NaiveDate, NaiveDateTime};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
};
use uuid::Uuid;

/// How bytes from the terminal stream are written to a session log.
#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum LogMode {
    /// Byte-for-byte copy of everything the remote side sent, including escapes.
    #[default]
    Raw,
    /// Printable text as it appeared on screen, with escape sequences removed.
    Screen,
}

/// Per-session logging configuration, equivalent to a terminal client's log-file page.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct LogSettings {
    pub mode: LogMode,
    /// File name template. Supports `%h` (host), `%s` (session id) and strftime
    /// tokens such as `%Y%m%d`. Empty means a generated name.
    pub filename: String,
    /// Begin logging as soon as the session connects.
    pub start_on_connect: bool,
    /// Prefix every logged line with a timestamp.
    pub timestamp: bool,
    /// Start a new file when the local date changes.
    pub midnight_rollover: bool,
    /// Add `-1`, `-2`, ... instead of overwriting an existing log file.
    pub unique_name: bool,
    /// Append to an existing file instead of refusing to reuse it.
    pub append: bool,
}

impl Default for LogSettings {
    fn default() -> Self {
        Self {
            mode: LogMode::Raw,
            filename: String::new(),
            start_on_connect: false,
            timestamp: false,
            midnight_rollover: false,
            unique_name: true,
            append: false,
        }
    }
}

const MAX_FILENAME: usize = 120;

impl LogSettings {
    pub fn validate(&self) -> Result<(), String> {
        if self.filename.chars().count() > MAX_FILENAME
            || self.filename.chars().any(char::is_control)
            || self.filename.contains(['/', '\\', ':', '\0'])
            || self.filename.starts_with('.')
        {
            return Err(
                "Use a log file name of up to 120 characters without folders, colons, or control characters."
                    .into(),
            );
        }
        let template = self.filename.replace("%h", "host").replace("%s", "session");
        if chrono::format::StrftimeItems::new(&template)
            .any(|item| matches!(item, chrono::format::Item::Error))
        {
            return Err("The log file name contains an unsupported % token.".into());
        }
        Ok(())
    }

    fn file_name(&self, id: Uuid, host: &str, at: NaiveDateTime, attempt: u32) -> String {
        let template = if self.filename.trim().is_empty() {
            let host = sanitize_host(host);
            if host.is_empty() {
                format!("switchyard-session-{}.log", at.format("%Y%m%d-%H%M%S"))
            } else {
                format!("switchyard-{host}-{}.log", at.format("%Y%m%d-%H%M%S"))
            }
        } else {
            let expanded = self
                .filename
                .trim()
                .replace("%h", &sanitize_host(host))
                .replace("%s", &id.simple().to_string()[..8]);
            at.format(&expanded).to_string()
        };
        if attempt == 0 {
            template
        } else {
            let (stem, extension) = match template.rsplit_once('.') {
                Some((stem, extension)) if !stem.is_empty() => (stem, format!(".{extension}")),
                _ => (template.as_str(), String::new()),
            };
            format!("{stem}-{attempt}{extension}")
        }
    }
}

fn sanitize_host(host: &str) -> String {
    host.chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.') {
                ch
            } else {
                '_'
            }
        })
        .take(60)
        .collect()
}

/// A line-oriented log file writer with timestamping, rotation and unique naming.
pub struct LogWriter {
    settings: LogSettings,
    directory: PathBuf,
    file: File,
    path: PathBuf,
    day: NaiveDate,
    pending: String,
    id: Uuid,
    host: String,
}

impl LogWriter {
    pub fn open(
        directory: &Path,
        id: Uuid,
        host: &str,
        settings: &LogSettings,
    ) -> Result<Self, String> {
        Self::open_at(directory, id, host, settings, Local::now().naive_local())
    }

    pub fn open_at(
        directory: &Path,
        id: Uuid,
        host: &str,
        settings: &LogSettings,
        now: NaiveDateTime,
    ) -> Result<Self, String> {
        settings.validate()?;
        fs::create_dir_all(directory)
            .map_err(|err| format!("Could not create log directory: {err}"))?;
        let (file, path) = create_file(directory, id, host, settings, now)?;
        Ok(Self {
            settings: settings.clone(),
            directory: directory.to_owned(),
            file,
            path,
            day: now.date(),
            pending: String::new(),
            id,
            host: host.to_owned(),
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn write(&mut self, bytes: &[u8]) -> Result<(), String> {
        self.write_at(bytes, Local::now().naive_local())
    }

    pub fn write_at(&mut self, bytes: &[u8], now: NaiveDateTime) -> Result<(), String> {
        if self.settings.midnight_rollover && now.date() != self.day {
            self.rotate(now)?;
        }
        let payload = match self.settings.mode {
            LogMode::Raw => bytes.to_vec(),
            LogMode::Screen => strip_ansi(bytes),
        };
        if self.settings.timestamp {
            self.write_timestamped(&payload, now)
        } else {
            self.file
                .write_all(&payload)
                .map_err(|err| format!("Session logging stopped: {err}"))
        }
    }

    /// Write any partially buffered line. Called on shutdown.
    pub fn flush(&mut self) -> Result<(), String> {
        if self.pending.is_empty() {
            return Ok(());
        }
        let line = std::mem::take(&mut self.pending);
        self.file
            .write_all(line.as_bytes())
            .and_then(|()| self.file.write_all(b"\n"))
            .and_then(|()| self.file.flush())
            .map_err(|err| format!("Session logging stopped: {err}"))
    }

    fn write_timestamped(&mut self, payload: &[u8], now: NaiveDateTime) -> Result<(), String> {
        self.pending.push_str(&String::from_utf8_lossy(payload));
        let stamp = now.format("%Y-%m-%d %H:%M:%S");
        let mut output = String::new();
        while let Some(index) = self.pending.find('\n') {
            let line: String = self.pending.drain(..=index).collect();
            output.push_str(&format!("[{stamp}] {}", line.replace('\r', "")));
            if !line.ends_with('\n') {
                output.push('\n');
            }
        }
        if output.is_empty() {
            return Ok(());
        }
        self.file
            .write_all(output.as_bytes())
            .map_err(|err| format!("Session logging stopped: {err}"))
    }

    fn rotate(&mut self, now: NaiveDateTime) -> Result<(), String> {
        self.flush()?;
        let (file, path) = create_file(
            &self.directory,
            self.id,
            &self.host,
            &self.settings,
            now,
        )?;
        self.file = file;
        self.path = path;
        self.day = now.date();
        Ok(())
    }
}

fn create_file(
    directory: &Path,
    id: Uuid,
    host: &str,
    settings: &LogSettings,
    now: NaiveDateTime,
) -> Result<(File, PathBuf), String> {
    let mut attempt = 0;
    loop {
        let name = settings.file_name(id, host, now, attempt);
        let path = directory.join(name);
        if path.exists() && !settings.append {
            if settings.unique_name {
                attempt += 1;
                if attempt > 999 {
                    return Err("Could not find an unused log file name.".into());
                }
                continue;
            }
            return Err(format!(
                "{} already exists. Choose another log file name.",
                path.file_name().unwrap_or_default().to_string_lossy()
            ));
        }
        let mut builder = OpenOptions::new();
        builder.create(true).write(true);
        if settings.append {
            builder.append(true);
        } else {
            builder.truncate(true);
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            builder.mode(0o600);
        }
        let file = builder
            .open(&path)
            .map_err(|err| format!("Could not create session log: {err}"))?;
        return Ok((file, path));
    }
}

/// Remove ANSI escape sequences and control bytes, keeping newlines and tabs.
pub fn strip_ansi(input: &[u8]) -> Vec<u8> {
    let mut output = Vec::with_capacity(input.len());
    let mut index = 0;
    while index < input.len() {
        let byte = input[index];
        match byte {
            0x1b => {
                index += 1;
                if index >= input.len() {
                    break;
                }
                match input[index] {
                    b'[' => {
                        index += 1;
                        while index < input.len() {
                            let current = input[index];
                            index += 1;
                            if (0x40..=0x7e).contains(&current) {
                                break;
                            }
                        }
                    }
                    b']' | b'P' | b'X' | b'^' | b'_' => {
                        index += 1;
                        while index < input.len() {
                            if input[index] == 0x07 {
                                index += 1;
                                break;
                            }
                            if input[index] == 0x1b && input.get(index + 1) == Some(&b'\\') {
                                index += 2;
                                break;
                            }
                            index += 1;
                        }
                    }
                    _ => index += 1,
                }
            }
            b'\n' | b'\r' | b'\t' => {
                output.push(byte);
                index += 1;
            }
            0x00..=0x1f | 0x7f => index += 1,
            _ => {
                output.push(byte);
                index += 1;
            }
        }
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::NaiveDate;

    fn at(year: i32, month: u32, day: u32, hour: u32, minute: u32) -> NaiveDateTime {
        NaiveDate::from_ymd_opt(year, month, day)
            .unwrap()
            .and_hms_opt(hour, minute, 0)
            .unwrap()
    }

    #[test]
    fn screen_mode_drops_escape_sequences_and_control_bytes() {
        let input = b"\x1b[1;32mup\x1b[0m\r\n\x1b]0;title\x07switch\x00";
        assert_eq!(strip_ansi(input), b"up\r\nswitch");
        assert_eq!(strip_ansi(b"\x1b[?25lhidden\x1b[2K"), b"hidden");
        assert_eq!(strip_ansi(b"\x1b]0;unterminated"), b"");
    }

    #[test]
    fn timestamps_each_complete_line_and_holds_partial_lines() {
        let directory = tempfile::tempdir().unwrap();
        let settings = LogSettings {
            timestamp: true,
            ..LogSettings::default()
        };
        let mut log = LogWriter::open_at(
            directory.path(),
            Uuid::nil(),
            "core-switch",
            &settings,
            at(2026, 1, 2, 3, 4),
        )
        .unwrap();
        log.write_at(b"first line\nsecond", at(2026, 1, 2, 3, 4)).unwrap();
        let text = fs::read_to_string(log.path()).unwrap();
        assert_eq!(text, "[2026-01-02 03:04:00] first line\n");
        log.write_at(b" line\n", at(2026, 1, 2, 3, 5)).unwrap();
        let text = fs::read_to_string(log.path()).unwrap();
        assert_eq!(
            text,
            "[2026-01-02 03:04:00] first line\n[2026-01-02 03:05:00] second line\n"
        );
    }

    #[test]
    fn unique_names_never_overwrite_an_existing_log() {
        let directory = tempfile::tempdir().unwrap();
        let settings = LogSettings {
            filename: "capture.log".into(),
            ..LogSettings::default()
        };
        let first = LogWriter::open_at(
            directory.path(),
            Uuid::nil(),
            "router",
            &settings,
            at(2026, 1, 2, 3, 4),
        )
        .unwrap();
        let second = LogWriter::open_at(
            directory.path(),
            Uuid::nil(),
            "router",
            &settings,
            at(2026, 1, 2, 3, 4),
        )
        .unwrap();
        assert!(first.path().ends_with("capture.log"));
        assert!(second.path().ends_with("capture-1.log"));

        let strict = LogSettings {
            unique_name: false,
            ..settings
        };
        assert!(
            LogWriter::open_at(
                directory.path(),
                Uuid::nil(),
                "router",
                &strict,
                at(2026, 1, 2, 3, 4)
            )
            .is_err()
        );
    }

    #[test]
    fn expands_tokens_and_rejects_path_like_names() {
        let directory = tempfile::tempdir().unwrap();
        let settings = LogSettings {
            filename: "%h-%Y%m%d.log".into(),
            ..LogSettings::default()
        };
        let log = LogWriter::open_at(
            directory.path(),
            Uuid::nil(),
            "core/switch 1",
            &settings,
            at(2026, 1, 2, 3, 4),
        )
        .unwrap();
        assert!(log.path().ends_with("core_switch_1-20260102.log"));

        let invalid = LogSettings {
            filename: "../escape.log".into(),
            ..LogSettings::default()
        };
        assert!(
            LogWriter::open_at(
                directory.path(),
                Uuid::nil(),
                "router",
                &invalid,
                at(2026, 1, 2, 3, 4)
            )
            .is_err()
        );

        let bad_token = LogSettings {
            filename: "capture-100%.log".into(),
            ..LogSettings::default()
        };
        assert!(
            LogWriter::open_at(
                directory.path(),
                Uuid::nil(),
                "router",
                &bad_token,
                at(2026, 1, 2, 3, 4)
            )
            .is_err()
        );
    }

    #[test]
    fn midnight_rollover_starts_a_new_file() {
        let directory = tempfile::tempdir().unwrap();
        let settings = LogSettings {
            midnight_rollover: true,
            filename: "daily-%Y%m%d.log".into(),
            ..LogSettings::default()
        };
        let mut log = LogWriter::open_at(
            directory.path(),
            Uuid::nil(),
            "router",
            &settings,
            at(2026, 1, 2, 23, 59),
        )
        .unwrap();
        log.write_at(b"before midnight\n", at(2026, 1, 2, 23, 59))
            .unwrap();
        log.write_at(b"after midnight\n", at(2026, 1, 3, 0, 1))
            .unwrap();
        let first = fs::read_to_string(directory.path().join("daily-20260102.log")).unwrap();
        let second = fs::read_to_string(directory.path().join("daily-20260103.log")).unwrap();
        assert_eq!(first, "before midnight\n");
        assert_eq!(second, "after midnight\n");
        assert!(log.path().ends_with("daily-20260103.log"));
    }
}
