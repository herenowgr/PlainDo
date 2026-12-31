// SPDX-License-Identifier: MIT
use rustix::fs::{Access, CWD, RenameFlags, access, renameat_with};
use std::fs;
use std::io::{self, Read, Write};
use std::os::fd::{AsFd, OwnedFd};
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use tauri::utils::{config::BundleType, platform::bundle_type};
use tauri::{AppHandle, Manager};

pub(super) const TARGET: &str = "linux-x86_64-appimage";
const RESTART: &str = "--plaindo-update-restart";

// The AppImage runtime can start but fail to mount or run PlainDo. Acknowledge
// from inside the new binary, then wait for the old process to release its locks.
pub(super) fn wait_for_previous() -> io::Result<()> {
    if std::env::args_os().nth(1).is_some_and(|arg| arg == RESTART) {
        let mut previous = UnixStream::from(io::stdin().as_fd().try_clone_to_owned()?);
        previous.set_read_timeout(Some(Duration::from_secs(30)))?;
        previous.write_all(b"R")?;
        if previous.read(&mut [0])? != 0 {
            return Err(io::Error::other("Update cancelled."));
        }
    }
    Ok(())
}

// Only the official release build supplies a Linux verification key. A runtime
// environment variable or an installed distribution package cannot opt in.
fn eligible(bundle: Option<&BundleType>, key: &str, mount: &Path, exe: &Path) -> bool {
    matches!(bundle, Some(BundleType::AppImage))
        && !key.trim().is_empty()
        && mount
            .file_name()
            .is_some_and(|s| s.as_encoded_bytes().starts_with(b".mount_"))
        && exe == mount.join("usr/bin/gtd-txt-app")
}

pub(super) fn is_appimage(bytes: &[u8]) -> bool {
    // ELF64, little-endian, Type 2 AppImage, EM_X86_64.
    bytes.len() >= 64
        && bytes.starts_with(b"\x7fELF\x02\x01\x01")
        && &bytes[8..11] == b"AI\x02"
        && bytes[18..20] == 62u16.to_le_bytes()
}

pub(super) struct AppImage {
    path: PathBuf,
    original: fs::Metadata,
    pub restart: Mutex<()>,
}

fn same_image(path: &Path, expected: &fs::Metadata) -> bool {
    path.symlink_metadata().is_ok_and(|current| {
        current.is_file()
            && current.dev() == expected.dev()
            && current.ino() == expected.ino()
            && current.len() == expected.len()
            && current.modified().ok() == expected.modified().ok()
            && current.mode() == expected.mode()
            && current.nlink() == 1
    })
}

impl AppImage {
    fn new(path: PathBuf) -> std::io::Result<Self> {
        let original = path.symlink_metadata()?;
        Ok(Self {
            path,
            original,
            restart: Mutex::new(()),
        })
    }

    pub fn writable(&self) -> bool {
        let Some(parent) = self.path.parent() else {
            return false;
        };
        same_image(&self.path, &self.original)
            && self.original.mode() & 0o222 != 0
            && access(&self.path, Access::WRITE_OK | Access::EXEC_OK).is_ok()
            && access(parent, Access::WRITE_OK | Access::EXEC_OK).is_ok()
    }

