//! Read and prune the OpenSSH known-hosts database used by SSH sessions.

use base64::{Engine as _, engine::general_purpose::STANDARD_NO_PAD};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KnownHost {
    /// Zero-based line number in the known-hosts file.
    pub line: usize,
    /// Host patterns as written, e.g. `router.example.com,10.0.0.1`.
    pub hosts: String,
    pub key_type: String,
    /// `SHA256:...` fingerprint, when the key parses.
    pub fingerprint: Option<String>,
    /// The entry uses OpenSSH's hashed-host format (`|1|...`).
    pub hashed: bool,
}

fn parse_line(index: usize, line: &str) -> Option<KnownHost> {
    let trimmed = line.trim();
    if trimmed.is_empty() || trimmed.starts_with('#') {
        return None;
    }
    let mut fields = trimmed.split_whitespace();
    let hosts = fields.next()?.to_owned();
    let key_type = fields.next()?.to_owned();
    let key = fields.next()?;
    Some(KnownHost {
        line: index,
        hashed: hosts.starts_with("|1|"),
        fingerprint: fingerprint(key),
        hosts,
        key_type,
    })
}

pub fn parse(text: &str) -> Vec<KnownHost> {
    text.lines()
        .enumerate()
        .filter_map(|(index, line)| parse_line(index, line))
        .collect()
}

/// Compute the OpenSSH-style `SHA256:` fingerprint of a base64 key blob.
pub fn fingerprint(key: &str) -> Option<String> {
    let blob = base64::engine::general_purpose::STANDARD
        .decode(key.trim())
        .ok()?;
    let digest = Sha256::digest(&blob);
    Some(format!("SHA256:{}", STANDARD_NO_PAD.encode(digest)))
}

/// Remove the entry on `line`, leaving an audit marker where it used to be.
pub fn remove(text: &str, line: usize) -> Result<String, String> {
    let mut lines: Vec<&str> = text.lines().collect();
    let target = lines
        .get(line)
        .ok_or("That known-host entry no longer exists. Refresh the list.")?;
    let entry = parse_line(line, target).ok_or("That line is not a known-host entry.")?;
    let marker = format!(
        "# Switchyard removed {} ({}) from line {}",
        entry.hosts,
        entry.key_type,
        line + 1
    );
    lines[line] = &marker;
    let mut output = lines.join("\n");
    if text.ends_with('\n') || !output.is_empty() {
        output.push('\n');
    }
    Ok(output)
}

pub fn path() -> Result<PathBuf, String> {
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .ok_or("Could not find your home directory to locate the known-hosts file.")?;
    Ok(home.join(".ssh").join("known_hosts"))
}

fn read_file(path: &Path) -> Result<String, String> {
    match fs::read_to_string(path) {
        Ok(text) => Ok(text),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(err) => Err(format!("Could not read the known-hosts file: {err}")),
    }
}

fn write_file(path: &Path, text: &str) -> Result<(), String> {
    let directory = path
        .parent()
        .ok_or("The known-hosts file has no parent directory.")?;
    fs::create_dir_all(directory).map_err(|err| format!("Could not create ~/.ssh: {err}"))?;
    let mut temporary =
        NamedTempFile::new_in(directory).map_err(|err| format!("Could not edit known-hosts: {err}"))?;
    temporary
        .write_all(text.as_bytes())
        .map_err(|err| format!("Could not edit known-hosts: {err}"))?;
    temporary
        .as_file()
        .sync_all()
        .map_err(|err| format!("Could not edit known-hosts: {err}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(temporary.path(), fs::Permissions::from_mode(0o600));
    }
    temporary
        .persist(path)
        .map_err(|err| format!("Could not edit known-hosts: {err}"))?;
    Ok(())
}

#[tauri::command]
pub fn list_known_hosts() -> Result<Vec<KnownHost>, String> {
    Ok(parse(&read_file(&path()?)?))
}

#[tauri::command]
pub fn remove_known_host(line: usize) -> Result<Vec<KnownHost>, String> {
    let path = path()?;
    let text = read_file(&path)?;
    let updated = remove(&text, line)?;
    write_file(&path, &updated)?;
    Ok(parse(&updated))
}

#[cfg(test)]
mod tests {
    use super::*;

    // `ssh-keyscan` output for a well-known test key: type + base64 blob.
    const SAMPLE: &str = "\
# comment line
router.example.com,10.0.0.1 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJdD7y3lYq0Q0l9M3Gm0k1V0fQ2c8k1w1Zc9Q2m6b8Yz
|1|abcdefghijklmnopqrstuvwxyz=|abcdefghijklmnopqrstuvwxyz= ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABgQ==

";

    #[test]
    fn lists_entries_with_types_and_hashed_marker() {
        let entries = parse(SAMPLE);
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].line, 1);
        assert_eq!(entries[0].hosts, "router.example.com,10.0.0.1");
        assert_eq!(entries[0].key_type, "ssh-ed25519");
        assert!(entries[0].fingerprint.as_deref().unwrap().starts_with("SHA256:"));
        assert!(entries[1].hashed);
        assert_eq!(entries[1].key_type, "ssh-rsa");
    }

    #[test]
    fn fingerprints_match_the_sha256_of_the_key_blob() {
        let key = "AAAAC3NzaC1lZDI1NTE5AAAAIJdD7y3lYq0Q0l9M3Gm0k1V0fQ2c8k1w1Zc9Q2m6b8Yz";
        let value = fingerprint(key).unwrap();
        assert_eq!(value, format!("SHA256:{}", {
            let blob = base64::engine::general_purpose::STANDARD.decode(key).unwrap();
            STANDARD_NO_PAD.encode(Sha256::digest(&blob))
        }));
        assert!(fingerprint("not base64!!").is_none());
    }

    #[test]
    fn removal_marks_the_line_and_keeps_the_rest() {
        let updated = remove(SAMPLE, 1).unwrap();
        assert!(updated.contains("# Switchyard removed router.example.com,10.0.0.1"));
        assert!(!updated.contains("AAAAC3NzaC1lZDI1NTE5"));
        assert!(updated.contains("|1|abcdefghijklmnopqrstuvwxyz=|"));
        assert!(remove(SAMPLE, 0).is_err());
        assert!(remove(SAMPLE, 99).is_err());
    }

    #[test]
    fn write_round_trips_through_the_filesystem() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("known_hosts");
        write_file(&path, SAMPLE).unwrap();
        let text = read_file(&path).unwrap();
        assert_eq!(parse(&text).len(), 2);
        assert_eq!(read_file(&directory.path().join("missing")).unwrap(), "");
    }
}
