use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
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

/// Where a saved login belongs: the shared vault, or the settings-export
/// session that carried it.
#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
pub enum CredentialScope {
    /// Created in the vault and offered to every device.
    #[default]
    Shared,
    /// Imported with a settings export; stays with the sessions that use it.
    Session,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Credential {
    id: Uuid,
    name: String,
    username: String,
    #[serde(default)]
    scope: CredentialScope,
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
        self.upsert(id, fields, None)
    }

    /// An explicit scope comes from an import, which decides from the export
    /// whether the login is shared. A manual save keeps the scope the entry
    /// already had, and new manual entries are shared.
    fn upsert(
        &self,
        id: Option<Uuid>,
        fields: CredentialFields,
        scope: Option<CredentialScope>,
    ) -> Result<Vec<Credential>, String> {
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
        let mut item = Credential {
            id: id.unwrap_or_else(Uuid::new_v4),
            name,
            username,
            scope: scope.unwrap_or_default(),
        };
        if let Some(id) = id {
            let saved = entries
                .iter_mut()
                .find(|entry| entry.id == id)
                .ok_or("The saved login could not be found.")?;
            item.scope = scope.unwrap_or(saved.scope);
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

    /// Delete the saved logins a settings export carried: they belong where the
    /// sessions that use them live, not in the shared vault list.
    pub fn prune(&self, referenced: &HashSet<Uuid>) -> Result<(), String> {
        let _lock = self.transaction()?;
        let previous = self.read()?;
        let orphaned = |entry: &Credential| {
            entry.scope == CredentialScope::Session && !referenced.contains(&entry.id)
        };
        if !previous.iter().any(orphaned) {
            return Ok(());
        }
        let kept: Vec<Credential> = previous
            .iter()
            .filter(|entry| !orphaned(entry))
            .cloned()
            .collect();
        self.write(&kept)?;
        for entry in previous.iter().filter(|entry| orphaned(entry)) {
            let secret = key(entry.id)?;
            if let Err(error) = delete_password(&secret) {
                self.write(&previous).map_err(|recovery| {
                    format!("{error} Could not restore the saved logins: {recovery}")
                })?;
                return Err(error);
            }
        }
        Ok(())
    }

    /// Ids of every login this installation holds, for import validation.
    pub fn credential_ids(&self) -> Result<Vec<Uuid>, String> {
        Ok(self.read()?.into_iter().map(|entry| entry.id).collect())
    }

    /// Insert the login a settings export carried, or refresh the password of the
    /// login with the same name and user so repeated imports stay idempotent.
    pub fn import_login(
        &self,
        name: &str,
        username: &str,
        password: &Zeroizing<String>,
        scope: CredentialScope,
    ) -> Result<Uuid, String> {
        let (existing, label) = {
            let _lock = self.transaction()?;
            let entries = self.read()?;
            let trimmed = name.trim();
            match entries.iter().find(|entry| {
                entry.name.eq_ignore_ascii_case(trimmed) && entry.username == username
            }) {
                Some(found) => (Some(found.id), found.name.clone()),
                None => (None, free_label(&entries, trimmed, username)),
            }
        };
        let entries = self.upsert(
            existing,
            CredentialFields {
                name: label.clone(),
                username: username.to_owned(),
                password: Some(password.as_str().to_owned()),
            },
            Some(scope),
        )?;
        entries
            .iter()
            .find(|entry| entry.name == label && entry.username == username)
            .map(|entry| entry.id)
            .ok_or_else(|| "The imported login could not be stored.".to_string())
    }
}

/// A label the credentials list can show without colliding with another login.
fn free_label(entries: &[Credential], name: &str, username: &str) -> String {
    let cleaned: String = name
        .chars()
        .filter(|character| !character.is_control())
        .collect();
    let cleaned = cleaned.trim();
    let base: String = match (cleaned.is_empty(), username.is_empty()) {
        (true, true) => "Imported login".into(),
        (true, false) => format!("{username} login"),
        (false, _) => cleaned.to_owned(),
    };
    let base: String = base.chars().take(72).collect();
    if !entries
        .iter()
        .any(|entry| entry.name.eq_ignore_ascii_case(&base))
    {
        return base;
    }
    for number in 2..=9999u32 {
        let suffix = format!(" ({number})");
        let room = 80 - suffix.chars().count();
        if room <= suffix.chars().count() {
            break;
        }
        let stem: String = base.chars().take(room).collect();
        let candidate = format!("{}{suffix}", stem.trim_end());
        if !entries
            .iter()
            .any(|entry| entry.name.eq_ignore_ascii_case(&candidate))
        {
            return candidate;
        }
    }
    base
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
pub fn list_credentials(app: tauri::AppHandle) -> Result<Vec<Credential>, String> {
    let vault = app.state::<Vault>();
    // Drop session logins whose devices are gone before offering the list.
    let referenced = app
        .state::<crate::profiles::Profiles>()
        .referenced_credentials()?;
    vault.prune(&referenced)?;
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
            scope: CredentialScope::Shared,
        };
        vault.write(&[credential]).unwrap();
        let raw: Vec<serde_json::Value> =
            serde_json::from_slice(&fs::read(&vault.file).unwrap()).unwrap();
        let item = raw[0].as_object().unwrap();
        assert_eq!(item.len(), 4);
        assert!(
            item.contains_key("id")
                && item.contains_key("name")
                && item.contains_key("username")
                && item.contains_key("scope")
        );
        assert!(!item.contains_key("password") && !item.contains_key("secret"));
    }

    #[test]
    fn imported_logins_are_idempotent_and_keep_distinct_labels() {
        let directory = tempfile::tempdir().unwrap();
        let vault = Vault::new(directory.path().to_path_buf());
        let password = Zeroizing::new("first-secret".to_string());
        let first = vault
            .import_login("Site login", "netops", &password, CredentialScope::Shared)
            .unwrap();
        // Importing the same export again refreshes the password in place.
        let again = vault
            .import_login(
                "Site login",
                "netops",
                &Zeroizing::new("second-secret".to_string()),
                CredentialScope::Shared,
            )
            .unwrap();
        assert_eq!(first, again);
        assert_eq!(vault.read().unwrap().len(), 1);

        // A different user under the same export name keeps its own entry.
        let other = vault
            .import_login("Site login", "admin", &password, CredentialScope::Shared)
            .unwrap();
        assert_ne!(other, first);
        let entries = vault.read().unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[1].name, "Site login (2)");
        assert_eq!(entries[1].username, "admin");
    }

