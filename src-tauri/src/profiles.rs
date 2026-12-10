use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tempfile::NamedTempFile;
use uuid::Uuid;

use crate::ssh::{Endpoint, SessionKind};

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProfileFields {
    name: String,
    #[serde(default)]
    description: String,
    group: String,
    /// Transport the device opens with: ssh, sftp, telnet or raw.
    #[serde(default)]
    protocol: SessionKind,
    #[serde(flatten)]
    endpoint: Endpoint,
}

impl ProfileFields {
    fn validated(mut self) -> Result<Self, String> {
        self.name = self.name.trim().to_owned();
        self.group = self.group.trim().to_owned();
        self.description = self.description.trim().to_owned();
        if self.description.chars().count() > 250 || self.description.chars().any(char::is_control)
        {
            return Err(
                "Use a description of up to 250 characters without control characters.".into(),
            );
        }
        if self.name.is_empty() || self.name.chars().count() > 80 {
            return Err("Enter a device name of up to 80 characters.".into());
        }
        if self.group.chars().count() > 60
            || self
                .name
                .chars()
                .chain(self.group.chars())
                .any(char::is_control)
        {
            return Err("Use a group of up to 60 characters and avoid control characters.".into());
        }
        if !matches!(
            self.protocol,
            SessionKind::Ssh | SessionKind::Sftp | SessionKind::Telnet | SessionKind::Raw
        ) {
            return Err("Choose SSH, SFTP, Telnet, or Raw TCP for a saved device.".into());
        }
        self.endpoint = self.endpoint.validated()?;
        Ok(self)
    }

    fn secret_free(&self) -> Self {
        let mut fields = self.clone();
        fields.endpoint.credential_id = None;
        fields
    }
}

/// Name/folder filters for batch export, mirroring the include/exclude filters of a terminal client.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SessionFilter {
    pub include: Vec<String>,
    pub exclude: Vec<String>,
}

impl SessionFilter {
    pub fn matches(&self, fields: &ProfileFields) -> bool {
        let name = fields.name.to_lowercase();
        let group = fields.group.to_lowercase();
        let path = if group.is_empty() {
            name.clone()
        } else {
            format!("{group}/{name}")
        };
        let hit = |pattern: &str| {
            let pattern = pattern.to_lowercase();
            glob(&pattern, &name) || glob(&pattern, &group) || glob(&pattern, &path)
        };
        (self.include.is_empty() || self.include.iter().any(|pattern| hit(pattern)))
            && !self.exclude.iter().any(|pattern| hit(pattern))
    }
}

/// Case-insensitive `*` / `?` glob match used by the session filters.
pub fn glob(pattern: &str, value: &str) -> bool {
    let pattern: Vec<char> = pattern.chars().flat_map(char::to_lowercase).collect();
    let value: Vec<char> = value.chars().flat_map(char::to_lowercase).collect();
    let (mut p, mut v) = (0, 0);
    let mut star: Option<usize> = None;
    let mut mark = 0;
    while v < value.len() {
        if p < pattern.len() && (pattern[p] == '?' || pattern[p] == value[v]) {
            p += 1;
            v += 1;
        } else if p < pattern.len() && pattern[p] == '*' {
            star = Some(p);
            mark = v;
            p += 1;
        } else if let Some(position) = star {
            p = position + 1;
            mark += 1;
            v = mark;
        } else {
            return false;
        }
    }
    while p < pattern.len() && pattern[p] == '*' {
        p += 1;
    }
    p == pattern.len()
}

