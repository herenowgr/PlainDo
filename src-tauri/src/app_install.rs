// SPDX-License-Identifier: MIT
//! Downloads and installs the version that `app_update` found, for desktop installations.
//!
//! The Tauri updater does the work: it reads `latest.json` from that version's own GitHub release, because
//! `/releases/latest` never returns a prerelease. It refuses a package that is not signed with PlainDo's key or
//! that was signed for another version. The download stays in memory while a restart can be retried.

use semver::Version;
use std::sync::Mutex;
use std::time::Duration;
#[cfg(any(windows, test))]
use tauri::utils::config::BundleType;
use tauri::{ipc::Channel, AppHandle, Manager, State};
use tauri_plugin_updater::{Error, Update, UpdaterExt};

#[cfg(windows)]
use crate::app_update::direct_updates_allowed;
#[cfg(target_os = "linux")]
use crate::linux_update::{self, AppImage};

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
#[cfg(any(windows, test))]
fn installs_updates(bundle: Option<BundleType>, public_key: &str) -> bool {
    !public_key.is_empty() && matches!(bundle, Some(BundleType::Nsis))
}

#[cfg(windows)]
#[tauri::command]
pub fn can_install_update(app: AppHandle) -> bool {
    if !direct_updates_allowed() {
        return false;
    }
    let key = app.config().plugins.0.get("updater").and_then(|updater| updater.get("pubkey")).and_then(|key| key.as_str());
    installs_updates(tauri::utils::platform::bundle_type(), key.unwrap_or_default())
}

#[cfg(target_os = "linux")]
#[tauri::command]
pub fn can_install_update(app: AppHandle) -> bool {
    app.try_state::<AppImage>().is_some_and(|image| image.writable())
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
    let builder = app
        .updater_builder()
        .endpoints(vec![manifest])
        .map_err(problem)?
        // A slow connection may take as long as it needs, a silent one may not.
        .configure_client(|client| client.connect_timeout(Duration::from_secs(10)).read_timeout(Duration::from_secs(30)));
    #[cfg(windows)]
    let builder = builder
        // Keep the window and its resources when Windows denies the installer launch.
        .on_before_exit(|| {})
        // Restart without the arguments of this run: `--new-local-profile` must not start another empty profile.
        .restart_after_install(false)
        .installer_arg("/R");
    let update = builder
        .build()
        .map_err(problem)?
        .check()
        .await
        .map_err(problem)?
        .filter(|update| update.version == version)
        .ok_or(MANUAL)?;
    #[cfg(target_os = "linux")]
    if update.download_url.as_str() != format!("{RELEASES}/v{version}/PlainDo_{version}_amd64.AppImage")
        || update.raw_json["platforms"][linux_update::TARGET].is_null()
    {
        return Err(MANUAL.into());
    }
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
    #[cfg(target_os = "linux")]
    if !linux_update::is_appimage(&package) {
        return Err(FAILED.into());
    }
    *ready.0.lock().map_err(|_| FAILED)? = Some((update, package));
    Ok(())
}

fn install_ready<T>(ready: &Mutex<Option<T>>, install: impl FnOnce(&T) -> Result<(), String>) -> Result<(), String> {
    let mut package = ready.lock().map_err(|_| FAILED)?;
    let result = install(package.as_ref().ok_or(FAILED)?);
    if matches!(&result, Err(error) if error == MANUAL) {
        *package = None;
    }
    result
}

/// The user requested a restart after the signed download completed.
#[tauri::command]
pub async fn install_update(app: AppHandle, version: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let ready = app.state::<ReadyUpdate>();
        install_ready(&ready.0, |(update, package)| {
            if update.version != version {
                return Err(FAILED.into());
            }
            if !can_install_update(app.clone()) {
                return Err(MANUAL.into());
            }
            #[cfg(target_os = "linux")]
            let image = app.state::<AppImage>();
            #[cfg(target_os = "linux")]
            let _restart = image.restart.try_lock().map_err(|_| EDITING)?;
            if app.get_webview_window("quick-capture").is_some() {
                return Err(EDITING.into());
            }
            #[cfg(windows)]
            return update.install(package).map_err(problem);
            #[cfg(target_os = "linux")]
            {
                // Tauri verifies the signature and signed version. The Linux adapter handles atomic replacement.
                update.verify(package).map_err(problem)?;
                // Hold the restart channel until process exit, past D-Bus and profile cleanup.
                let _handoff = image.install(package).map_err(|_| MANUAL)?;
                app.cleanup_before_exit();
                std::process::exit(0)
            }
        })
    })
    .await
    .map_err(|_| FAILED)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_manual_fallback_discards_the_download() {
        let package = Mutex::new(Some(b"signed bytes".to_vec()));
        for problem in [EDITING, FAILED, MANUAL] {
            let result = install_ready(&package, |bytes| {
                assert_eq!(bytes, b"signed bytes");
                Err(problem.to_owned())
            });
            assert_eq!(result.unwrap_err(), problem);
            assert_eq!(package.lock().unwrap().is_none(), problem == MANUAL);
        }
    }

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
