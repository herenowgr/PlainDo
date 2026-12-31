// SPDX-License-Identifier: MIT
use crate::private_file::hex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::io;
use std::path::{Component, Path, PathBuf};

pub(super) const MAX_JS_DATE_MS: u64 = 8_640_000_000_000_000;
pub(super) const LISTS: &[&str] = &[
    "inbox.txt",
    "todo.txt",
    "projects.txt",
    "waitingfor.txt",
    "somedaymaybe.txt",
    "ticklers.txt",
    "reference.txt",
    "horizons.txt",
    "done.txt",
];
pub(super) const MANIFEST: &str = "plaindo-backup.json";
pub(super) const LOCAL_CALENDAR: &str = "local-calendar.json";

#[derive(Debug, Clone, Copy, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Scope {
    Lists,
    #[default]
    Full,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub(super) struct Entry {
    pub(super) path: String,
    pub(super) bytes: u64,
    pub(super) sha256: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Summary {
    pub(super) path: PathBuf,
    pub(super) scope: Scope,
    pub(super) created_at: u64,
    pub(super) files: usize,
    bytes: u64,
    #[serde(default)]
    pub(super) local_calendar: bool,
    #[serde(default)]
    pub(super) recovery_point: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Manifest {
    pub(super) version: u8,
    pub(super) scope: Scope,
    pub(super) created_at: u64,
    pub(super) entries: Vec<Entry>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) calendar: Option<Entry>,
    #[serde(default)]
    pub(super) recovery_point: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) backup_owner: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) backup_id: Option<String>,
}

impl Manifest {
    pub(super) fn summary(&self, path: PathBuf) -> Summary {
        Summary {
            path,
            scope: self.scope,
            created_at: self.created_at,
            files: self.entries.len(),
            bytes: self.entries.iter().map(|entry| entry.bytes).sum::<u64>()
                + self.calendar.as_ref().map_or(0, |entry| entry.bytes),
            local_calendar: self.calendar.is_some(),
            recovery_point: self.recovery_point,
        }
    }
}

pub(super) fn validate_path(path: &str) -> io::Result<()> {
    for part in path.split('/') {
        let stem = part.split('.').next().unwrap_or_default().to_uppercase();
        let numbered_device = stem
            .strip_prefix("COM")
            .or_else(|| stem.strip_prefix("LPT"))
            .is_some_and(|number| {
                matches!(
                    number,
                    "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                )
            });
        if part.is_empty()
            || part.ends_with([' ', '.'])
            || part.starts_with(' ')
            || part
                .chars()
                .any(|ch| ch.is_control() || "<>:\"\\|?*".contains(ch))
            || matches!(
                stem.as_str(),
                "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
            )
            || numbered_device
            || !matches!(
                Path::new(part).components().next(),
                Some(Component::Normal(_))
            )
        {
            return Err(io::Error::other(
                "A backup contains a path Windows cannot safely restore.",
            ));
        }
    }
    Ok(())
}

pub(super) fn check_namespace<'a>(paths: impl IntoIterator<Item = &'a str>) -> io::Result<()> {
    let mut files = HashSet::new();
    let mut folders = BTreeMap::new();
    for path in paths {
        validate_path(path)?;
        let key = path.to_uppercase();
        if folders.contains_key(&key) || !files.insert(key) {
            return Err(io::Error::other("Collection paths collide on Windows."));
        }
        for (index, _) in path.match_indices('/') {
            let folder = &path[..index];
            let key = folder.to_uppercase();
            if files.contains(&key)
                || folders
                    .insert(key, folder)
                    .is_some_and(|prior| prior != folder)
            {
                return Err(io::Error::other("Collection paths collide on Windows."));
            }
        }
    }
    Ok(())
}

pub(super) fn sha256(bytes: &[u8]) -> String {
    hex(Sha256::digest(bytes).as_slice())
}
pub(super) fn parse(reader: impl io::Read) -> io::Result<Manifest> {
    let manifest: Manifest = serde_json::from_reader(reader)?;
    if manifest.created_at > MAX_JS_DATE_MS {
        return Err(io::ErrorKind::InvalidData.into());
    }
    if manifest.version != 1 {
        return Err(io::Error::other(
            "This backup was made with an unsupported version.",
        ));
    }
    check_namespace(manifest.entries.iter().map(|entry| entry.path.as_str()))?;
    if manifest
        .calendar
        .as_ref()
        .is_some_and(|entry| entry.path != LOCAL_CALENDAR || manifest.scope != Scope::Full)
    {
        return Err(io::Error::other(
            "This backup contains an unexpected calendar file.",
        ));
    }
    let mut total_bytes = manifest.calendar.as_ref().map_or(0, |entry| entry.bytes);
    for entry in &manifest.entries {
        if manifest.scope == Scope::Lists && !LISTS.contains(&entry.path.as_str()) {
            return Err(io::Error::other(
                "This backup contains an unexpected collection file.",
            ));
        }
        total_bytes = total_bytes
            .checked_add(entry.bytes)
            .ok_or_else(|| io::Error::other("This backup is too large to read."))?;
    }
    Ok(manifest)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_windows_aliases_and_escape_sequences() {
        for path in [
            "../inbox.txt",
            "a//b",
            "C:/todo.txt",
            "a:stream",
            "a\\b",
            "a/NUL.txt",
            "COM¹.txt",
            "dir. /inbox.txt",
        ] {
            assert!(validate_path(path).is_err(), "{path}");
        }
        assert!(validate_path("files/café.txt").is_ok());
        assert!(check_namespace(["files/café.txt", "Files/other.txt"]).is_err());
        assert!(check_namespace(["files/café.txt", "files"]).is_err());
    }
}
