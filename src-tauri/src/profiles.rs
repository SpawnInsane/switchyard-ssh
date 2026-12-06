use serde::{Deserialize, Serialize};
use std::{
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
    group: String,
    #[serde(flatten)]
    endpoint: Endpoint,
}

impl ProfileFields {
    fn validated(mut self) -> Result<Self, String> {
        self.name = self.name.trim().to_owned();
        self.group = self.group.trim().to_owned();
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
}

#[tauri::command]
pub fn list_profiles(store: tauri::State<'_, Profiles>) -> Result<Vec<Profile>, String> {
    let _lock = store.lock.lock().map_err(|err| err.to_string())?;
    store.read()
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
        .map(|(index, entry)| {
            entry
                .validated()
                .map_err(|err| format!("Device {}: {err}", index + 1))
        })
        .collect::<Result<Vec<_>, _>>()?;
    let _lock = store.lock.lock().map_err(|err| err.to_string())?;
    let mut profiles = store.read()?;
    let count = profiles.len();
    for fields in entries {
        if !profiles.iter().any(|entry| entry.fields == fields) {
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
