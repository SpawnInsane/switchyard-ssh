//! Update checks against the project's published GitHub releases.
//!
//! The app asks GitHub for recent releases, keeps the newest one that is newer
//! than the running build, and reports its tag, notes, and page URL. Downloading
//! and installing stays an explicit operator action: the app only opens the
//! release page so the installer keeps its usual platform signature story.

use std::cmp::Ordering;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::AppHandle;
use tauri_plugin_updater::UpdaterExt;

const RELEASES_URL: &str = "https://api.github.com/repos/SpawnInsane/switchyard-ssh/releases?per_page=50";
const RELEASE_PAGE_PREFIX: &str = "https://github.com/SpawnInsane/switchyard-ssh/releases/";
const ISSUE_FORM_PREFIX: &str = "https://github.com/SpawnInsane/switchyard-ssh/issues/new?";
const STABLE_MANIFEST: &str = "https://github.com/SpawnInsane/switchyard-ssh/releases/latest/download/latest.json";
const RELEASE_DOWNLOAD: &str = "https://github.com/SpawnInsane/switchyard-ssh/releases/download";

#[derive(Debug, Deserialize, PartialEq)]
struct Release {
    tag_name: String,
    name: Option<String>,
    html_url: String,
    published_at: Option<String>,
    body: Option<String>,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    draft: bool,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub tag: String,
    pub name: String,
    pub url: String,
    pub published_at: Option<String>,
    pub notes: String,
    pub prerelease: bool,
}

#[derive(Debug, PartialEq, Eq)]
struct Version {
    major: u64,
    minor: u64,
    patch: u64,
    /// `None` means a stable release, which sorts after any pre-release of the
    /// same core version.
    prerelease: Option<(String, u64)>,
}

impl PartialOrd for Version {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for Version {
    fn cmp(&self, other: &Self) -> Ordering {
        compare(self, other)
    }
}

fn parse_version(tag: &str) -> Option<Version> {
    let tag = tag.trim();
    let tag = tag.strip_prefix('v').unwrap_or(tag);
    let (core, prerelease) = match tag.split_once('-') {
        Some((core, suffix)) => (core, Some(suffix)),
        None => (tag, None),
    };
    let mut parts = core.split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    let patch = parts.next()?.parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    let prerelease = match prerelease {
        None => None,
        Some(suffix) => {
            let (label, number) = match suffix.rsplit_once('.') {
                Some((label, number)) => (label, number.parse::<u64>().unwrap_or(0)),
                None => (suffix, 0),
            };
            if label.is_empty()
                || label.len() > 16
                || !label.chars().all(|character| character.is_ascii_alphanumeric() || character == '-')
            {
                return None;
            }
            Some((label.to_ascii_lowercase(), number))
        }
    };
    Some(Version {
        major,
        minor,
        patch,
        prerelease,
    })
}

fn compare(left: &Version, right: &Version) -> Ordering {
    (left.major, left.minor, left.patch)
        .cmp(&(right.major, right.minor, right.patch))
        .then_with(|| match (&left.prerelease, &right.prerelease) {
            (None, None) => Ordering::Equal,
            (None, Some(_)) => Ordering::Greater,
            (Some(_), None) => Ordering::Less,
            (Some((left_label, left_number)), Some((right_label, right_number))) => {
                left_label.cmp(right_label).then(left_number.cmp(right_number))
            }
        })
}

fn select_update<'a>(releases: &'a [Release], current: &str, include_prereleases: bool) -> Option<&'a Release> {
    let current = parse_version(current)?;
    releases
        .iter()
        .filter(|release| !release.draft && (include_prereleases || !release.prerelease))
        .filter_map(|release| parse_version(&release.tag_name).map(|version| (version, release)))
        .filter(|(version, _)| compare(version, &current) == Ordering::Greater)
        .max_by(|(left, _), (right, _)| compare(left, right))
        .map(|(_, release)| release)
}

