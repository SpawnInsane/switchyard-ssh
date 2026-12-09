//! Headless command-line parity with the desktop workspace.
//!
//! GUI launch with no arguments is unchanged; `--import`, `--export` and
//! `--list-sessions` operate on the same `profiles.json` the app uses, which
//! makes configuration migration scriptable (SecureCRT `/IMPORT`, `/EXPORT`).

use crate::profiles::{Profiles, SessionFilter};
use std::{
    io::Write,
    path::{Path, PathBuf},
};

const IDENTIFIER: &str = "com.spawninsane.switchyard-ssh";

#[derive(Debug, PartialEq, Eq)]
pub enum Command {
    Help,
    Version,
    List,
    Export {
        path: PathBuf,
        filter: SessionFilter,
    },
    Import {
        path: PathBuf,
    },
}

fn next_value(args: &[String], index: &mut usize, flag: &str) -> Result<String, String> {
    *index += 1;
    args.get(*index)
        .cloned()
        .ok_or_else(|| format!("'{flag}' requires an argument."))
}

pub fn parse(args: &[String]) -> Result<Option<Command>, String> {
    if args.is_empty() {
        return Ok(None);
    }
    let mut export: Option<PathBuf> = None;
    let mut import: Option<PathBuf> = None;
    let mut include = Vec::new();
    let mut exclude = Vec::new();
    let mut list = false;
    let mut index = 0;
    while index < args.len() {
        let arg = args[index].clone();
        match arg.as_str() {
            "-h" | "--help" => return Ok(Some(Command::Help)),
            "-V" | "--version" => return Ok(Some(Command::Version)),
            "--list-sessions" => list = true,
            "--export" => {
                if export.is_some() {
                    return Err("--export was given more than once.".into());
                }
                export = Some(PathBuf::from(next_value(args, &mut index, &arg)?));
            }
            "--import" => {
                if import.is_some() {
                    return Err("--import was given more than once.".into());
                }
                import = Some(PathBuf::from(next_value(args, &mut index, &arg)?));
            }
            "--include" => include.push(next_value(args, &mut index, &arg)?),
            "--exclude" => exclude.push(next_value(args, &mut index, &arg)?),
            other => return Err(format!("unknown option '{other}'.")),
        }
        index += 1;
    }
    if export.is_some() && import.is_some() {
        return Err("choose either --export or --import.".into());
    }
    if list && (export.is_some() || import.is_some()) {
        return Err("--list-sessions cannot be combined with --export or --import.".into());
    }
    if !include.is_empty() || !exclude.is_empty() {
        if export.is_none() {
            return Err("--include and --exclude only apply to --export.".into());
        }
        for pattern in include.iter().chain(exclude.iter()) {
            if pattern.trim().is_empty() || pattern.chars().count() > 120 {
                return Err("Use filter patterns of 1–120 characters.".into());
            }
        }
    }
    if let Some(path) = export {
        return Ok(Some(Command::Export {
            path,
            filter: SessionFilter { include, exclude },
        }));
    }
    if let Some(path) = import {
        return Ok(Some(Command::Import { path }));
    }
    if list {
        return Ok(Some(Command::List));
    }
    Err("no command was given.".into())
}

pub fn usage() -> String {
    format!(
        "Switchyard SSH {}\n\n\
         Usage:\n  \
         switchyard-ssh                           open the desktop app\n  \
         switchyard-ssh --list-sessions           print saved devices\n  \
         switchyard-ssh --export FILE [--include PATTERN] [--exclude PATTERN]\n  \
         switchyard-ssh --import FILE\n\n\
         Filters match a device name, folder, or folder/name and support * and ?.\n\
         Devices are exported without passwords or local vault references.\n\n\
         Options:\n  \
         -h, --help      show this help\n  \
         -V, --version   show the version\n",
        env!("CARGO_PKG_VERSION")
    )
}

/// Platform application-data directory used for `profiles.json`.
pub fn config_dir() -> Result<PathBuf, String> {
    if let Some(directory) = std::env::var_os("SWITCHYARD_CONFIG_DIR") {
        return Ok(PathBuf::from(directory));
    }
    #[cfg(windows)]
    {
        std::env::var_os("APPDATA")
            .map(|base| PathBuf::from(base).join(IDENTIFIER))
            .ok_or_else(|| "APPDATA is not set, so the device library cannot be located.".into())
    }
    #[cfg(target_os = "macos")]
    {
        std::env::var_os("HOME")
            .map(|home| {
                PathBuf::from(home)
                    .join("Library/Application Support")
                    .join(IDENTIFIER)
            })
            .ok_or_else(|| "HOME is not set, so the device library cannot be located.".into())
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/share")))
            .map(|base| base.join(IDENTIFIER))
            .ok_or_else(|| "HOME is not set, so the device library cannot be located.".into())
    }
}