#[derive(Deserialize, Serialize)]
pub struct Profile {
    id: Uuid,
    #[serde(flatten)]
    fields: ProfileFields,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", tag = "mode", content = "value")]
enum PortEdit {
    Default,
    Explicit(u16),
}

#[derive(Deserialize)]
pub struct ProfileEdit {
    description: Option<String>,
    group: Option<String>,
    username: Option<String>,
    port: Option<PortEdit>,
}

impl ProfileEdit {
    fn apply(&self, fields: &ProfileFields) -> Result<ProfileFields, String> {
        let mut fields = fields.clone();
        if let Some(description) = &self.description {
            fields.description.clone_from(description);
        }
        if let Some(group) = &self.group {
            fields.group.clone_from(group);
        }
        if let Some(username) = &self.username {
            fields.endpoint.username.clone_from(username);
        }
        if let Some(port) = &self.port {
            fields.endpoint.port = match port {
                PortEdit::Default => None,
                PortEdit::Explicit(port) => Some(*port),
            };
        }
        fields.validated()
    }
}

pub struct Profiles {
    file: PathBuf,
    lock: Mutex<()>,
}

impl Profiles {
    pub fn new(directory: PathBuf) -> Self {
        Self {
            file: directory.join("profiles.json"),
            lock: Mutex::new(()),
        }
    }

    pub fn saved_endpoint(&self, id: Uuid) -> Result<Endpoint, String> {
        let _lock = self
            .lock
            .lock()
            .map_err(|_| "Could not load the saved device.")?;
        self.read()?
            .into_iter()
            .find(|profile| profile.id == id)
            .map(|profile| profile.fields.endpoint)
            .ok_or_else(|| "The saved device could not be found.".into())
    }

    /// Credential ids any saved device still points at.
    pub fn referenced_credentials(&self) -> Result<HashSet<Uuid>, String> {
        Ok(Self::references(&self.read()?))
    }

    fn references(profiles: &[Profile]) -> HashSet<Uuid> {
        profiles
            .iter()
            .filter_map(|profile| profile.fields.endpoint.credential_id)
            .collect()
    }

    fn read(&self) -> Result<Vec<Profile>, String> {
        match fs::read(&self.file) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map_err(|err| format!("Could not read saved devices: {err}")),
            Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
            Err(err) => Err(format!("Could not load saved devices: {err}")),
        }
    }

    pub(crate) fn write(&self, profiles: &[Profile]) -> Result<(), String> {
        fn persist(file: &Path, profiles: &[Profile]) -> Result<(), Box<dyn std::error::Error>> {
            let directory = file.parent().ok_or("Profile directory unavailable")?;
            fs::create_dir_all(directory)?;
            let mut temporary = NamedTempFile::new_in(directory)?;
            serde_json::to_writer_pretty(&mut temporary, profiles)?;
            temporary.write_all(b"\n")?;
            temporary.as_file().sync_all()?;
            temporary.persist(file)?;
            Ok(())
        }

        persist(&self.file, profiles).map_err(|err| format!("Could not save devices: {err}"))
    }

    fn update_many(&self, ids: Vec<Uuid>, edit: ProfileEdit) -> Result<Vec<Profile>, String> {
        let ids: HashSet<_> = ids.into_iter().collect();
        if ids.is_empty() {
            return Err("Select at least one device.".into());
        }
        let _lock = self.lock.lock().map_err(|err| err.to_string())?;
        let mut profiles = self.read()?;
        let mut matched = 0;
        for profile in &mut profiles {
            if ids.contains(&profile.id) {
                profile.fields = edit
                    .apply(&profile.fields)
                    .map_err(|err| format!("{}: {err}", profile.fields.name))?;
                matched += 1;
            }
        }
        if matched != ids.len() {
            return Err("One or more selected devices no longer exist. Refresh the device list and try again.".into());
        }
        self.write(&profiles)?;
        Ok(profiles)
    }