    // Keep the old image at the temporary name until the new executable starts.
    // Writing directly to the live path could leave a partial image after interruption.
    fn replace<T>(&self, bytes: &[u8], launch: impl FnOnce() -> io::Result<T>) -> io::Result<T> {
        let parent = self.path.parent().ok_or(io::ErrorKind::InvalidInput)?;
        let mut next = tempfile::NamedTempFile::new_in(parent)?;
        next.write_all(bytes)?;
        next.as_file()
            .set_permissions(fs::Permissions::from_mode(self.original.mode() & 0o755))?;
        next.as_file().sync_all()?;
        let replacement = next.as_file().metadata()?;
        let staged = next.into_temp_path();
        if !same_image(&staged, &replacement) {
            let _ = staged.keep();
            return Err(io::Error::other("The staged AppImage changed."));
        }
        let exchange = || {
            renameat_with(
                CWD,
                staged.as_os_str(),
                CWD,
                &self.path,
                RenameFlags::EXCHANGE,
            )
        };
        if !self.writable() {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        exchange()?;
        let unchanged =
            || same_image(&staged, &self.original) && same_image(&self.path, &replacement);
        let result = (|| {
            if !unchanged() {
                return Err(io::Error::other("The installed AppImage changed."));
            }
            fs::File::open(parent)?.sync_all()?;
            launch()
        })();
        // A sync client can replace either file while the new process starts.
        if !unchanged() {
            let _ = staged.keep();
        } else if result.is_err() {
            let restored = exchange().is_ok()
                && same_image(&staged, &replacement)
                && same_image(&self.path, &self.original);
            if !restored {
                let _ = staged.keep();
            }
        }
        result
    }

    pub fn install(&self, bytes: &[u8]) -> io::Result<UnixStream> {
        self.replace(bytes, || {
            let (mut current, next) = UnixStream::pair()?;
            current.set_read_timeout(Some(Duration::from_secs(20)))?;
            let mut command = crate::linux_launch::host_command(&self.path);
            let mut child = command.arg(RESTART).stdin(OwnedFd::from(next)).spawn()?;
            drop(command);
            let mut ready = [0];
            if current.read_exact(&mut ready).is_err() || ready != *b"R" {
                let _ = current.write_all(b"X");
                let _ = child.kill();
                let _ = child.wait();
                return Err(io::Error::other("The updated PlainDo could not start."));
            }
            Ok(current)
        })
    }
}

fn running_image(app: &AppHandle, key: &str) -> Option<AppImage> {
    let env = app.env();
    let mount = PathBuf::from(env.appdir?);
    let path = PathBuf::from(env.appimage?);
    if !cfg!(target_arch = "x86_64")
        || !path.is_absolute()
        || !eligible(
            bundle_type().as_ref(),
            key,
            &mount,
            &std::env::current_exe().ok()?,
        )
    {
        return None;
    }
    let image = AppImage::new(path).ok()?;
    if !image.original.is_file() {
        return None;
    }
    let mut header = [0; 64];
    fs::File::open(&image.path)
        .ok()?
        .read_exact(&mut header)
        .ok()?;
    is_appimage(&header).then_some(image)
}

pub(super) fn enable(app: &AppHandle) -> tauri::Result<bool> {
    let key = option_env!("PLAINDO_APPIMAGE_PUBLIC_KEY").unwrap_or_default();
    let Some(image) = running_image(app, key) else {
        return Ok(false);
    };
    app.plugin(
        tauri_plugin_updater::Builder::new()
            .pubkey(key)
            .target(TARGET)
            .build(),
    )?;
    app.manage(image);
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_release_build_inside_the_appimage_can_enable_updates() {
        let mount = Path::new("/tmp/.mount_PlainDabcd");
        let exe = mount.join("usr/bin/gtd-txt-app");
        let app = Some(&BundleType::AppImage);
        assert!(eligible(app, "key", mount, &exe));
        assert!(!eligible(app, "", mount, &exe));
        for bundle in [
            None,
            Some(&BundleType::Deb),
            Some(&BundleType::Rpm),
            Some(&BundleType::Pacman),
        ] {
            assert!(!eligible(bundle, "key", mount, &exe));
        }
        assert!(!eligible(
            app,
            "key",
            mount,
            Path::new("/usr/bin/gtd-txt-app")
        ));
        assert!(!eligible(
            app,
            "key",
            Path::new("/"),
            Path::new("/usr/bin/gtd-txt-app")
        ));
    }

    #[test]
    fn a_foreign_architecture_or_plain_elf_must_not_replace_the_appimage() {
        let mut header = [0; 64];
        header[..7].copy_from_slice(b"\x7fELF\x02\x01\x01");
        header[18..20].copy_from_slice(&62u16.to_le_bytes());
        assert!(!is_appimage(&header));
        header[8..11].copy_from_slice(b"AI\x02");
        assert!(is_appimage(&header));
        assert!(!is_appimage(&header[..20]));
        header[18..20].copy_from_slice(&183u16.to_le_bytes());
        assert!(!is_appimage(&header));
    }

    #[test]
    fn a_failed_restart_restores_the_original_executable() -> std::io::Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("PlainDo.AppImage");
        fs::write(&path, "original")?;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755))?;
        let image = AppImage::new(path.clone())?;
        let result: io::Result<()> = image.replace(b"next", || {
            assert_eq!(fs::read(&path)?, b"next");
            Err(std::io::Error::other("launch failed"))
        });
        assert!(result.is_err());
        assert_eq!(fs::read(&path)?, b"original");
        assert!(image.writable());
        assert_eq!(fs::read_dir(dir.path())?.count(), 1);
        Ok(())
    }

    #[test]
    fn a_failed_restart_preserves_a_concurrent_appimage_replacement() -> io::Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("PlainDo.AppImage");
        fs::write(&path, "original")?;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755))?;
        let image = AppImage::new(path.clone())?;
        let result: io::Result<()> = image.replace(b"next", || {
            let incoming = dir.path().join("incoming");
            fs::write(&incoming, "external")?;
            fs::rename(incoming, &path)?;
            Err(io::Error::other("launch failed"))
        });
        assert!(result.is_err());
        assert_eq!(fs::read(&path)?, b"external");
        assert!(fs::read_dir(dir.path())?.any(|entry| {
            entry.is_ok_and(|entry| fs::read(entry.path()).is_ok_and(|bytes| bytes == b"original"))
        }));
        Ok(())
    }

    #[test]
    fn a_changed_backup_never_replaces_the_appimage_or_gets_cleaned_up() -> io::Result<()> {
        for fail in [true, false] {
            let dir = tempfile::tempdir()?;
            let path = dir.path().join("PlainDo.AppImage");
            fs::write(&path, "original")?;
            fs::set_permissions(&path, fs::Permissions::from_mode(0o755))?;
            let image = AppImage::new(path.clone())?;
            let mut backup = PathBuf::new();
            let result = image.replace(b"next", || {
                backup = fs::read_dir(dir.path())?
                    .map(|entry| entry.unwrap().path())
                    .find(|other| other != &path)
                    .unwrap();
                fs::write(&backup, "other")?;
                if fail {
                    Err(io::Error::other("launch failed"))
                } else {
                    Ok(())
                }
            });
            assert_eq!(result.is_err(), fail);
            assert_eq!(fs::read(&path)?, b"next");
            assert_eq!(fs::read(&backup)?, b"other");
        }
        Ok(())
    }

    #[test]
    fn a_runtime_that_exits_before_plaindo_starts_restores_the_original() -> io::Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("PlainDo.AppImage");
        fs::write(&path, "original")?;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755))?;
        let image = AppImage::new(path.clone())?;
        assert!(image.install(b"#!/bin/sh\nexit 1\n").is_err());
        assert_eq!(fs::read(&path)?, b"original");
        assert_eq!(fs::read_dir(dir.path())?.count(), 1);
        Ok(())
    }

    #[test]
    fn replaced_or_read_only_targets_are_manual() -> std::io::Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("PlainDo.AppImage");
        fs::write(&path, "original")?;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755))?;
        let image = AppImage::new(path.clone())?;
        assert!(image.writable());
        fs::set_permissions(&path, fs::Permissions::from_mode(0o555))?;
        assert!(!image.writable());
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755))?;
        fs::rename(&path, dir.path().join("saved"))?;
        fs::write(&path, "other")?;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755))?;
        assert!(!image.writable());
        Ok(())
    }
}
