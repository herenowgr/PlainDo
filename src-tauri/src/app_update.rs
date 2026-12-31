// SPDX-License-Identifier: MIT
//! Reports whether a newer PlainDo is published for this platform.
//!
//! Direct downloads and Android share one rule. Each only fetches the public GitHub Releases list;
//! the version choice happens here. Nothing is downloaded or opened. The interface asks once a day or on request.
//! Android reads the same fixed URL and size limit in `WebDavPlugin.checkAppUpdate`.
#![cfg_attr(not(any(windows, target_os = "android", target_os = "linux")), allow(dead_code))]

use semver::{Prerelease, Version};
use serde_json::Value;
#[cfg(windows)]
use windows::Win32::Foundation::{APPMODEL_ERROR_NO_PACKAGE, WIN32_ERROR};
#[cfg(windows)]
use windows::Win32::Storage::Packaging::Appx::GetCurrentPackageFullName;

/// The public list of published releases. `/releases/latest` is not used: it never returns a prerelease.
#[cfg(any(windows, target_os = "linux"))]
const RELEASES_URL: &str = "https://api.github.com/repos/herenowgr/PlainDo/releases?per_page=50";
/// 50 releases with notes and assets stay well below this; a larger answer is refused, not kept in memory.
#[cfg(any(windows, target_os = "linux"))]
const BODY_LIMIT_BYTES: u64 = 2 * 1024 * 1024;

#[cfg(windows)]
fn unpackaged(status: WIN32_ERROR) -> bool {
    status == APPMODEL_ERROR_NO_PACKAGE
}

/// Packaged builds receive Store updates. An unknown identity must also skip the direct updater.
#[cfg(windows)]
pub(crate) fn direct_updates_allowed() -> bool {
    let mut length = 0;
    // SAFETY: The length is writable. With no destination buffer Windows only reports the required length or an error.
    unpackaged(unsafe { GetCurrentPackageFullName(&mut length, None) })
}

const UNREACHABLE: &str = "PlainDo could not reach GitHub to check for updates. Check the connection and try again.";
const UNAVAILABLE: &str = "The update information is unavailable right now. Try again later.";
const INVALID: &str = "The update information could not be read. Try again later.";
const UNKNOWN_VERSION: &str = "The installed PlainDo version could not be compared.";

// Each build constructs only its own platform; tests use both.
#[allow(dead_code)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Platform {
    Windows,
    Android,
    Linux,
}

impl Platform {
    /// A release counts only when it carries the installer this platform needs.
    fn installs(self, name: &str, version: &Version) -> bool {
        match self {
            // The Tauri NSIS bundle: `PlainDo_<version>_x64-setup.exe`.
            Platform::Windows => name.to_ascii_lowercase().ends_with("_x64-setup.exe"),
            // The signed split APKs: `PlainDo-arm64.apk`, `PlainDo-x86_64.apk`.
            Platform::Android => name.to_ascii_lowercase().ends_with(".apk"),
            Platform::Linux => name == format!("PlainDo_{version}_amd64.AppImage"),
        }
    }
}

fn precedence(version: &Version) -> (u64, u64, u64, &Prerelease) {
    (version.major, version.minor, version.patch, &version.pre)
}

/// A release tag such as `v0.1.26-alpha.2`. Build metadata has no precedence, so such tags are ignored.
fn tag_version(tag: &str) -> Option<Version> {
    let version = Version::parse(tag.strip_prefix('v').unwrap_or(tag)).ok()?;
    version.build.is_empty().then_some(version)
}

fn has_installer(release: &Value, platform: Platform, version: &Version) -> bool {
    release.get("assets").and_then(Value::as_array).is_some_and(|assets| {
        assets.iter().any(|asset| {
            let uploaded = asset.get("state").and_then(Value::as_str).is_none_or(|state| state == "uploaded");
            uploaded && asset.get("name").and_then(Value::as_str).is_some_and(|name| platform.installs(name, version))
        })
    })
}

/// The newest published release above `current` with an installer for `platform`.
/// A stable installation only considers stable releases; a prerelease installation considers both.
pub(crate) fn newer_release(releases: &Value, current: &Version, platform: Platform) -> Result<Option<Version>, &'static str> {
    let releases = releases.as_array().ok_or(INVALID)?;
    let stable_only = current.pre.is_empty();
    Ok(releases
        .iter()
        .filter(|release| release.get("draft").and_then(Value::as_bool) == Some(false))
        .filter_map(|release| {
            let version = tag_version(release.get("tag_name")?.as_str()?)?;
            let prerelease = !version.pre.is_empty() || release.get("prerelease").and_then(Value::as_bool) != Some(false);
            if stable_only && prerelease {
                return None;
            }
            has_installer(release, platform, &version).then_some(version)
        })
        .filter(|version| precedence(version) > precedence(current))
        .max_by(|left, right| precedence(left).cmp(&precedence(right))))
}

