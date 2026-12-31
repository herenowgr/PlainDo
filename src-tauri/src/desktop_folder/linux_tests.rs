// SPDX-License-Identifier: MIT
use super::*;
use std::os::unix::fs::{PermissionsExt, symlink};

#[test]
fn disconnected_or_redirected_collection_is_not_recreated() -> io::Result<()> {
    let base = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    let root = base.join("Δικός μου φάκελος");
    let other = base.join("outside");
    fs::create_dir_all(&root)?;
    fs::create_dir(&other)?;
    let folder = DesktopFolder::new(&base);
    let account = folder.picked("folder_pick", Some(root.clone()))?;
    let request = |payload| folder.request(&payload);
    request(json!({"action":"folder_save","url":account["endpoint"]}))?;
    assert_eq!(DesktopFolder::new(&base).saved()?.as_ref(), Some(&root));
    fs::remove_dir(&root)?;
    let save = || {
        request(json!({"action":"folder_request","expected":root,
        "method":"PUT","file":"todo.txt","create":true,"body":"item"}))
    };
    assert_ne!(save().ok().and_then(|v| v["status"].as_i64()), Some(201));
    assert!(!root.exists());
    symlink(&other, &root)?;
    assert!(save().is_err());
    assert!(!other.join("todo.txt").exists());
    assert_eq!(folder.saved()?, Some(root));
    fs::remove_dir_all(base)
}

#[test]
fn saves_keep_permissions_case_and_external_edits() -> io::Result<()> {
    let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    fs::create_dir(&root)?;
    let path = root.join("todo.txt");
    fs::write(&path, "old")?;
    fs::write(root.join("TODO.txt"), "separate")?;
    let save = || write_text(&path, &json!({"body":"new","etag":etag(b"old")}));
    fs::set_permissions(&path, fs::Permissions::from_mode(0o400))?;
    assert!(save().is_err());
    assert_eq!(fs::read(&path)?, b"old");
    fs::set_permissions(&path, fs::Permissions::from_mode(0o640))?;
    assert_eq!(save()?["status"], 204);
    assert_eq!(fs::metadata(&path)?.permissions().mode() & 0o777, 0o640);
    assert_eq!(fs::read(root.join("TODO.txt"))?, b"separate");
    assert_eq!(save()?["status"], 412);
    symlink(&path, root.join("inbox.txt"))?;
    assert!(list_request(&root, &json!({"method":"GET","file":"inbox.txt"})).is_err());
    fs::remove_dir_all(root)
}

#[test]
fn rejected_choice_preserves_previous_collection() -> io::Result<()> {
    let base = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    let protected = base.join("protected");
    fs::create_dir_all(&protected)?;
    let folder = DesktopFolder::new(&base);
    folder.picked("folder_pick", Some(base.clone()))?;
    folder.request(&json!({"action":"folder_save","url":base}))?;
    for mode in [0o500, 0o000] {
        fs::set_permissions(&protected, fs::Permissions::from_mode(mode))?;
        assert!(
            folder
                .picked("folder_pick", Some(protected.clone()))
                .is_err()
        );
        assert_eq!(folder.saved()?.as_ref(), Some(&base));
    }
    fs::set_permissions(&protected, fs::Permissions::from_mode(0o700))?;
    fs::remove_dir_all(base)
}

#[test]
fn interrupted_delete_restores_the_original_before_reporting_missing() -> io::Result<()> {
    let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    fs::create_dir_all(dir.join("files"))?;
    let path = dir.join("files/one.txt");
    let held = publication::deletion_path(&path);
    fs::write(&path, "original")?;
    let version = attachments::attachment_file(&dir, "files/one.txt", None)?;
    fs::write(&path, "external")?;
    fs::rename(&path, &held)?;
    let retry = || attachments::attachment_file(&dir, "files/one.txt", version["etag"].as_str());
    assert_eq!(retry()?, status(412));
    assert_eq!(fs::read(&path)?, b"external");
    fs::rename(&path, &held)?;
    fs::write(&path, "another")?;
    assert!(retry().is_err());
    assert_eq!(fs::read(path)?, b"another");
    assert_eq!(fs::read(held)?, b"external");
    let note = dir.join("check.txt");
    let held = publication::deletion_path(&note);
    fs::write(&held, "external change")?;
    let folder = DesktopFolder::new(&dir);
    folder.picked("folder_pick", Some(dir.clone()))?;
    folder.request(&json!({"action":"folder_save","url":dir}))?;
    let relinked = dir.join("files/relinked.txt");
    fs::write(publication::deletion_path(&relinked), b"linked again")?;
    folder
        .request(&json!({"action":"attachment_recover","url":dir,"path":"files/relinked.txt"}))?;
    assert_eq!(fs::read(relinked)?, b"linked again");
    assert!(
        folder
            .request(&json!({"action":"attachment_recover","url":dir,"path":"check.txt"}))
            .is_err()
    );
    let value = folder.request(&json!({"action":"text_read","path":"check.txt","url":dir}))?;
    assert_eq!(value["text"], "external change");
    assert_eq!(fs::read(note)?, b"external change");
    fs::remove_dir_all(dir)
}
