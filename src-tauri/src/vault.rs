use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Write},
    path::PathBuf,
    sync::{Mutex, MutexGuard},
};
use tauri::Manager;
use tempfile::NamedTempFile;
use uuid::Uuid;
use zeroize::Zeroizing;

const SERVICE: &str = "com.spawninsane.switchyard-ssh.vault";

#[derive(Clone, Deserialize, Serialize)]
pub struct Credential {
    id: Uuid,
    name: String,
    username: String,
}

#[derive(Deserialize)]
pub struct CredentialFields {
    name: String,
    username: String,
    password: Option<String>,
}

pub struct Vault {
    file: PathBuf,
    lock: Mutex<()>,
}

impl Vault {
    pub fn new(directory: PathBuf) -> Self {
        Self {
            file: directory.join("credentials.json"),
            lock: Mutex::new(()),
        }
    }

    fn transaction(&self) -> Result<(MutexGuard<'_, ()>, File), String> {
        let guard = self
            .lock
            .lock()
            .map_err(|_| "Could not lock the credential vault.")?;
        let directory = self
            .file
            .parent()
            .ok_or("Credential vault directory unavailable.")?;
        let lock = (|| -> io::Result<File> {
            fs::create_dir_all(directory)?;
            let file = OpenOptions::new()
                .create(true)
                .truncate(false)
                .write(true)
                .open(directory.join("credentials.lock"))?;
            file.lock()?;
            Ok(file)
        })()
        .map_err(|err| format!("Could not lock the credential vault: {err}"))?;
        Ok((guard, lock))
    }

    fn read(&self) -> Result<Vec<Credential>, String> {
        match fs::read(&self.file) {
            Ok(contents) => serde_json::from_slice(&contents)
                .map_err(|_| "Could not read the credential labels.".into()),
            Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
            Err(err) => Err(format!("Could not load the credential labels: {err}")),
        }
    }

    fn write(&self, entries: &[Credential]) -> Result<(), String> {
        fn persist(
            path: &std::path::Path,
            entries: &[Credential],
        ) -> Result<(), Box<dyn std::error::Error>> {
            let directory = path.parent().ok_or("Credential directory unavailable")?;
            fs::create_dir_all(directory)?;
            let mut file = NamedTempFile::new_in(directory)?;
            serde_json::to_writer_pretty(&mut file, entries)?;
            file.write_all(b"\n")?;
            file.as_file().sync_all()?;
            file.persist(path)?;
            Ok(())
        }
        persist(&self.file, entries)
            .map_err(|err| format!("Could not save the credential labels: {err}"))
    }

    pub fn resolve(&self, id: Uuid) -> Result<(String, Zeroizing<String>), String> {
        let _lock = self.transaction()?;
        let item = self
            .read()?
            .into_iter()
            .find(|entry| entry.id == id)
            .ok_or("This saved login is missing. Edit the device or reconnect manually.")?;
        let password = get_password(&key(item.id)?)?;
        Ok((item.username, password))
    }

    fn save(&self, id: Option<Uuid>, fields: CredentialFields) -> Result<Vec<Credential>, String> {
        let password = fields.password.map(Zeroizing::new);
        let name = fields.name.trim().to_owned();
        let username = fields.username.trim().to_owned();
        if name.is_empty() || name.chars().count() > 80 || name.chars().any(char::is_control) {
            return Err("Enter a credential name of up to 80 characters.".into());
        }
        if !crate::ssh::valid_username(&username) {
            return Err(
                "Enter a valid SSH username, or leave it blank to use the device username.".into(),
            );
        }
        if let Some(password) = password.as_ref() {
            validate_password(password)?;
        } else if id.is_none() {
            return Err("Enter a password for the new login.".into());
        }

        let _lock = self.transaction()?;
        let mut entries = self.read()?;
        let item = Credential {
            id: id.unwrap_or_else(Uuid::new_v4),
            name,
            username,
        };
        if let Some(id) = id {
            let saved = entries
                .iter_mut()
                .find(|entry| entry.id == id)
                .ok_or("The saved login could not be found.")?;
            *saved = item.clone();
        } else {
            entries.push(item.clone());
        }
        if let Some(password) = password {
            let entry = key(item.id)?;
            let previous = match entry.get_password() {
                Ok(password) => Some(Zeroizing::new(password)),
                Err(keyring::Error::NoEntry) => None,
                Err(error) => return Err(keyring_error(error)),
            };
            entry
                .set_password(password.as_str())
                .map_err(keyring_error)?;
            if let Err(error) = self.write(&entries) {
                let restored = match previous {
                    Some(previous) => entry.set_password(previous.as_str()).map_err(keyring_error),
                    None => delete_password(&entry),
                };
                restored.map_err(|recovery| {
                    format!("{error} The credential store could not be restored: {recovery}")
                })?;
                return Err(error);
            }
        } else {
            self.write(&entries)?;
        }
        Ok(entries)
    }

