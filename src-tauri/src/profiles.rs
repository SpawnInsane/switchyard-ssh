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

use crate::ssh::Endpoint;

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProfileFields {
    name: String,
    #[serde(default)]
    description: String,
    group: String,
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
        self.endpoint = self.endpoint.validated()?;
        Ok(self)
    }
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

    fn read(&self) -> Result<Vec<Profile>, String> {
        match fs::read(&self.file) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map_err(|err| format!("Could not read saved devices: {err}")),
            Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
            Err(err) => Err(format!("Could not load saved devices: {err}")),
        }
    }

    fn write(&self, profiles: &[Profile]) -> Result<(), String> {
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
pub fn delete_profile_folder(
    store: tauri::State<'_, Profiles>,
    path: String,
    expected_ids: Vec<Uuid>,
) -> Result<Vec<Profile>, String> {
    delete_folder(&store, &path, expected_ids)
}

fn delete_folder(
    store: &Profiles,
    path: &str,
    expected_ids: Vec<Uuid>,
) -> Result<Vec<Profile>, String> {
    let path = folder_key(path);
    if path.is_empty() {
        return Err("Choose a folder to delete.".into());
    }
    let _lock = store.lock.lock().map_err(|err| err.to_string())?;
    let prefix = format!("{path}/");
    let profiles = store.read()?;
    let (matching, remaining): (Vec<_>, Vec<_>) = profiles.into_iter().partition(|profile| {
        let group = folder_key(&profile.fields.group);
        group == path || group.starts_with(&prefix)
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
    Ok(profiles)
}

#[tauri::command]
pub fn delete_profile(store: tauri::State<'_, Profiles>, id: Uuid) -> Result<Vec<Profile>, String> {
    let _lock = store.lock.lock().map_err(|err| err.to_string())?;
    let mut profiles = store.read()?;
    profiles.retain(|profile| profile.id != id);
    store.write(&profiles)?;
    Ok(profiles)
}

#[tauri::command]
pub fn import_profiles(
    store: tauri::State<'_, Profiles>,
    entries: Vec<ProfileFields>,
) -> Result<Vec<Profile>, String> {
    if entries.len() > 5000 {
        return Err("Import up to 5,000 devices at a time.".into());
    }
    let entries = entries
        .into_iter()
        .enumerate()
        .map(|(index, mut entry)| {
            // Vault references only apply to this installation.
            entry.endpoint.credential_id = None;
            entry
                .validated()
                .map_err(|err| format!("Device {}: {err}", index + 1))
        })
        .collect::<Result<Vec<_>, _>>()?;
    let _lock = store.lock.lock().map_err(|err| err.to_string())?;
    let mut profiles = store.read()?;
    let count = profiles.len();
    for fields in entries {
        if !profiles.iter().any(|entry| {
            let mut existing = entry.fields.clone();
            existing.endpoint.credential_id = None;
            existing == fields
        }) {
            profiles.push(Profile {
                id: Uuid::new_v4(),
                fields,
            });
        }
    }
    if profiles.len() != count {
        store.write(&profiles)?;
    }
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
        assert!(delete_folder(&store, "/", vec![]).is_err());
        assert!(delete_folder(&store, "Network / Sites", vec![profiles[0].id]).is_err());
        assert_eq!(store.read().unwrap().len(), 4);
        let remaining = delete_folder(
            &store,
            " Network / Sites ",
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