/// Turns the GitHub answer into the command result: `Some(version)`, `None` when up to date, or a short error.
pub(crate) fn evaluate(status: u16, body: &[u8], current: &str, platform: Platform) -> Result<Option<String>, String> {
    if status != 200 {
        return Err(UNAVAILABLE.into());
    }
    let current = Version::parse(current).map_err(|_| UNKNOWN_VERSION.to_string())?;
    let releases: Value = serde_json::from_slice(body).map_err(|_| INVALID.to_string())?;
    newer_release(&releases, &current, platform)
        .map(|version| version.map(|version| version.to_string()))
        .map_err(String::from)
}

#[cfg(any(windows, target_os = "linux"))]
fn fetch() -> Result<(u16, Vec<u8>), String> {
    use reqwest::{blocking::Client, header, redirect};
    use std::io::Read;
    use std::time::Duration;

    // No cookie store, no credentials, no redirects: only the fixed public URL is read.
    let client = Client::builder()
        .redirect(redirect::Policy::none())
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(15))
        .user_agent("PlainDo")
        .build()
        .map_err(|_| UNREACHABLE.to_string())?;
    let response = client
        .get(RELEASES_URL)
        .header(header::ACCEPT, "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .send()
        .map_err(|_| UNREACHABLE.to_string())?;
    let status = response.status().as_u16();
    if status != 200 {
        return Ok((status, Vec::new()));
    }
    if response.content_length().is_some_and(|length| length > BODY_LIMIT_BYTES) {
        return Err(INVALID.into());
    }
    let mut body = Vec::new();
    response
        .take(BODY_LIMIT_BYTES + 1)
        .read_to_end(&mut body)
        .map_err(|_| UNREACHABLE.to_string())?;
    if body.len() as u64 > BODY_LIMIT_BYTES {
        return Err(INVALID.into());
    }
    Ok((status, body))
}

#[cfg(target_os = "android")]
fn fetch(app: &tauri::AppHandle) -> Result<(u16, Vec<u8>), String> {
    use tauri::Manager;

    // The WebDAV plugin hosts the OkHttp client; the request carries no WebDAV connection or credentials.
    let result: Value = app
        .state::<tauri::plugin::PluginHandle<tauri::Wry>>()
        .run_mobile_plugin("checkAppUpdate", serde_json::json!({}))
        .map_err(|_| UNREACHABLE.to_string())?;
    let status = result.get("status").and_then(Value::as_u64).and_then(|code| u16::try_from(code).ok()).ok_or(INVALID)?;
    let body = result.get("text").and_then(Value::as_str).unwrap_or_default().as_bytes().to_vec();
    Ok((status, body))
}