    /// Validate and merge entries, skipping duplicates. Returns the store and
    /// the number of devices that were actually added. Credential references are
    /// kept only when the vault of this installation holds that login.
    fn import_entries(
        &self,
        entries: Vec<ProfileFields>,
        credentials: &HashSet<Uuid>,
    ) -> Result<(Vec<Profile>, usize), String> {
        if entries.len() > 5000 {
            return Err("Import up to 5,000 devices at a time.".into());
        }
        let entries = entries
            .into_iter()
            .enumerate()
            .map(|(index, mut entry)| {
                entry.endpoint.credential_id = entry
                    .endpoint
                    .credential_id
                    .filter(|id| credentials.contains(id));
                entry
                    .validated()
                    .map_err(|err| format!("Device {}: {err}", index + 1))
            })
            .collect::<Result<Vec<_>, _>>()?;
        let _lock = self.lock.lock().map_err(|err| err.to_string())?;
        let mut profiles = self.read()?;
        let before = profiles.len();
        for fields in entries {
            if !profiles
                .iter()
                .any(|entry| entry.fields.secret_free() == fields)
            {
                profiles.push(Profile {
                    id: Uuid::new_v4(),
                    fields,
                });
            }
        }
        let added = profiles.len() - before;
        if added > 0 {
            self.write(&profiles)?;
        }
        Ok((profiles, added))
    }

    /// Write selected devices to a version-1 backup without any local secrets.
    pub fn export_backup(&self, path: &Path, filter: &SessionFilter) -> Result<usize, String> {
        let _lock = self.lock.lock().map_err(|err| err.to_string())?;
        let devices = self
            .read()?
            .iter()
            .filter(|profile| filter.matches(&profile.fields))
            .map(|profile| profile.fields.secret_free())
            .collect::<Vec<_>>();
        let count = devices.len();
        let document = serde_json::json!({ "version": 1, "devices": devices });
        let directory = path
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
            .ok_or("Choose a folder for the export.")?;
        let mut temporary = NamedTempFile::new_in(directory)
            .map_err(|err| format!("Could not write the export: {err}"))?;
        serde_json::to_writer_pretty(&mut temporary, &document)
            .map_err(|err| format!("Could not write the export: {err}"))?;
        temporary
            .write_all(b"\n")
            .map_err(|err| format!("Could not write the export: {err}"))?;
        temporary
            .persist(path)
            .map_err(|err| format!("Could not write the export: {err}"))?;
        Ok(count)
    }

    /// Import a version-1 backup. Returns `(added, skipped)`.
    pub fn import_backup(&self, path: &Path) -> Result<(usize, usize), String> {
        let bytes = fs::read(path).map_err(|err| format!("Could not read the backup: {err}"))?;
        let backup: Backup = serde_json::from_slice(&bytes)
            .map_err(|_| "Choose a Switchyard device backup with version 1.".to_string())?;
        if backup.version != 1 {
            return Err("Choose a Switchyard device backup with version 1.".into());
        }
        let total = backup.devices.len();
        let (_, added) = self.import_entries(backup.devices, &HashSet::new())?;
        Ok((added, total - added))
    }

    /// One line per device: `folder/name`, transport and host, sorted by name.
    pub fn summarize(&self) -> Result<Vec<String>, String> {
        let _lock = self.lock.lock().map_err(|err| err.to_string())?;
        let mut lines = self
            .read()?
            .iter()
            .map(|profile| {
                let fields = &profile.fields;
                let path = if fields.group.is_empty() {
                    fields.name.clone()
                } else {
                    format!("{}/{}", fields.group, fields.name)
                };
                format!(
                    "{path}\t{}\t{}",
                    fields.protocol.label(),
                    fields.endpoint.host
                )
            })
            .collect::<Vec<_>>();
        lines.sort_by_key(|line| line.to_lowercase());
        Ok(lines)
    }
}

#[derive(Deserialize)]
struct Backup {
    version: u32,
    devices: Vec<ProfileFields>,
}

#[tauri::command]
pub fn update_profiles(
    store: tauri::State<'_, Profiles>,
    ids: Vec<Uuid>,
    edit: ProfileEdit,
) -> Result<Vec<Profile>, String> {
    store.update_many(ids, edit)
}

#[tauri::command]
pub fn list_profiles(store: tauri::State<'_, Profiles>) -> Result<Vec<Profile>, String> {
    let _lock = store.lock.lock().map_err(|err| err.to_string())?;
    store.read()
}

fn folder_key(group: &str) -> String {
    group
        .split('/')
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("/")
}

