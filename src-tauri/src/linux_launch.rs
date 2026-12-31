// SPDX-License-Identifier: MIT
use std::env;
use std::ffi::{OsStr, OsString};
use std::path::Path;
use std::process::Command;

fn without_mount(mount: &Path, value: &OsStr) -> Option<OsString> {
    let paths = env::split_paths(value)
        .filter(|path| !path.as_os_str().is_empty() && !path.starts_with(mount));
    env::join_paths(paths)
        .ok()
        .filter(|value| !value.is_empty())
}

// AppRun prepends private library, interpreter and executable paths. Pass only
// host paths to the next executable without changing the running WebView.
pub(super) fn host_environment(mut change: impl FnMut(&OsStr, Option<&OsStr>)) {
    let (Some(dir), Ok(exe)) = (env::var_os("APPDIR"), env::current_exe()) else {
        return;
    };
    let mount = Path::new(&dir);
    if mount.parent().is_none() || !exe.starts_with(mount) {
        return;
    }
    for (name, value) in env::vars_os() {
        if name == "APPIMAGE" || name == "APPDIR" {
            change(&name, None);
        } else if env::split_paths(&value).any(|path| path.starts_with(mount)) {
            change(&name, without_mount(mount, &value).as_deref());
        }
    }
}

pub(super) fn host_command(program: impl AsRef<OsStr>) -> Command {
    let mut command = Command::new(program);
    host_environment(|name, value| {
        if let Some(value) = value {
            command.env(name, value);
        } else {
            command.env_remove(name);
        }
    });
    command
}

#[test]
fn host_paths_do_not_include_the_mounted_appimage() {
    let mount = Path::new("/tmp/.mount_PlainDo");
    let host = |paths: &str| without_mount(mount, OsStr::new(paths));
    assert_eq!(host("/tmp/.mount_PlainDo/usr/"), None);
    assert_eq!(host("/tmp/.mount_PlainDo/lib:"), None);
    assert_eq!(
        host("/usr/bin:/tmp/.mount_PlainDo/lib:/usr/local/bin"),
        Some(OsString::from("/usr/bin:/usr/local/bin"))
    );
    assert_eq!(
        host("/tmp/.mount_PlainDo/bin:/tmp/.mount_PlainDo2/bin:/usr/bin"),
        Some(OsString::from("/tmp/.mount_PlainDo2/bin:/usr/bin"))
    );
}
