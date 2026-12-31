// SPDX-License-Identifier: MIT
use super::desktop_folder::atomic_write;
use std::io;
use std::path::{Path, PathBuf};
use uuid::Uuid;

const ACTIVE_PROFILE: &str = "active-profile";
const NEW_PROFILE_FLAG: &str = "--new-local-profile";

pub(super) struct WindowsProfile {
    pub(super) data: PathBuf,
    pub(super) webview_data: Option<PathBuf>,
}

impl WindowsProfile {
    pub(super) fn select(default_data: &Path) -> io::Result<Self> {
        // Recovery is selected outside the locked webview and never opens the old profile.
        let fresh = std::env::args_os().skip(1).any(|arg| arg == NEW_PROFILE_FLAG);
        Self::open(default_data, fresh)
    }

    fn open(default_data: &Path, fresh: bool) -> io::Result<Self> {
        let recovery_root = default_data.with_extension("desktop-recovery");
        let marker = recovery_root.join(ACTIVE_PROFILE);
        let id = if fresh {
            match std::fs::create_dir(&recovery_root) {
                Ok(()) => (),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => (),
                Err(error) => return Err(error),
            }
            check_directory(&recovery_root)?;
            let id = Uuid::new_v4();
            std::fs::create_dir(recovery_root.join(id.to_string()))?;
            Some(id)
        } else {
            match check_directory(&recovery_root) {
                Ok(()) => match std::fs::read_to_string(&marker) {
                    Ok(value) => Some(Uuid::parse_str(&value).map_err(io::Error::other)?),
                    Err(error) if error.kind() == io::ErrorKind::NotFound => None,
                    Err(error) => return Err(error),
                },
                Err(error) if error.kind() == io::ErrorKind::NotFound => None,
                Err(error) => return Err(error),
            }
        };

        let Some(id) = id else {
            return Ok(Self { data: default_data.to_path_buf(), webview_data: None });
        };
        let data = recovery_root.join(id.to_string());
        check_directory(&data)?;
        let webview_data = data.join("webview");
        match std::fs::create_dir(&webview_data) {
            Ok(()) => (),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => (),
            Err(error) => return Err(error),
        }
        check_directory(&webview_data)?;
        if fresh {
            atomic_write(&marker, id.to_string().as_bytes(), true)?;
        }
        Ok(Self { data, webview_data: Some(webview_data) })
    }
}

fn check_directory(path: &Path) -> io::Result<()> {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;

    let metadata = std::fs::symlink_metadata(path)?;
    if !metadata.is_dir() || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(io::Error::other("The PlainDo profile path must be a regular directory."));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recovery_preserves_the_original_profile_and_nested_collection() -> io::Result<()> {
        let fixture = std::env::temp_dir().join(format!("plaindo-profile-{}", Uuid::new_v4()));
        let original = fixture.join("eu.plaindo.desktop");
        let collection = original.join("collection");
        std::fs::create_dir_all(&collection)?;
        std::fs::write(original.join("app-lock.bin"), b"old profile")?;
        std::fs::write(collection.join("inbox.txt"), b"One item\r\n")?;

        let cache = original.join("local-folder-journal");
        let pending = serde_json::json!({
            "format": 1, "revision": 0, "pending": ["move"],
            "snapshot": { "inbox": "One item\r\n" }
        });
        crate::Journal::new(cache.clone()).commit(None, pending.clone())?;
        std::fs::write(cache.join("pending.json"), b"{ interrupted")?;

        let outcome = (|| {
            let before = WindowsProfile::open(&original, false)?;
            assert_eq!(before.data, original);
            assert!(before.webview_data.is_none());

            let fresh = WindowsProfile::open(&original, true)?;
            assert!(!fresh.data.starts_with(&original));
            assert!(fresh.webview_data.as_ref().is_some_and(|path| path.is_dir()));
            assert!(!fresh.data.join("app-lock.bin").exists());
            assert!(crate::Journal::new(fresh.data.join("local-folder-journal")).read()?.is_none());
            assert_eq!(crate::Journal::new(cache).read()?, Some(pending));
            assert_eq!(WindowsProfile::open(&original, false)?.data, fresh.data);
            assert_eq!(std::fs::read(original.join("app-lock.bin"))?, b"old profile");
            assert_eq!(std::fs::read(collection.join("inbox.txt"))?, b"One item\r\n");
            Ok(())
        })();
        // The entire fixture was generated for this test and contains no external links.
        std::fs::remove_dir_all(&fixture)?;
        outcome
    }
}
