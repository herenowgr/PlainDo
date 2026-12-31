// SPDX-License-Identifier: MIT
use super::{atomic_write, is_link, open_plain_path, status};
use crate::desktop_collection::{
    MAX_PROJECT_LINK_BYTES, MAX_PROJECT_LINK_ENTRIES, PROJECT_LINK_DIRECTORY, project_link_file,
    valid_project_link_id,
};
use serde_json::{Value, json};
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Path, PathBuf};

pub(super) const LIST_PROJECT_LINKS: &str = "listProjectCalendarLinkOperations";
pub(super) const READ_PROJECT_LINK: &str = "readProjectCalendarLinkOperation";
pub(super) const CREATE_PROJECT_LINK: &str = "createProjectCalendarLinkOperation";

pub(super) fn project_link_request(root: &Path, action: &str, payload: &Value) -> Value {
    let id = payload["id"]
        .as_str()
        .filter(|id| valid_project_link_id(id));
    let text = payload["text"]
        .as_str()
        .filter(|text| text.len() <= MAX_PROJECT_LINK_BYTES);
    if action != LIST_PROJECT_LINKS
        && (id.is_none() || action == CREATE_PROJECT_LINK && text.is_none())
    {
        return status(400);
    }
    let directory = project_link_directory(root, action == CREATE_PROJECT_LINK);
    let (path, _guards) = match directory {
        Ok(Some(directory)) => directory,
        Ok(None) if action == LIST_PROJECT_LINKS => return project_link_listing(Vec::new(), true),
        Ok(None) if action == READ_PROJECT_LINK => return status(404),
        _ => return unavailable_project_links(action),
    };
    match (action, id, text) {
        (LIST_PROJECT_LINKS, _, _) => list_project_links(&path),
        (READ_PROJECT_LINK, Some(id), _) => read_project_link(&project_link_file(&path, id)),
        (CREATE_PROJECT_LINK, Some(id), Some(text)) => {
            create_project_link(&project_link_file(&path, id), text)
        }
        _ => status(400),
    }
}

pub(super) fn unavailable_project_links(action: &str) -> Value {
    if action == LIST_PROJECT_LINKS {
        project_link_listing(Vec::new(), false)
    } else {
        status(503)
    }
}