#[tauri::command]
pub fn rename_profile_folder(
    store: tauri::State<'_, Profiles>,
    from: String,
    to: String,
) -> Result<Vec<Profile>, String> {
    rename_folder(&store, &from, &to)
}

fn rename_folder(store: &Profiles, from: &str, to: &str) -> Result<Vec<Profile>, String> {
    let from = folder_key(from);
    let to = folder_key(to);
    if from.is_empty()
        || to.is_empty()
        || from == to
        || to.starts_with(&format!("{from}/"))
        || to.chars().count() > 60
        || to.chars().any(char::is_control)
    {
        return Err("Enter a different folder path of up to 60 characters.".into());
    }
    let _lock = store.lock.lock().map_err(|err| err.to_string())?;
    let mut profiles = store.read()?;
    let from_prefix = format!("{from}/");
    let to_prefix = format!("{to}/");
    let mut changed = false;
    for profile in &mut profiles {
        let group = folder_key(&profile.fields.group);
        if group == to || group.starts_with(&to_prefix) {
            return Err("A folder already exists at the destination.".into());
        }
        let destination = if group == from {
            to.clone()
        } else if let Some(relative) = group.strip_prefix(&from_prefix) {
            format!("{to}/{relative}")
        } else {
            continue;
        };
        let mut fields = profile.fields.clone();
        fields.group = destination;
        profile.fields = fields.validated()?;
        changed = true;
    }
    if changed {
        store.write(&profiles)?;
    }
    Ok(profiles)
}

#[tauri::command]
pub fn move_profile_entries(
    store: tauri::State<'_, Profiles>,
    folders: Vec<String>,
    ids: Vec<Uuid>,
    destination: String,
) -> Result<Vec<Profile>, String> {
    move_entries(&store, &folders, ids, &destination)
}

fn move_entries(
    store: &Profiles,
    folders: &[String],
    ids: Vec<Uuid>,
    destination: &str,
) -> Result<Vec<Profile>, String> {
    let destination = folder_key(destination);
    if destination.chars().count() > 60 || destination.chars().any(char::is_control) {
        return Err("Choose a destination folder with a valid path.".into());
    }
    let mut targets = HashSet::new();
    let moves = folders
        .iter()
        .map(|folder| {
            let source = folder_key(folder);
            let name = source
                .rsplit('/')
                .next()
                .filter(|name| !name.is_empty())
                .ok_or("Select a folder to move.")?;
            let prefix = format!("{source}/");
            let target = if destination.is_empty() {
                name.to_owned()
            } else {
                format!("{destination}/{name}")
            };
            if destination == source || destination.starts_with(&prefix) {
                return Err("A folder cannot be moved into itself or its descendants.");
            }
            if !targets.insert(target.clone()) {
                return Err("More than one selected folder has that name.");
            }
            Ok((source, prefix, target))
        })
        .collect::<Result<Vec<_>, _>>()?;
    let _lock = store.lock.lock().map_err(|err| err.to_string())?;
    let mut profiles = store.read()?;
    let ids: HashSet<_> = ids.into_iter().collect();
    if profiles
        .iter()
        .filter(|profile| ids.contains(&profile.id))
        .count()
        != ids.len()
    {
        return Err("A selected session no longer exists.".into());
    }
    let mut changed = false;
    for profile in &mut profiles {
        let group = folder_key(&profile.fields.group);
        let mut next = ids.contains(&profile.id).then(|| destination.clone());
        for (source, prefix, target) in &moves {
            if source == target {
                continue;
            }
            if group == *target
                || group
                    .strip_prefix(target)
                    .is_some_and(|suffix| suffix.starts_with('/'))
            {
                return Err("A folder already exists at the destination.".into());
            }
            if group == *source {
                next = Some(target.clone());
            } else if let Some(relative) = group.strip_prefix(prefix) {
                next = Some(format!("{target}/{relative}"));
            }
        }
        if let Some(next) = next.filter(|next| *next != group) {
            if next.chars().count() > 60 || next.chars().any(char::is_control) {
                return Err(
                    "This destination makes a folder path longer than 60 characters or invalid."
                        .into(),
                );
            }
            profile.fields.group = next;
            changed = true;
        }
    }
    if changed {
        store.write(&profiles)?;
    }
    Ok(profiles)
}