fn valid_release_url(url: &str) -> bool {
    let Some(rest) = url.strip_prefix(RELEASE_PAGE_PREFIX) else {
        return false;
    };
    !rest.is_empty()
        && url.len() <= 512
        && !rest.starts_with('/')
        && rest.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.' | '/' | '#')
        })
}

fn valid_issue_url(url: &str) -> bool {
    let Some(query) = url.strip_prefix(ISSUE_FORM_PREFIX) else {
        return false;
    };
    !query.is_empty()
        && url.len() <= 1024
        && query.chars().all(|character| {
            character.is_ascii_alphanumeric()
                || matches!(character, '-' | '_' | '.' | '~' | '/' | '?' | '&' | '=' | '%' | ':' | '+')
        })
}

fn select_error(status: u16) -> String {
    match status {
        403 | 429 => "GitHub rate limited the update check. Try again in a few minutes.".to_string(),
        _ => format!("GitHub answered the update check with status {status}."),
    }
}

async fn fetch_releases() -> Result<Vec<Release>, String> {
    let client = reqwest::Client::builder()
        .user_agent(format!("SwitchyardSSH/{}", env!("CARGO_PKG_VERSION")))
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|_| "Could not start the update check.".to_string())?;
    let response = client
        .get(RELEASES_URL)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|_| "Could not reach GitHub to check for updates.".to_string())?;
    let status = response.status();
    if !status.is_success() {
        return Err(select_error(status.as_u16()));
    }
    response
        .json::<Vec<Release>>()
        .await
        .map_err(|_| "GitHub sent an update response this app cannot read.".to_string())
}

/// Report the newest published release that is newer than `current`.
#[tauri::command]
pub async fn check_for_update(current: String, include_prereleases: bool) -> Result<Option<UpdateInfo>, String> {
    let releases = fetch_releases().await?;
    Ok(select_update(&releases, &current, include_prereleases).map(|release| UpdateInfo {
        tag: release.tag_name.clone(),
        name: release
            .name
            .clone()
            .filter(|name| !name.trim().is_empty())
            .unwrap_or_else(|| release.tag_name.clone()),
        url: release.html_url.clone(),
        published_at: release.published_at.clone(),
        notes: release.body.clone().unwrap_or_default(),
        prerelease: release.prerelease,
    }))
}

/// Open a release page in the operator's default browser.
#[tauri::command]
pub fn open_release_page(url: String) -> Result<(), String> {
    if !valid_release_url(&url) {
        return Err("Open a release page from the Switchyard SSH repository.".into());
    }
    tauri_plugin_opener::open_url(url, None::<&str>).map_err(|_| "Could not open the release page in a browser.".to_string())
}

/// Open a pre-filled issue form from this repository in the operator's default browser.
#[tauri::command]
pub fn open_issue_page(url: String) -> Result<(), String> {
    if !valid_issue_url(&url) {
        return Err("Open an issue form from the Switchyard SSH repository.".into());
    }
    tauri_plugin_opener::open_url(url, None::<&str>).map_err(|_| "Could not open the issue form in a browser.".to_string())
}

/// Progress reported while an in-place update installs.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "event")]
pub enum InstallProgress {
    Started { version: String },
    Downloading { chunk: u64, total: Option<u64> },
    Installing { version: String },
}

fn valid_tag(tag: &str) -> bool {
    parse_version(tag).is_some()
        && tag.chars().all(|character| character.is_ascii_alphanumeric() || matches!(character, '.' | '-'))
}

fn manifest_endpoint(tag: Option<&str>) -> Result<tauri::Url, String> {
    let address = match tag {
        Some(tag) if valid_tag(tag) => format!("{RELEASE_DOWNLOAD}/{tag}/latest.json"),
        Some(_) => return Err("GitHub returned a release tag this app cannot use.".into()),
        None => STABLE_MANIFEST.to_string(),
    };
    tauri::Url::parse(&address).map_err(|_| "Could not build the update download address.".to_string())
}