fn display(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

pub fn execute(command: Command, store: &Profiles) -> Result<String, String> {
    match command {
        Command::Help => Ok(usage()),
        Command::Version => Ok(format!("Switchyard SSH {}", env!("CARGO_PKG_VERSION"))),
        Command::List => {
            let lines = store.summarize()?;
            if lines.is_empty() {
                Ok("No saved devices.".into())
            } else {
                Ok(lines.join("\n"))
            }
        }
        Command::Export { path, filter } => {
            let count = store.export_backup(&path, &filter)?;
            Ok(format!(
                "Exported {count} {} to {}.",
                if count == 1 { "device" } else { "devices" },
                display(&path)
            ))
        }
        Command::Import { path } => {
            let (added, skipped) = store.import_backup(&path)?;
            Ok(format!(
                "Imported {added} {} ({skipped} already present).",
                if added == 1 { "device" } else { "devices" }
            ))
        }
    }
}

/// Run a headless command when one was requested. Returns an exit code, or
/// `None` when the desktop app should start.
pub fn run_from_args(args: Vec<String>) -> Option<i32> {
    let command = match parse(&args) {
        Ok(Some(command)) => command,
        Ok(None) => return None,
        Err(error) => {
            eprintln!("switchyard-ssh: {error}\n\n{}", usage());
            return Some(2);
        }
    };
    if matches!(command, Command::Help | Command::Version) {
        let mut output = std::io::stdout();
        let text = execute(command, &Profiles::new(PathBuf::from("."))).unwrap_or_default();
        let _ = writeln!(output, "{text}");
        return Some(0);
    }
    let directory = match config_dir() {
        Ok(directory) => directory,
        Err(error) => {
            eprintln!("switchyard-ssh: {error}");
            return Some(1);
        }
    };
    let store = Profiles::new(directory);
    match execute(command, &store) {
        Ok(text) => {
            let _ = writeln!(std::io::stdout(), "{text}");
            Some(0)
        }
        Err(error) => {
            eprintln!("switchyard-ssh: {error}");
            Some(1)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profiles::glob;

    fn args(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| value.to_string()).collect()
    }

    #[test]
    fn no_arguments_starts_the_desktop_app() {
        assert_eq!(parse(&[]).unwrap(), None);
    }

    #[test]
    fn parses_export_with_filters_and_rejects_bad_combinations() {
        let command = parse(&args(&[
            "--export",
            "backup.json",
            "--include",
            "Lab/*",
            "--exclude",
            "*test*",
        ]))
        .unwrap()
        .unwrap();
        assert_eq!(
            command,
            Command::Export {
                path: PathBuf::from("backup.json"),
                filter: SessionFilter {
                    include: vec!["Lab/*".into()],
                    exclude: vec!["*test*".into()],
                },
            }
        );
        assert!(parse(&args(&["--export"])).is_err());
        assert!(parse(&args(&["--bogus"])).is_err());
        assert!(parse(&args(&["--include", "Lab"])).is_err());
        assert!(parse(&args(&["--import", "a.json", "--export", "b.json"])).is_err());
        assert!(parse(&args(&["--list-sessions", "--import", "a.json"])).is_err());
    }

    #[test]
    fn glob_matches_names_folders_and_paths() {
        assert!(glob("lab/*", "lab/switches"));
        assert!(glob("*switch*", "core-switch-1"));
        assert!(glob("c?re", "core"));
        assert!(!glob("c?re", "core1"));
        assert!(glob("*", ""));
        assert!(!glob("lab", "lab/switches"));
        assert!(glob("", ""));
    }

    #[test]
    fn export_then_import_round_trips_without_secrets() {
        let directory = tempfile::tempdir().unwrap();
        let store = Profiles::new(directory.path().to_owned());
        let backup = directory.path().join("backup.json");
        let sample = |name: &str, group: &str, host: &str, protocol: &str| {
            serde_json::from_value::<crate::profiles::Profile>(serde_json::json!({
                "id": uuid::Uuid::new_v4(),
                "name": name, "group": group, "host": host, "username": "", "port": null,
                "protocol": protocol, "credentialId": "5c0d1d31-6a51-4a44-9d3f-6f4cf9a1e9a2"
            }))
            .unwrap()
        };
        store
            .write(&[
                sample("Core", "Lab/Switches", "core.example", "ssh"),
                sample("Branch", "Lab/Routers", "branch.example", "telnet"),
                sample("Prod", "Prod", "prod.example", "ssh"),
            ])
            .unwrap();

        let filter = SessionFilter {
            include: vec!["Lab/*".into()],
            ..SessionFilter::default()
        };
        assert_eq!(store.export_backup(&backup, &filter).unwrap(), 2);
        let text = std::fs::read_to_string(&backup).unwrap();
        assert!(text.contains("\"devices\""));
        assert!(!text.contains("credentialId"));

        let destination = Profiles::new(directory.path().join("second"));
        std::fs::create_dir_all(directory.path().join("second")).unwrap();
        assert_eq!(destination.import_backup(&backup).unwrap(), (2, 0));
        assert_eq!(destination.import_backup(&backup).unwrap(), (0, 2));
        let summary = destination.summarize().unwrap();
        assert_eq!(
            summary,
            vec![
                "Lab/Routers/Branch\tTelnet\tbranch.example",
                "Lab/Switches/Core\tSSH\tcore.example"
            ]
        );
    }

    #[test]
    fn import_rejects_unknown_backup_versions() {
        let directory = tempfile::tempdir().unwrap();
        let store = Profiles::new(directory.path().to_owned());
        let path = directory.path().join("backup.json");
        std::fs::write(&path, r#"{"version": 2, "devices": []}"#).unwrap();
        assert!(store.import_backup(&path).is_err());
        std::fs::write(&path, "not json").unwrap();
        assert!(store.import_backup(&path).is_err());
    }
}
