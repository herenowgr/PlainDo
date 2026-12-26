// SPDX-License-Identifier: MIT
//! Downloads and installs the version that `app_update` found, for desktop installations.
//!
//! The Tauri updater does the work: it reads `latest.json` from that version's own GitHub release, because
//! `/releases/latest` never returns a prerelease. It refuses a package that is not signed with PlainDo's key or
//! that was signed for another version. The download stays in memory until the user restarts.

use semver::Version;
use std::sync::Mutex;
use std::time::Duration;
use tauri::utils::{config::BundleType, platform::bundle_type};
use tauri::{ipc::Channel, AppHandle, Manager, State};
use tauri_plugin_updater::{Error, Update, UpdaterExt};

#[cfg(windows)]
use crate::app_update::direct_updates_allowed;

const RELEASES: &str = "https://github.com/herenowgr/PlainDo/releases/download";
/// The interface offers the download page instead of trying again.
const MANUAL: &str = "manual";
/// Quick Capture is open and may hold unsaved text.
const EDITING: &str = "editing";
const FAILED: &str = "failed";

#[derive(Default)]
pub(crate) struct ReadyUpdate(Mutex<Option<(Update, Vec<u8>)>>);

fn manifest_url(version: &str) -> Option<String> {
    // Only a plain version reaches the address, never a path.
    let version = Version::parse(version).ok()?;
    version.build.is_empty().then(|| format!("{RELEASES}/v{version}/latest.json"))
}

/// The portable EXE carries no bundle type, and a build without the public key cannot verify a package.
fn installs_updates(bundle: Option<BundleType>, public_key: &str) -> bool {
    !public_key.is_empty() && matches!(bundle, Some(BundleType::Nsis))
}

#[tauri::command]
pub fn can_install_update(app: AppHandle) -> bool {
    #[cfg(windows)]
    if !direct_updates_allowed() {
        return false;
    }
    let key = app.config().plugins.0.get("updater").and_then(|updater| updater.get("pubkey")).and_then(|key| key.as_str());
    installs_updates(bundle_type(), key.unwrap_or_default())
}

fn problem(error: Error) -> String {
    log_problem(&error);
    match error {
        Error::ReleaseNotFound | Error::TargetNotFound(_) | Error::TargetsNotFound(_) => MANUAL,
        _ => FAILED,
    }
    .into()
}

fn log_problem(error: &Error) {
    #[cfg(debug_assertions)]
    eprintln!("PlainDo update: {error}");
    #[cfg(not(debug_assertions))]
    let _ = error;
}

#[tauri::command]
pub async fn download_update(
    app: AppHandle,
    ready: State<'_, ReadyUpdate>,
    version: String,
    progress: Channel<u8>,
) -> Result<(), String> {
    if !can_install_update(app.clone()) {
        return Err(MANUAL.into());
    }
    let manifest = manifest_url(&version).and_then(|url| url.parse().ok()).ok_or(FAILED)?;
    let update = app
        .updater_builder()
        .endpoints(vec![manifest])
        .map_err(problem)?
        // A slow connection may take as long as it needs, a silent one may not.
        .configure_client(|client| client.connect_timeout(Duration::from_secs(10)).read_timeout(Duration::from_secs(30)))
        // Keep the window and its resources when Windows denies the installer launch.
        .on_before_exit(|| {})
        // Restart without the arguments of this run: `--new-local-profile` must not start another empty profile.
        .restart_after_install(false)
        .installer_arg("/R")
        .build()
        .map_err(problem)?
        .check()
        .await
        .map_err(problem)?
        .filter(|update| update.version == version)
        .ok_or(MANUAL)?;
    let (mut received, mut shown) = (0_u64, 0_u8);
    let package = update
        .download(
            |chunk, total| {
                received += chunk as u64;
                let percent = total.filter(|total| *total > 0).map_or(0, |total| (received * 100 / total).min(100) as u8);
                if percent != shown {
                    shown = percent;
                    let _ = progress.send(percent);
                }
            },
            || (),
        )
        .await
        .map_err(problem)?;
    *ready.0.lock().map_err(|_| FAILED)? = Some((update, package));
    Ok(())
}

/// Starts the installer and ends PlainDo. The installer opens the new version when it finishes.
#[tauri::command]
pub async fn install_update(app: AppHandle) -> Result<(), String> {
    #[cfg(windows)]
    if !direct_updates_allowed() {
        return Err(MANUAL.into());
    }
    if app.get_webview_window("quick-capture").is_some() {
        return Err(EDITING.into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let ready = app.state::<ReadyUpdate>();
        let ready = ready.0.lock().map_err(|_| FAILED)?;
        let (update, package) = ready.as_ref().ok_or(FAILED)?;
        // On Windows this only returns when the installer did not start, such as after a declined prompt.
        update.install(package).map_err(problem)
    })
    .await
    .map_err(|_| FAILED)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_manifest_comes_from_the_release_of_that_version() {
        assert_eq!(manifest_url("0.1.30-beta.1").as_deref(),
            Some("https://github.com/herenowgr/PlainDo/releases/download/v0.1.30-beta.1/latest.json"));
        for text in ["", "latest", "../0.1.30", "0.1.30/../../x", "0.1.30+build", "v0.1.30"] {
            assert_eq!(manifest_url(text), None, "{text}");
        }
    }

    #[test]
    fn only_an_installed_copy_with_a_public_key_installs_updates() {
        assert!(installs_updates(Some(BundleType::Nsis), "key"));
        assert!(!installs_updates(None, "key"));
        assert!(!installs_updates(Some(BundleType::Nsis), ""));
    }
}