fn newest_release_tag(releases: &[Release]) -> Option<&str> {
    releases
        .iter()
        .filter(|release| !release.draft)
        .filter_map(|release| parse_version(&release.tag_name).map(|version| (version, release.tag_name.as_str())))
        .max_by(|left, right| left.0.cmp(&right.0))
        .map(|(_, tag)| tag)
}

/// Download and install the newest release after the operator confirms it.
///
/// The package is verified against the updater public key before it runs.
/// Windows restarts the app once the installer launches; macOS and Linux
/// return so the operator can restart with [`restart_app`].
#[tauri::command]
pub async fn install_update(
    app: AppHandle,
    include_prereleases: bool,
    progress: Channel<InstallProgress>,
) -> Result<String, String> {
    let endpoint = if include_prereleases {
        let releases = fetch_releases().await?;
        let tag = newest_release_tag(&releases)
            .ok_or_else(|| "GitHub has no published release to install.".to_string())?
            .to_string();
        manifest_endpoint(Some(&tag))?
    } else {
        manifest_endpoint(None)?
    };

    let updater = app
        .updater_builder()
        .endpoints(vec![endpoint])
        .and_then(|builder| builder.build())
        .map_err(|_| "Could not prepare the update installer.".to_string())?;
    let Some(update) = updater
        .check()
        .await
        .map_err(|_| "Could not read the published update manifest.".to_string())?
    else {
        return Err("Switchyard SSH is already up to date.".into());
    };

    let version = update.version.clone();
    let _ = progress.send(InstallProgress::Started { version: version.clone() });
    let download_progress = progress.clone();
    let install_progress = progress.clone();
    let installed = version.clone();
    update
        .download_and_install(
            move |chunk, total| {
                let _ = download_progress.send(InstallProgress::Downloading {
                    chunk: chunk as u64,
                    total,
                });
            },
            move || {
                let _ = install_progress.send(InstallProgress::Installing {
                    version: installed.clone(),
                });
            },
        )
        .await
        .map_err(|error| format!("Could not install the update: {error}"))?;
    Ok(version)
}