#[tauri::command]
pub fn delete_profile_folders(
    store: tauri::State<'_, Profiles>,
    vault: tauri::State<'_, crate::vault::Vault>,
    paths: Vec<String>,
    expected_ids: Vec<Uuid>,
) -> Result<Vec<Profile>, String> {
    let remaining = delete_folders(&store, paths, expected_ids)?;
    vault.prune(&Profiles::references(&remaining))?;
    Ok(remaining)
}

/// Deletes every profile inside any of `paths`, atomically. `expected_ids` must
/// match every profile that would be removed, so a stale UI cannot delete devices
/// it never saw.
fn delete_folders(
    store: &Profiles,
    paths: Vec<String>,
    expected_ids: Vec<Uuid>,
) -> Result<Vec<Profile>, String> {
    let mut folders: Vec<String> = Vec::with_capacity(paths.len());
    for path in paths {
        let path = folder_key(&path);
        if path.is_empty() {
            return Err("Choose a folder to delete.".into());
        }
        if !folders.contains(&path) {
            folders.push(path);
        }
    }
    if folders.is_empty() {
        return Err("Choose a folder to delete.".into());
    }
    let prefixes: Vec<String> = folders.iter().map(|path| format!("{path}/")).collect();
    let _lock = store.lock.lock().map_err(|err| err.to_string())?;
    let profiles = store.read()?;
    let (matching, remaining): (Vec<_>, Vec<_>) = profiles.into_iter().partition(|profile| {
        let group = folder_key(&profile.fields.group);
        folders
            .iter()
            .zip(&prefixes)
            .any(|(path, prefix)| group == *path || group.starts_with(prefix.as_str()))
    });
    let expected: HashSet<_> = expected_ids.into_iter().collect();
    if matching.len() != expected.len()
        || matching
            .iter()
            .any(|profile| !expected.contains(&profile.id))
    {
        return Err("Folder contents changed. Review the folder and try again.".into());
    }
    if !matching.is_empty() {
        store.write(&remaining)?;
    }
    Ok(remaining)
}

#[tauri::command]
pub fn save_profile(
    store: tauri::State<'_, Profiles>,
    vault: tauri::State<'_, crate::vault::Vault>,
    id: Option<Uuid>,
    fields: ProfileFields,
) -> Result<Vec<Profile>, String> {
    let fields = fields.validated()?;
    let _lock = store.lock.lock().map_err(|err| err.to_string())?;
    let mut profiles = store.read()?;
    if let Some(id) = id {
        let profile = profiles
            .iter_mut()
            .find(|profile| profile.id == id)
            .ok_or("This saved device could not be found.")?;
        profile.fields = fields;
    } else {
        profiles.push(Profile {
            id: Uuid::new_v4(),
            fields,
        });
    }
    store.write(&profiles)?;
    vault.prune(&Profiles::references(&profiles))?;
    Ok(profiles)
}

#[tauri::command]
pub fn delete_profile(
    store: tauri::State<'_, Profiles>,
    vault: tauri::State<'_, crate::vault::Vault>,
    id: Uuid,
) -> Result<Vec<Profile>, String> {
    let _lock = store.lock.lock().map_err(|err| err.to_string())?;
    let mut profiles = store.read()?;
    profiles.retain(|profile| profile.id != id);
    store.write(&profiles)?;
    vault.prune(&Profiles::references(&profiles))?;
    Ok(profiles)
}