fn open_project_link_directory(path: &Path, create: bool) -> io::Result<Option<File>> {
    match open_plain_path(path, true) {
        Ok(directory) => Ok(Some(directory)),
        Err(error) if error.kind() == io::ErrorKind::NotFound && create => {
            match fs::create_dir(path) {
                Ok(()) => (),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => (),
                Err(error) => return Err(error),
            }
            open_plain_path(path, true).map(Some)
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn project_link_directory(root: &Path, create: bool) -> io::Result<Option<(PathBuf, [File; 3])>> {
    let root = super::collection_root(root)?;
    let root_guard = open_plain_path(&root, true)?;
    let metadata = root.join(".gtd");
    let Some(metadata_guard) = open_project_link_directory(&metadata, create)? else {
        return Ok(None);
    };
    let directory = metadata.join(PROJECT_LINK_DIRECTORY);
    let Some(directory_guard) = open_project_link_directory(&directory, create)? else {
        return Ok(None);
    };
    Ok(Some((
        directory,
        [root_guard, metadata_guard, directory_guard],
    )))
}

fn project_link_listing(mut ids: Vec<String>, complete: bool) -> Value {
    ids.sort_unstable();
    json!({ "status": if complete { 200 } else { 503 }, "ids": ids, "complete": complete })
}

fn list_project_links(directory: &Path) -> Value {
    let Ok(entries) = fs::read_dir(directory) else {
        return project_link_listing(Vec::new(), false);
    };
    let mut ids = Vec::new();
    let mut complete = true;
    for (index, entry) in entries.enumerate() {
        if index >= MAX_PROJECT_LINK_ENTRIES {
            return project_link_listing(ids, false);
        }
        let Ok(entry) = entry else {
            complete = false;
            continue;
        };
        let name = entry.file_name();
        let path = Path::new(&name);
        if !path
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("json"))
        {
            continue;
        }
        let Some(id) = name
            .to_str()
            .and_then(|name| name.strip_suffix(".json"))
            .filter(|id| valid_project_link_id(id))
        else {
            complete = false;
            continue;
        };
        if entry
            .metadata()
            .is_ok_and(|metadata| metadata.is_file() && !is_link(&metadata))
        {
            ids.push(id.to_owned());
        } else {
            complete = false;
        }
    }
    project_link_listing(ids, complete)
}

fn read_project_link(path: &Path) -> Value {
    let file = match open_plain_path(path, false) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return status(404),
        Err(_) => return status(503),
    };
    let mut bytes = Vec::new();
    if file
        .take(MAX_PROJECT_LINK_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .is_err()
    {
        return status(503);
    }
    if bytes.len() > MAX_PROJECT_LINK_BYTES {
        return status(422);
    }
    match String::from_utf8(bytes) {
        Ok(text) => json!({ "status": 200, "text": text }),
        Err(_) => status(422),
    }
}

fn create_project_link(path: &Path, text: &str) -> Value {
    match fs::symlink_metadata(path) {
        Ok(_) => return status(412),
        Err(error) if error.kind() == io::ErrorKind::NotFound => (),
        Err(_) => return status(503),
    }
    match atomic_write(path, text.as_bytes(), false) {
        Ok(()) => status(201),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => status(412),
        Err(_) => status(503),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::location;
    use uuid::Uuid;

    const PROJECT_LINK_ID: &str = "daabced0-2eb2-4729-82bf-45c1f1f507c3";

    #[test]
    fn project_calendar_link_operations_are_bounded_and_create_only() -> io::Result<()> {
        let root = std::env::temp_dir().join(format!("plaindo-project-links-{}", Uuid::new_v4()));
        fs::create_dir(&root)?;
        let request = |action, payload| project_link_request(&root, action, &payload);
        let empty = json!({ "status": 200, "ids": [], "complete": true });
        let identifier = json!({ "id": PROJECT_LINK_ID });
        assert_eq!(request(LIST_PROJECT_LINKS, json!({})), empty);
        assert_eq!(request(READ_PROJECT_LINK, identifier.clone()), status(404));
        assert_eq!(
            request(
                CREATE_PROJECT_LINK,
                json!({ "id": "../other", "text": "{}" })
            ),
            status(400)
        );
        assert_eq!(
            request(
                CREATE_PROJECT_LINK,
                json!({ "id": PROJECT_LINK_ID, "text": "a".repeat(MAX_PROJECT_LINK_BYTES + 1) })
            ),
            status(400)
        );
        assert!(!root.join(".gtd").exists());

        let text = r#"{"version":1,"title":"Συνάντηση"}"#;
        assert_eq!(
            request(
                CREATE_PROJECT_LINK,
                json!({ "id": PROJECT_LINK_ID, "text": text })
            ),
            status(201)
        );
        assert_eq!(
            request(
                CREATE_PROJECT_LINK,
                json!({ "id": PROJECT_LINK_ID, "text": "{}" })
            ),
            status(412)
        );
        assert_eq!(
            request(READ_PROJECT_LINK, identifier.clone()),
            json!({ "status": 200, "text": text })
        );
        assert_eq!(
            request(LIST_PROJECT_LINKS, json!({})),
            json!({ "status": 200, "ids": [PROJECT_LINK_ID], "complete": true })
        );
        assert!(location(&root, ".gtd/PROJECT-CALENDAR-LINKS", false).is_err());
        assert!(location(&root, ".gtd/views.json", false).is_ok());

        let directory = root.join(".gtd").join(PROJECT_LINK_DIRECTORY);
        fs::write(directory.join("noncanonical.json"), "{}").unwrap();
        assert_eq!(
            request(LIST_PROJECT_LINKS, json!({})),
            json!({ "status": 503, "ids": [PROJECT_LINK_ID], "complete": false })
        );
        fs::write(project_link_file(&directory, PROJECT_LINK_ID), [0xFF])?;
        assert_eq!(request(READ_PROJECT_LINK, identifier), status(422));

        fs::remove_dir_all(&root)?;
        assert_eq!(
            request(LIST_PROJECT_LINKS, json!({})),
            json!({ "status": 503, "ids": [], "complete": false })
        );
        Ok(())
    }

    #[test]
    fn project_calendar_link_namespace_rejects_directory_reparse_points() -> io::Result<()> {
        let root = std::env::temp_dir().join(format!("plaindo-project-links-{}", Uuid::new_v4()));
        let namespace = root.join(".gtd").join(PROJECT_LINK_DIRECTORY);
        let outside = root.join("other");
        fs::create_dir_all(namespace.parent().unwrap())?;
        fs::create_dir(&outside)?;
        #[cfg(target_os = "linux")]
        std::os::unix::fs::symlink(&outside,&namespace)?;
        #[cfg(windows)]
        match std::os::windows::fs::symlink_dir(&outside, &namespace) {
            Ok(()) => (),
            Err(error) if error.raw_os_error() == Some(1314) => {
                // Creating a directory symlink requires Developer Mode or the corresponding privilege.
                fs::remove_dir_all(&root)?;
                return Ok(());
            }
            Err(error) => return Err(error),
        }
        assert_eq!(
            project_link_request(&root, LIST_PROJECT_LINKS, &json!({}))["complete"],
            false
        );
        assert_eq!(
            project_link_request(
                &root,
                CREATE_PROJECT_LINK,
                &json!({ "id": PROJECT_LINK_ID, "text": "{}" })
            ),
            status(503)
        );
        assert!(!project_link_file(&outside, PROJECT_LINK_ID).exists());
        #[cfg(windows)]
        fs::remove_dir(&namespace)?;
        #[cfg(target_os = "linux")]
        fs::remove_file(&namespace)?;
        fs::remove_dir_all(&root)?;
        Ok(())
    }
}
