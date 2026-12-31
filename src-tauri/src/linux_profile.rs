// SPDX-License-Identifier: MIT
use std::fs::{self, File, OpenOptions};
use std::io;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::Path;

#[cfg(test)]
#[test]
fn separate_sessions_cannot_write_the_same_profile() -> io::Result<()> {
    let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    let first = lock(&dir)?;
    assert_eq!(dir.metadata()?.permissions().mode() & 0o777, 0o700);
    assert!(lock(&dir).is_err());
    drop(first);
    drop(lock(&dir)?);
    fs::remove_dir_all(dir)
}

// D-Bus forwards launches in one session. This guard also covers other
// sessions sharing the journal, including a desktop without a session bus.
pub(super) fn lock(dir: &Path) -> io::Result<File> {
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(dir)?;
    if !dir.symlink_metadata()?.is_dir() {
        return Err(io::Error::other("Choose a private application directory."));
    }
    fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .mode(0o600)
        .custom_flags(rustix::fs::OFlags::NOFOLLOW.bits() as i32)
        .open(dir.join("profile.lock"))?;
    file.try_lock().map_err(|error| match error {
        std::fs::TryLockError::WouldBlock => io::Error::new(
            io::ErrorKind::WouldBlock,
            "PlainDo is open in another session.",
        ),
        std::fs::TryLockError::Error(error) => error,
    })?;
    Ok(file)
}