#[tauri::command]
pub fn import_profiles(
    store: tauri::State<'_, Profiles>,
    vault: tauri::State<'_, crate::vault::Vault>,
    entries: Vec<ProfileFields>,
) -> Result<Vec<Profile>, String> {
    let credentials = vault.credential_ids()?.into_iter().collect();
    let (profiles, _) = store.import_entries(entries, &credentials)?;
    // Imported logins that no device ended up using never belong in the vault.
    vault.prune(&Profiles::references(&profiles))?;
    Ok(profiles)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folder_changes_preserve_profile_ids_and_check_delete_scope() {
        let directory = tempfile::tempdir().unwrap();
        let store = Profiles::new(directory.path().to_owned());
        let sample = |name: &str, group: &str| {
            serde_json::from_value(serde_json::json!({
                "id": Uuid::new_v4(), "name": name, "group": group,
                "host": "test.example", "username": "operator", "port": 2222
            }))
            .unwrap()
        };
        let profiles = [
            sample("Root", " Lab "),
            sample("Router", "Lab / Routers"),
            sample("Other", "LabArchive"),
            sample("Existing", "Network / Switches"),
        ];
        store.write(&profiles).unwrap();
        assert!(rename_folder(&store, "Lab", "Network").is_err());
        assert!(rename_folder(&store, "Lab", &"x".repeat(60)).is_err());
        let unchanged = store.read().unwrap();
        for (before, after) in profiles.iter().zip(unchanged) {
            assert_eq!(before.fields.group, after.fields.group);
        }

        let renamed = rename_folder(&store, "Lab", "Sites").unwrap();
        assert_eq!(renamed[0].fields.group, "Sites");
        assert_eq!(renamed[1].fields.group, "Sites/Routers");
        assert_eq!(renamed[2].fields.group, "LabArchive");
        for (before, after) in profiles.iter().zip(renamed) {
            assert_eq!(before.id, after.id);
            assert_eq!(after.fields.endpoint.port, Some(2222));
        }

        let moved = rename_folder(&store, "Sites", "Network/Sites").unwrap();
        assert_eq!(moved[1].fields.group, "Network/Sites/Routers");
        assert_eq!(moved[1].id, profiles[1].id);
        assert!(delete_folders(&store, vec!["/".into()], vec![]).is_err());
        assert!(delete_folders(
            &store,
            vec!["Network / Sites".into()],
            vec![profiles[0].id]
        )
        .is_err());
        assert_eq!(store.read().unwrap().len(), 4);
        let remaining = delete_folders(
            &store,
            vec![" Network / Sites ".into()],
            vec![profiles[0].id, profiles[1].id],
        )
        .unwrap();
        assert_eq!(
            remaining
                .iter()
                .map(|profile| profile.id)
                .collect::<Vec<_>>(),
            vec![profiles[2].id, profiles[3].id]
        );
        assert_eq!(store.read().unwrap().len(), 2);
    }

    #[test]
    fn multi_folder_delete_covers_descendants_and_rejects_stale_scopes() {
        let directory = tempfile::tempdir().unwrap();
        let store = Profiles::new(directory.path().to_owned());
        let make = |name: &str, group: &str| -> Profile {
            serde_json::from_value(serde_json::json!({
                "id": Uuid::new_v4(), "name": name, "group": group,
                "host": "test.example", "username": "test"
            }))
            .unwrap()
        };
        let profiles = [
            make("Core", "Lab / Routers / Core"),
            make("Edge", "Lab / Routers"),
            make("Storage", " Storage "),
            make("Kept", "Lab"),
            make("Archive", "Archive"),
        ];
        store.write(&profiles).unwrap();
        let folders = vec![
            " Lab / Routers ".into(),
            "Storage".into(),
            "Lab/Routers/Core".into(),
        ];
        let scope = vec![profiles[0].id, profiles[1].id, profiles[2].id];
        // A stale scope, an empty list and the root all delete nothing.
        assert!(delete_folders(&store, folders.clone(), vec![profiles[0].id]).is_err());
        assert!(delete_folders(&store, vec![], vec![]).is_err());
        assert!(delete_folders(&store, vec!["/".into()], vec![]).is_err());
        assert_eq!(store.read().unwrap().len(), 5);

        let remaining = delete_folders(&store, folders, scope).unwrap();
        assert_eq!(
            remaining
                .iter()
                .map(|profile| profile.id)
                .collect::<Vec<_>>(),
            vec![profiles[3].id, profiles[4].id]
        );
        assert_eq!(store.read().unwrap().len(), 2);
    }

    #[test]
    fn mixed_moves_are_atomic_and_preserve_profiles() {
        let directory = tempfile::tempdir().unwrap();
        let store = Profiles::new(directory.path().to_owned());
        let make = |group: &str| -> Profile {
            serde_json::from_value(serde_json::json!({
                "id": Uuid::new_v4(), "name": "Test", "group": group,
                "host": "test.example", "username": "test"
            }))
            .unwrap()
        };
        let profiles = [
            make("Lab / Routers / Core"),
            make("Lab / Other"),
            make("Archive / Routers / Conflict"),
        ];
        store.write(&profiles).unwrap();
        let folders = ["Lab/Routers".into()];
        let ids = vec![profiles[1].id];
        assert!(move_entries(&store, &folders, ids.clone(), "Lab/Routers/Core").is_err());
        assert!(move_entries(&store, &folders, ids.clone(), "Archive").is_err());
        assert!(move_entries(&store, &folders, vec![Uuid::new_v4()], "Sites").is_err());
        assert_eq!(store.read().unwrap()[1].fields.group, "Lab / Other");
        let moved = move_entries(&store, &folders, ids, "Sites").unwrap();
        assert_eq!(moved[0].fields.group, "Sites/Routers/Core");
        assert_eq!(moved[1].fields.group, "Sites");
        assert_eq!(moved[2].fields.group, "Archive / Routers / Conflict");
        for (old, new) in profiles.iter().zip(moved) {
            assert_eq!(old.id, new.id);
            assert!(old.fields.endpoint == new.fields.endpoint);
        }
    }

    #[test]
    fn bulk_edits_preserve_other_fields_and_abort_if_a_device_is_missing() {
        let directory = tempfile::tempdir().unwrap();
        let store = Profiles::new(directory.path().to_owned());
        let first = Uuid::new_v4();
        let second = Uuid::new_v4();
        let sample = |id, host: &str| {
            serde_json::from_value(serde_json::json!({
                "id": id, "name": host, "group": "Lab",
                "host": host, "username": "operator", "port": 2222
            }))
            .unwrap()
        };
        store
            .write(&[sample(first, "switch"), sample(second, "router")])
            .unwrap();
        let change = || ProfileEdit {
            description: Some("Primary rack".into()),
            group: Some("Lab / Core".into()),
            username: None,
            port: Some(PortEdit::Default),
        };
        assert!(
            store
                .update_many(vec![first, Uuid::new_v4()], change())
                .is_err()
        );
        assert_eq!(store.read().unwrap()[0].fields.group, "Lab");
        let result = store
            .update_many(vec![first, first, second], change())
            .unwrap();
        for profile in result {
            assert_eq!(profile.fields.group, "Lab / Core");
            assert_eq!(profile.fields.description, "Primary rack");
            assert_eq!(profile.fields.endpoint.username, "operator");
            assert_eq!(profile.fields.endpoint.port, None);
        }
    }

    #[test]
    fn profiles_survive_reload_and_replacement() {
        let directory = tempfile::tempdir().unwrap();
        let store = Profiles::new(directory.path().to_owned());
        assert!(store.read().unwrap().is_empty());
        let profile: Profile = serde_json::from_value(serde_json::json!({
            "id": Uuid::nil(),
            "name": "Core switch",
            "group": "Lab",
            "host": "core.example",
            "username": "admin",
            "port": null
        }))
        .unwrap();
        store.write(&[profile]).unwrap();

        let reopened = Profiles::new(directory.path().to_owned());
        let devices = reopened.read().unwrap();
        assert_eq!(devices[0].fields.name, "Core switch");
        reopened.write(&[]).unwrap();
        assert!(store.read().unwrap().is_empty());
    }
}
