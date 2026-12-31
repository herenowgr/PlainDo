// SPDX-License-Identifier: MIT
//! Voice notes while they are being recorded. The web view encodes the sound and sends each part here,
//! so closing PlainDo does not lose what was already recorded.
use crate::desktop_folder::{DesktopFolder, open, stage_reader};
use serde_json::{Value, json};
use std::ffi::OsStr;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

/// Two of the largest Ogg pages.
const TAIL: u64 = 128 * 1024;

pub struct WindowsRecorder {
    directory: PathBuf,
}

impl WindowsRecorder {
    pub fn new(private_data: &Path) -> Self {
        Self { directory: private_data.join("voice-recordings") }
    }

    /// A recording is named `<start in milliseconds>_<UUID>`.
    fn file(&self, payload: &Value) -> io::Result<(PathBuf, String)> {
        let name = payload["name"].as_str().unwrap_or_default();
        let id = recording_id(name).ok_or_else(|| io::Error::other("Unknown recording."))?;
        Ok((self.directory.join(format!("{name}.ogg")), id))
    }

    pub fn dispatch(&self, folder: &DesktopFolder, payload: &Value) -> io::Result<Value> {
        match payload["action"].as_str().unwrap_or_default() {
            "write" => {
                use base64::Engine as _;
                let (path, _) = self.file(payload)?;
                let position = payload["position"].as_u64().ok_or_else(|| io::Error::other("Missing position."))?;
                let data = base64::engine::general_purpose::STANDARD
                    .decode(payload["data"].as_str().unwrap_or_default())
                    .map_err(io::Error::other)?;
                fs::create_dir_all(&self.directory)?;
                let mut file = OpenOptions::new().create(true).truncate(false).write(true).open(path)?;
                file.seek(SeekFrom::Start(position))?;
                file.write_all(&data)?;
                Ok(json!({}))
            }
            "list" => {
                let entries = match fs::read_dir(&self.directory) {
                    Ok(entries) => entries,
                    Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(json!({ "names": [] })),
                    Err(error) => return Err(error),
                };
                let mut names: Vec<String> = entries
                    .filter_map(|entry| Some(entry.ok()?.file_name().to_str()?.strip_suffix(".ogg")?.to_owned()))
                    .filter(|name| recording_id(name).is_some())
                    .collect();
                names.sort();
                Ok(json!({ "names": names }))
            }
            "stage" => {
                use base64::Engine as _;
                let (path, id) = self.file(payload)?;
                let mut file = match File::open(path) {
                    Ok(file) => file,
                    Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(json!({ "tail": "" })),
                    Err(error) => return Err(error),
                };
                let size = file.metadata()?.len();
                stage_reader(folder, &id, &mut file, size)?;
                file.seek(SeekFrom::Start(size.saturating_sub(TAIL)))?;
                let mut tail = Vec::new();
                file.read_to_end(&mut tail)?;
                Ok(json!({ "tail": base64::engine::general_purpose::STANDARD.encode(tail) }))
            }
            "discard" => match fs::remove_file(self.file(payload)?.0) {
                Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
                _ => Ok(json!({})),
            },
            "settings" => open(OsStr::new("ms-settings:privacy-microphone")),
            _ => Err(io::Error::other("Unknown recording operation.")),
        }
    }
}

fn recording_id(name: &str) -> Option<String> {
    let (started, id) = name.split_once('_')?;
    let parsed = uuid::Uuid::parse_str(id).ok()?.to_string();
    (!started.is_empty() && started.len() <= 15 && started.bytes().all(|byte| byte.is_ascii_digit()) && parsed == id)
        .then_some(parsed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discarded_partial_recording_cannot_be_staged_after_a_folder_switch() -> io::Result<()> {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let recorder = WindowsRecorder::new(&root);
        let folder = DesktopFolder::new(&root);
        let id = uuid::Uuid::new_v4();
        let name = format!("1000_{id}");
        recorder.dispatch(&folder, &json!({ "action": "write", "name": name, "position": 0, "data": "T2dn" }))?;
        recorder.dispatch(&folder, &json!({ "action": "discard", "name": name }))?;
        let other = root.join("other");
        let result = recorder.dispatch(&DesktopFolder::new(&other), &json!({ "action": "stage", "name": name }))?;
        assert_eq!(result, json!({ "tail": "" }));
        assert!(!root.join("staged-files").join(id.to_string()).exists());
        assert!(!other.join("staged-files").join(id.to_string()).exists());
        fs::remove_dir_all(root)
    }

    #[test]
    fn a_recording_is_written_in_parts_and_staged_for_the_collection() {
        let root = std::env::temp_dir().join(format!("plaindo-recorder-{}", uuid::Uuid::new_v4()));
        let recorder = WindowsRecorder::new(&root);
        let folder = DesktopFolder::new(&root);
        let run = |payload: Value| recorder.dispatch(&folder, &payload);
        let id = "daabced0-2eb2-4729-82bf-45c1f1f507c3";
        let name = format!("1766400000000_{id}");
        assert_eq!(run(json!({ "action": "list" })).unwrap(), json!({ "names": [] }));
        assert_eq!(run(json!({ "action": "stage", "name": name })).unwrap(), json!({ "tail": "" }));
        run(json!({ "action": "write", "name": name, "position": 0, "data": "T2dn" })).unwrap();
        run(json!({ "action": "write", "name": name, "position": 3, "data": "Uw==" })).unwrap();
        assert_eq!(run(json!({ "action": "list" })).unwrap(), json!({ "names": [name] }));
        assert_eq!(run(json!({ "action": "stage", "name": name })).unwrap(), json!({ "tail": "T2dnUw==" }));
        assert_eq!(fs::read(root.join("staged-files").join(id)).unwrap(), b"OggS");
        run(json!({ "action": "discard", "name": name })).unwrap();
        run(json!({ "action": "discard", "name": name })).unwrap();
        assert_eq!(run(json!({ "action": "list" })).unwrap(), json!({ "names": [] }));
        for bad in ["", "../x", "1_x", &format!("a_{id}"), &format!("1_{id}/..")] {
            assert!(run(json!({ "action": "write", "name": bad, "position": 0, "data": "" })).is_err());
        }
        fs::remove_dir_all(root).unwrap();
    }
}
