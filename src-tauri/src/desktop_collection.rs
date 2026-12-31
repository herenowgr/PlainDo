// SPDX-License-Identifier: MIT
use crate::private_file::hex;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub(crate) const LIST_FILES: &[&str] = &[
    "inbox.txt",
    "todo.txt",
    "projects.txt",
    "waitingfor.txt",
    "somedaymaybe.txt",
    "ticklers.txt",
    "reference.txt",
    "horizons.txt",
    "done.txt",
    "contexts.txt",
    ".gtd/views.json",
    "plaindo-import-errors.txt",
];

pub(crate) fn field<'a>(payload: &'a Value, key: &str) -> io::Result<&'a str> {
    payload[key]
        .as_str()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, format!("Missing {key}.")))
}

pub(crate) fn missing_folder() -> io::Error {
    io::Error::new(
        io::ErrorKind::NotFound,
        "Choose the collection folder again.",
    )
}

pub(crate) fn select<'a>(path: &'a Option<PathBuf>, payload: &Value, key: &str) -> io::Result<&'a Path> {
    let expected = Path::new(field(payload, key)?);
    path.as_deref()
        .filter(|&value| value == expected)
        .ok_or_else(missing_folder)
}

pub(crate) fn account(path: &Path) -> Value {
    json!({ "endpoint": path.to_string_lossy(), "username": "", "name": path.to_string_lossy() })
}

pub(crate) fn status(code: u16) -> Value {
    json!({ "status": code })
}

pub(crate) fn etag(bytes: &[u8]) -> String {
    format!("\"{}\"", hex(&Sha256::digest(bytes)))
}

pub(crate) fn read_text(path: &Path, known: Option<&str>) -> io::Result<Value> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(status(404)),
        Err(error) => return Err(error),
    };
    let current = etag(&bytes);
    if known == Some(current.as_str()) {
        return Ok(status(304));
    }
    Ok(match String::from_utf8(bytes) {
        Ok(text) => json!({ "status": 200, "text": text, "etag": current }),
        Err(_) => json!({ "status": 200, "malformed": true }),
    })
}

pub(crate) fn write_text(
    path: &Path,
    payload: &Value,
    publish: impl FnOnce(&[u8], Option<&str>) -> io::Result<bool>,
) -> io::Result<Value> {
    let body = field(payload, "body")?.as_bytes();
    let create = payload["create"] == true;
    let expected = payload["etag"].as_str();
    let current = match fs::read(path) {
        Ok(bytes) => Some(etag(&bytes)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => None,
        Err(error) => return Err(error),
    };
    if (create && current.is_some())
        || (!create && (current.is_none() || current.as_deref() != expected))
    {
        return Ok(status(412));
    }
    // The adapter must publish only if this version still matches, or create without replacing.
    let result = publish(body, current.as_deref());
    match result {
        Ok(true) => Ok(json!({ "status": if create { 201 } else { 204 }, "etag": etag(body) })),
        Ok(false) => Ok(status(412)),
        Err(error) if create && error.kind() == io::ErrorKind::AlreadyExists => Ok(status(412)),
        Err(error) => Err(error),
    }
}

pub(crate) fn attachment_version(digest: [u8; 32]) -> String {
    format!("\"sha256-{}\"", hex(&digest))
}

// Collections shared across desktop systems must remain usable on Windows.
pub(crate) fn valid_location_component(part: &str) -> bool {
    !part.is_empty()
        && !part.ends_with(['.', ' '])
        && !reserved_device(part)
        && !part
            .chars()
            .any(|ch| ch.is_control() || r#"\:"<>|?*"#.contains(ch))
}

fn reserved_device(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    matches!(
        stem.as_str(),
        "AUX" | "CON" | "NUL" | "PRN" | "CONIN$" | "CONOUT$"
    ) || ["COM", "LPT"].into_iter().any(|prefix| {
        stem.strip_prefix(prefix).is_some_and(|number| {
            matches!(
                number,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
    })
}

pub(crate) const PROJECT_LINK_DIRECTORY: &str = "project-calendar-links";
pub(crate) const MAX_PROJECT_LINK_BYTES: usize = 16 * 1024;
pub(crate) const MAX_PROJECT_LINK_ENTRIES: usize = 4096;

pub(crate) fn valid_project_link_id(id: &str) -> bool {
    Uuid::parse_str(id).is_ok_and(|uuid| {
        uuid.get_version_num() == 4
            && uuid.get_variant() == uuid::Variant::RFC4122
            && uuid.hyphenated().to_string() == id
    })
}

pub(crate) fn project_link_file(directory: &Path, id: &str) -> PathBuf {
    directory.join(format!("{id}.json"))
}

pub(crate) fn is_project_link_namespace(path: &Path) -> bool {
    let mut parts = path.components();
    parts
        .next()
        .is_some_and(|part| part.as_os_str().eq_ignore_ascii_case(".gtd"))
        && parts.next().is_some_and(|part| {
            part.as_os_str()
                .eq_ignore_ascii_case(PROJECT_LINK_DIRECTORY)
        })
}
