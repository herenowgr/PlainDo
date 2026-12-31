// SPDX-License-Identifier: MIT
use crate::windows_primitives::{StaApartment, wide};
use serde_json::Value;
use std::ffi::OsStr;
use std::io;
use std::path::{Path, PathBuf};
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance, CoTaskMemFree};
use windows::Win32::UI::Shell::{
    FOS_FILEMUSTEXIST, FOS_FORCEFILESYSTEM, FOS_PICKFOLDERS, FileOpenDialog, IFileOpenDialog,
    SIGDN_FILESYSPATH, ShellExecuteW,
};
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
use windows::core::PCWSTR;

pub(crate) fn pick_path(owner: isize, directory: bool) -> io::Result<Option<PathBuf>> {
    // The modal picker runs on its own STA thread. HWND is passed as a numeric handle.
    let _apartment = StaApartment::enter()?;
    unsafe {
        let dialog: IFileOpenDialog = CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)
            .map_err(io::Error::other)?;
        let options = dialog.GetOptions().map_err(io::Error::other)?
            | FOS_FORCEFILESYSTEM
            | if directory {
                FOS_PICKFOLDERS
            } else {
                FOS_FILEMUSTEXIST
            };
        dialog.SetOptions(options).map_err(io::Error::other)?;
        if let Err(error) = dialog.Show((owner != 0).then_some(HWND(owner as *mut _))) {
            if error.code().0 as u32 == 0x800704c7 {
                return Ok(None);
            }
            return Err(io::Error::other(error));
        }
        let path = dialog
            .GetResult()
            .and_then(|item| item.GetDisplayName(SIGDN_FILESYSPATH))
            .map_err(io::Error::other)?;
        let result = path.to_string();
        CoTaskMemFree(Some(path.0.cast()));
        result
            .map(PathBuf::from)
            .map(Some)
            .map_err(io::Error::other)
    }
}

pub(super) fn external_target(value: &str) -> io::Result<&Path> {
    use std::path::{Component, Prefix};

    let path = Path::new(value);
    if !path.is_absolute()
        || !matches!(path.components().next(), Some(Component::Prefix(prefix))
            if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::UNC(_, _)))
        || value.chars().any(char::is_control)
        || value.get(2..).is_some_and(|tail| tail.contains(':'))
    {
        return Err(io::Error::other("Choose an absolute Windows file or folder path."));
    }
    let target = path.canonicalize().map_err(|error| {
        if error.kind() == io::ErrorKind::NotFound {
            io::Error::other("Not found on this computer.")
        } else {
            io::Error::other("Windows could not access this location.")
        }
    })?;
    let metadata = target.metadata()?;
    if metadata.is_file() {
        let runnable = |path: &Path| {
            path.extension().and_then(OsStr::to_str).is_some_and(|extension| matches!(
                extension.to_ascii_lowercase().as_str(),
                "exe" | "com" | "bat" | "cmd" | "msi" | "msp" | "scr" | "ps1" | "vbs" |
                    "vbe" | "js" | "jse" | "wsf" | "lnk" | "url" | "reg" | "hta"
            ))
        };
        if runnable(path) || runnable(&target) {
            return Err(io::Error::other("Use File Explorer to open this type of file."));
        }
    } else if !metadata.is_dir() {
        return Err(io::Error::other("This location is not a file or folder."));
    }
    Ok(path)
}

pub(crate) fn open(target: &OsStr) -> io::Result<Value> {
    let target = wide(target);
    let result = unsafe {
        ShellExecuteW(
            None,
            PCWSTR::null(),
            PCWSTR(target.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    if result.0 as isize <= 32 {
        return Err(io::Error::other(
            "Windows could not open this link or file.",
        ));
    }
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn external_targets_must_exist_and_cannot_launch_programs() -> io::Result<()> {
        let directory = std::env::current_dir()?;
        let file = directory.join("Cargo.toml");
        assert_eq!(external_target(directory.to_str().unwrap())?, directory);
        assert_eq!(external_target(file.to_str().unwrap())?, file);
        assert!(external_target("Cargo.toml").is_err());
        assert!(external_target(file.join("absent").to_str().unwrap()).is_err());
        let executable = std::env::current_exe()?;
        assert!(external_target(executable.to_str().unwrap()).is_err());
        Ok(())
    }
}