/// Restart into a freshly installed version on macOS and Linux.
#[tauri::command]
pub fn restart_app(app: AppHandle) {
    app.restart();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn release(tag: &str, prerelease: bool, draft: bool) -> Release {
        Release {
            tag_name: tag.to_string(),
            name: Some(format!("Release {tag}")),
            html_url: format!("https://github.com/SpawnInsane/switchyard-ssh/releases/tag/{tag}"),
            published_at: Some("2026-12-01T00:00:00Z".to_string()),
            body: Some("- notes".to_string()),
            prerelease,
            draft,
        }
    }

    #[test]
    fn compares_stable_and_candidate_versions() {
        assert!(parse_version("v0.2.0") > parse_version("v0.1.9"));
        assert!(parse_version("v0.1.0") > parse_version("v0.1.0-rc.5"));
        assert!(parse_version("v0.1.0-rc.6") > parse_version("v0.1.0-rc.5"));
        assert!(parse_version("v0.1.0-rc.5") < parse_version("v0.1.1-rc.1"));
        assert_eq!(parse_version("1.2.3"), parse_version("v1.2.3"));
        assert!(parse_version("v1.2.10") > parse_version("v1.2.9"));
        assert_eq!(parse_version("latest"), None);
        assert_eq!(parse_version("v1.2"), None);
    }

    #[test]
    fn skips_drafts_and_ignores_candidates_unless_opted_in() {
        let releases = vec![
            release("v0.3.0-rc.1", true, false),
            release("v0.2.0", false, false),
            release("v0.4.0", false, true),
        ];
        let current = "v0.1.0-rc.5";
        assert_eq!(select_update(&releases, current, false).map(|r| r.tag_name.as_str()), Some("v0.2.0"));
        assert_eq!(select_update(&releases, current, true).map(|r| r.tag_name.as_str()), Some("v0.3.0-rc.1"));
        assert_eq!(select_update(&releases, "v0.2.0", false), None);
        assert_eq!(select_update(&releases, "v0.2.0", true).map(|r| r.tag_name.as_str()), Some("v0.3.0-rc.1"));
    }

    #[test]
    fn picks_the_highest_newer_release_regardless_of_listing_order() {
        let releases = vec![release("v0.2.0", false, false), release("v0.10.0", false, false), release("v0.9.0", false, false)];
        assert_eq!(select_update(&releases, "v0.1.0", false).map(|r| r.tag_name.as_str()), Some("v0.10.0"));
    }

    #[test]
    fn builds_manifest_addresses_per_channel() {
        assert_eq!(manifest_endpoint(None).unwrap().as_str(), STABLE_MANIFEST);
        assert_eq!(
            manifest_endpoint(Some("v0.2.0-rc.1")).unwrap().as_str(),
            "https://github.com/SpawnInsane/switchyard-ssh/releases/download/v0.2.0-rc.1/latest.json"
        );
        assert!(manifest_endpoint(Some("latest")).is_err());
        assert!(manifest_endpoint(Some("../../etc/passwd")).is_err());
        assert!(manifest_endpoint(Some("v0.2.0?x=1")).is_err());
    }

    #[test]
    fn newest_tag_ignores_drafts() {
        let releases = vec![release("v0.3.0", false, true), release("v0.2.0-rc.2", true, false), release("v0.2.0", false, false)];
        assert_eq!(newest_release_tag(&releases), Some("v0.2.0"));
        assert_eq!(newest_release_tag(&[]), None);
    }

    #[test]
    fn only_opens_release_pages_from_this_repository() {
        assert!(valid_release_url("https://github.com/SpawnInsane/switchyard-ssh/releases/tag/v0.2.0"));
        assert!(valid_release_url("https://github.com/SpawnInsane/switchyard-ssh/releases/latest"));
        assert!(!valid_release_url("http://github.com/SpawnInsane/switchyard-ssh/releases/tag/v0.2.0"));
        assert!(!valid_release_url("https://github.com/other/repo/releases/tag/v1"));
        assert!(!valid_release_url("https://github.com/SpawnInsane/switchyard-ssh/releases/tag/v1?x=1"));
        assert!(!valid_release_url("javascript:alert(1)"));
        assert!(!valid_release_url("https://github.com/SpawnInsane/switchyard-ssh/releases/"));
    }

    #[test]
    fn only_opens_issue_forms_from_this_repository() {
        assert!(valid_issue_url(
            "https://github.com/SpawnInsane/switchyard-ssh/issues/new?template=bug-report.yml&title=%5BBug%5D%3A+&app-version=v0.1.0&platform=Linux"
        ));
        assert!(valid_issue_url(
            "https://github.com/SpawnInsane/switchyard-ssh/issues/new?template=feature-request.yml&title=%5BFeature%5D%3A+"
        ));
        assert!(!valid_issue_url("https://github.com/SpawnInsane/switchyard-ssh/issues/new?"));
        assert!(!valid_issue_url("https://github.com/SpawnInsane/switchyard-ssh/issues"));
        assert!(!valid_issue_url("https://github.com/other/repo/issues/new?template=bug-report.yml"));
        assert!(!valid_issue_url("http://github.com/SpawnInsane/switchyard-ssh/issues/new?template=bug-report.yml"));
        assert!(!valid_issue_url("https://github.com/SpawnInsane/switchyard-ssh/issues/new?body=<script>"));
        assert!(!valid_issue_url("https://github.com/SpawnInsane/switchyard-ssh/issues/new?body=a#fragment"));
        assert!(!valid_issue_url("javascript:alert(1)"));
    }
}