/// Returns the newer version, `null` when no direct update applies, or an error message.
#[tauri::command]
pub async fn check_app_update(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let current = app.package_info().version.to_string();
    #[cfg(any(windows, target_os = "linux"))]
    {
        #[cfg(windows)]
        if !direct_updates_allowed() {
            return Ok(None);
        }
        #[cfg(windows)]
        let platform = Platform::Windows;
        #[cfg(target_os = "linux")]
        let platform = {
            use tauri::Manager;
            if app.try_state::<crate::linux_update::AppImage>().is_none() {
                return Ok(None);
            }
            Platform::Linux
        };
        tauri::async_runtime::spawn_blocking(move || {
            let (status, body) = fetch()?;
            evaluate(status, &body, &current, platform)
        })
        .await
        .map_err(|_| UNREACHABLE.to_string())?
    }
    #[cfg(target_os = "android")]
    {
        tauri::async_runtime::spawn_blocking(move || {
            let (status, body) = fetch(&app)?;
            evaluate(status, &body, &current, Platform::Android)
        })
        .await
        .map_err(|_| UNREACHABLE.to_string())?
    }
    #[cfg(not(any(windows, target_os = "android", target_os = "linux")))]
    {
        let _ = (app, current);
        Err("Checking for updates is unavailable for this installation.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn only_a_process_without_package_identity_uses_direct_updates() {
        use windows::Win32::Foundation::{ERROR_INSUFFICIENT_BUFFER, ERROR_INVALID_PARAMETER};

        assert!(unpackaged(APPMODEL_ERROR_NO_PACKAGE));
        assert!(!unpackaged(ERROR_INSUFFICIENT_BUFFER));
        assert!(!unpackaged(ERROR_INVALID_PARAMETER));
    }
    use serde_json::json;

    fn release(tag: &str, prerelease: bool, draft: bool, assets: &[&str]) -> Value {
        json!({
            "tag_name": tag,
            "draft": draft,
            "prerelease": prerelease,
            "assets": assets.iter().map(|name| json!({ "name": name, "state": "uploaded" })).collect::<Vec<_>>(),
        })
    }

    fn newest(releases: Value, current: &str, platform: Platform) -> Option<String> {
        newer_release(&releases, &Version::parse(current).unwrap(), platform).unwrap().map(|version| version.to_string())
    }

    #[test]
    fn a_beta_is_newer_than_the_alphas_before_it() {
        let releases = json!([release("v0.1.30-beta.1", true, false, &["PlainDo-arm64.apk", "PlainDo_0.1.30-beta.1_x64-setup.exe"])]);
        for platform in [Platform::Android, Platform::Windows] {
            for installed in ["0.1.29-alpha.1", "0.1.30-alpha.1"] {
                assert_eq!(newest(releases.clone(), installed, platform).as_deref(), Some("0.1.30-beta.1"));
            }
            assert_eq!(newest(releases.clone(), "0.1.30-beta.1", platform), None);
        }
    }

    #[test]
    fn alpha_numbers_compare_by_precedence_not_text() {
        let releases = json!([
            release("v0.1.26-alpha.2", true, false, &["PlainDo-arm64.apk"]),
            release("v0.1.26-alpha.10", true, false, &["PlainDo-arm64.apk"]),
        ]);
        assert_eq!(newest(releases.clone(), "0.1.26-alpha.1", Platform::Android).as_deref(), Some("0.1.26-alpha.10"));
        assert_eq!(newest(releases.clone(), "0.1.26-alpha.10", Platform::Android), None);
        assert_eq!(newest(releases, "0.1.26-alpha.9", Platform::Android).as_deref(), Some("0.1.26-alpha.10"));
    }

    #[test]
    fn linux_requires_the_uploaded_x86_64_appimage_for_the_release_version() {
        let releases = json!([
            release("v0.2.6", false, false, &["PlainDo_0.2.6_amd64.deb", "PlainDo_0.2.6_x86_64.rpm"]),
            release("v0.2.5", false, false, &["PlainDo_0.2.5_arm64.AppImage"]),
            release("v0.2.4", false, false, &["PlainDo_0.2.3_amd64.AppImage"]),
            release("v0.2.3", false, false, &["PlainDo_0.2.3_amd64.AppImage.sig"]),
            release("v0.2.2-beta.1", true, false, &["PlainDo_0.2.2-beta.1_amd64.AppImage"]),
            release("v0.2.1", false, false, &["PlainDo_0.2.1_amd64.AppImage"]),
        ]);
        assert_eq!(newest(releases.clone(), "0.2.0", Platform::Linux).as_deref(), Some("0.2.1"));
        assert_eq!(newest(releases, "0.2.1", Platform::Linux), None);
    }

    #[test]
    fn a_release_counts_only_with_the_installer_for_this_platform() {
        let releases = json!([
            release("v0.1.26-alpha.3", true, false, &["PlainDo-arm64.apk", "PlainDo-x86_64.apk", "SHA256SUMS.txt"]),
            release("v0.1.26-alpha.2", true, false, &["PlainDo_0.1.26-alpha.2_x64-setup.exe"]),
        ]);
        assert_eq!(newest(releases.clone(), "0.1.26-alpha.1", Platform::Android).as_deref(), Some("0.1.26-alpha.3"));
        assert_eq!(newest(releases.clone(), "0.1.26-alpha.1", Platform::Windows).as_deref(), Some("0.1.26-alpha.2"));
        assert_eq!(newest(releases, "0.1.26-alpha.2", Platform::Windows), None);
    }

    #[test]
    fn drafts_and_tags_that_are_not_semver_are_ignored() {
        let releases = json!([
            release("v0.1.26-alpha.5", true, true, &["PlainDo-arm64.apk"]),
            release("nightly", true, false, &["PlainDo-arm64.apk"]),
            release("v0.1.26-alpha.4+build.7", true, false, &["PlainDo-arm64.apk"]),
            { "tag_name": "v0.1.26-alpha.6", "prerelease": true, "assets": [{ "name": "PlainDo-arm64.apk" }] },
        ]);
        assert_eq!(newest(releases, "0.1.26-alpha.1", Platform::Android), None);
    }

    #[test]
    fn a_stable_installation_only_reports_stable_releases() {
        let releases = json!([
            release("v0.2.0-alpha.1", true, false, &["PlainDo-arm64.apk"]),
            release("v0.1.27", false, false, &["PlainDo-arm64.apk"]),
            release("v0.1.28", true, false, &["PlainDo-arm64.apk"]),
        ]);
        assert_eq!(newest(releases.clone(), "0.1.26", Platform::Android).as_deref(), Some("0.1.27"));
        assert_eq!(newest(releases.clone(), "0.1.27", Platform::Android), None);
        // A prerelease installation sees stable releases and prereleases.
        assert_eq!(newest(releases, "0.1.27-alpha.3", Platform::Android).as_deref(), Some("0.2.0-alpha.1"));
    }

    #[test]
    fn an_unavailable_or_invalid_answer_is_an_error_not_up_to_date() {
        assert!(evaluate(403, b"", "0.1.26-alpha.1", Platform::Windows).is_err());
        assert!(evaluate(200, b"<html>", "0.1.26-alpha.1", Platform::Windows).is_err());
        assert_eq!(evaluate(200, b"[]", "0.1.26-alpha.1", Platform::Windows), Ok(None));
    }
}