    fn remove(&self, id: Uuid) -> Result<Vec<Credential>, String> {
        let _lock = self.transaction()?;
        let previous = self.read()?;
        let entries: Vec<_> = previous
            .iter()
            .filter(|entry| entry.id != id)
            .cloned()
            .collect();
        if entries.len() == previous.len() {
            return Ok(entries);
        }
        let secret = key(id)?;
        self.write(&entries)?;
        if let Err(error) = delete_password(&secret) {
            self.write(&previous).map_err(|recovery| {
                format!("{error} Could not restore the credential label: {recovery}")
            })?;
            return Err(error);
        }
        Ok(entries)
    }
}

pub fn validate_password(password: &str) -> Result<(), String> {
    // OpenSSH reads at most 1023 bytes from the askpass program.
    if password.is_empty() || password.len() > 1023 || password.contains(['\r', '\n', '\0']) {
        return Err(
            "Enter a password of up to 1023 bytes without line breaks or null characters.".into(),
        );
    }
    Ok(())
}

fn key(id: Uuid) -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, &id.to_string()).map_err(keyring_error)
}

fn get_password(entry: &keyring::Entry) -> Result<Zeroizing<String>, String> {
    let password = Zeroizing::new(entry.get_password().map_err(keyring_error)?);
    validate_password(&password)?;
    Ok(password)
}

fn delete_password(entry: &keyring::Entry) -> Result<(), String> {
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(keyring_error(error)),
    }
}

fn keyring_error(error: keyring::Error) -> String {
    // Platform errors can carry raw input bytes. Return only controlled messages.
    match error {
        keyring::Error::NoEntry => "The operating system no longer has this password. Update the saved login.".into(),
        keyring::Error::NoStorageAccess(_) => "The credential store is locked or inaccessible. Unlock it and try again.".into(),
        _ if cfg!(target_os = "linux") => "Could not access the system credential store. Check that an unlocked Secret Service is running.".into(),
        _ => "Could not access the operating system's credential store.".into(),
    }
}

#[tauri::command]
pub fn list_credentials(vault: tauri::State<'_, Vault>) -> Result<Vec<Credential>, String> {
    vault.read()
}

#[tauri::command]
pub async fn save_credential(
    app: tauri::AppHandle,
    id: Option<Uuid>,
    fields: CredentialFields,
) -> Result<Vec<Credential>, String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<Vault>().save(id, fields))
        .await
        .map_err(|_| "Could not complete the credential update.")?
}

#[tauri::command]
pub async fn delete_credential(app: tauri::AppHandle, id: Uuid) -> Result<Vec<Credential>, String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<Vault>().remove(id))
        .await
        .map_err(|_| "Could not complete the credential removal.")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn application_metadata_contains_only_login_labels() {
        let directory = tempfile::tempdir().unwrap();
        let vault = Vault::new(directory.path().to_path_buf());
        let credential = Credential {
            id: Uuid::new_v4(),
            name: "Core switch".into(),
            username: "netops".into(),
        };
        vault.write(&[credential]).unwrap();
        let raw: Vec<serde_json::Value> =
            serde_json::from_slice(&fs::read(&vault.file).unwrap()).unwrap();
        let item = raw[0].as_object().unwrap();
        assert_eq!(item.len(), 3);
        assert!(
            item.contains_key("id") && item.contains_key("name") && item.contains_key("username")
        );
    }

    #[test]
    fn rejects_passwords_the_askpass_pipe_could_truncate() {
        assert!(validate_password(" spaces are preserved ").is_ok());
        assert!(validate_password("").is_err());
        assert!(validate_password("first\nsecond").is_err());
        assert!(validate_password("a\0b").is_err());
        assert!(validate_password(&"a".repeat(1024)).is_err());
    }
}