    #[test]
    fn imported_logins_belong_to_their_sessions() {
        let directory = tempfile::tempdir().unwrap();
        let vault = Vault::new(directory.path().to_path_buf());
        let password = Zeroizing::new("secret".to_string());
        let id = vault
            .import_login("Lab", "netops", &password, CredentialScope::Session)
            .unwrap();
        assert_eq!(vault.read().unwrap()[0].scope, CredentialScope::Session);

        // Pruning keeps logins a saved device still points at.
        vault.prune(&HashSet::from([id])).unwrap();
        assert_eq!(vault.read().unwrap().len(), 1);

        // Once the last device is gone the login leaves the vault too.
        vault.prune(&HashSet::new()).unwrap();
        assert!(vault.read().unwrap().is_empty());
    }

    #[test]
    fn shared_imports_stay_in_the_vault_and_session_imports_never_do() {
        let directory = tempfile::tempdir().unwrap();
        let vault = Vault::new(directory.path().to_path_buf());
        let password = Zeroizing::new("secret".to_string());
        // A login from the export's Credentials store is shared: it survives
        // pruning even while no saved device points at it.
        let shared_login = vault
            .import_login("Site login", "netops", &password, CredentialScope::Shared)
            .unwrap();
        vault.prune(&HashSet::new()).unwrap();
        let entries = vault.read().unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].scope, CredentialScope::Shared);
        assert_eq!(entries[0].id, shared_login);

        // A password one session saved for itself stays with the session.
        let single = vault
            .import_login("Branch rack", "netops", &password, CredentialScope::Session)
            .unwrap();
        vault.prune(&HashSet::new()).unwrap();
        let entries = vault.read().unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].id, shared_login);
        assert!(!entries.iter().any(|entry| entry.id == single));
    }

    #[test]
    fn reimporting_moves_a_login_between_scopes() {
        let directory = tempfile::tempdir().unwrap();
        let vault = Vault::new(directory.path().to_path_buf());
        let password = Zeroizing::new("secret".to_string());

        // An earlier import filed everything as session-only; re-importing the
        // same export now puts the shared credential back in the vault.
        let first = vault
            .import_login("Site login", "netops", &password, CredentialScope::Session)
            .unwrap();
        let promoted = vault
            .import_login("Site login", "netops", &password, CredentialScope::Shared)
            .unwrap();
        assert_eq!(first, promoted);
        assert_eq!(vault.read().unwrap()[0].scope, CredentialScope::Shared);

        // The reverse import also wins: the export decides the scope.
        let demoted = vault
            .import_login("Site login", "netops", &password, CredentialScope::Session)
            .unwrap();
        assert_eq!(demoted, first);
        assert_eq!(vault.read().unwrap()[0].scope, CredentialScope::Session);

        // Editing a login by hand keeps the scope it already had.
        vault
            .save(
                Some(first),
                CredentialFields {
                    name: "Site login".into(),
                    username: "netops".into(),
                    password: None,
                },
            )
            .unwrap();
        assert_eq!(vault.read().unwrap()[0].scope, CredentialScope::Session);
    }

    #[test]
    fn imported_logins_without_a_name_still_get_a_label() {
        let directory = tempfile::tempdir().unwrap();
        let vault = Vault::new(directory.path().to_path_buf());
        let id = vault
            .import_login(
                "",
                "netops",
                &Zeroizing::new("secret".to_string()),
                CredentialScope::Session,
            )
            .unwrap();
        let entries = vault.read().unwrap();
        assert_eq!(entries[0].name, "netops login");
        assert_eq!(entries[0].id, id);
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
