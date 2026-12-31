// SPDX-License-Identifier: MIT
use gtk::{FileChooserAction, FileChooserNative, ResponseType, gio, prelude::*};
use serde_json::Value;
use std::ffi::OsStr;
use std::io;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use tauri::Manager;

pub(super) fn pick_path(app: &tauri::AppHandle, directory: bool) -> io::Result<Option<PathBuf>> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| io::Error::other("Open PlainDo first."))?;
    let (sender, receiver) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        let parent = window.gtk_window().ok();
        let action = if directory {
            FileChooserAction::SelectFolder
        } else {
            FileChooserAction::Open
        };
        let dialog = FileChooserNative::new(
            Some(if directory {
                "Choose folder"
            } else {
                "Choose file"
            }),
            parent.as_ref(),
            action,
            None,
            None,
        );
        dialog.set_local_only(true);
        let path = (dialog.run() == ResponseType::Accept)
            .then(|| dialog.filename())
            .flatten();
        let _ = sender.send(path);
    })
    .map_err(io::Error::other)?;
    receiver.recv().map_err(io::Error::other)
}

pub(super) fn external_target(value: &str) -> io::Result<&Path> {
    let path = Path::new(value);
    if !path.is_absolute() || value.chars().any(char::is_control) {
        return Err(io::Error::other("Choose an absolute file or folder path."));
    }
    let target = path.canonicalize()?;
    let metadata = target.metadata()?;
    let launcher = |p: &Path| {
        p.extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("desktop"))
    };
    if !metadata.is_dir()
        && (!metadata.is_file()
            || metadata.permissions().mode() & 0o111 != 0
            || launcher(path)
            || launcher(&target))
    {
        return Err(io::Error::other(
            "Use your file manager to open this type of file.",
        ));
    }
    Ok(path)
}

pub(super) fn open(target: &OsStr) -> io::Result<Value> {
    let path = external_target(
        target
            .to_str()
            .ok_or_else(|| io::Error::other("Invalid path."))?,
    )?;
    launch(&gio::File::for_path(path).uri())
}

pub(super) fn launch(uri: &str) -> io::Result<Value> {
    let context = gio::AppLaunchContext::new();
    crate::linux_launch::host_environment(|name, value| match value {
        Some(value) => context.setenv(name, value),
        None => context.unsetenv(name),
    });
    gio::AppInfo::launch_default_for_uri(uri, Some(&context)).map_err(io::Error::other)?;
    Ok(Value::Null)
}
