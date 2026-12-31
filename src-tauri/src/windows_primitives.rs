// SPDX-License-Identifier: MIT
use std::ffi::OsStr;
use std::io;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use windows::Win32::Storage::FileSystem::{
    MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH, MoveFileExW,
};
use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize};
use windows::core::PCWSTR;

pub(crate) struct StaApartment(std::marker::PhantomData<*mut ()>);

impl StaApartment {
    pub(crate) fn enter() -> io::Result<Self> {
        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }
            .ok()
            .map_err(io::Error::other)?;
        Ok(Self(std::marker::PhantomData))
    }
}

impl Drop for StaApartment {
    fn drop(&mut self) {
        // COM must be uninitialized on the thread that initialized it.
        unsafe { CoUninitialize() }
    }
}

pub(crate) fn wide(text: &OsStr) -> Vec<u16> {
    text.encode_wide().chain([0]).collect()
}

pub(crate) fn move_write_through(
    from: &Path,
    to: &Path,
    replace: bool,
) -> windows::core::Result<()> {
    let from = wide(from.as_os_str());
    let to = wide(to.as_os_str());
    let flags = if replace {
        MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH
    } else {
        MOVEFILE_WRITE_THROUGH
    };
    unsafe { MoveFileExW(PCWSTR(from.as_ptr()), PCWSTR(to.as_ptr()), flags) }
}

pub(crate) fn replace_with_backup(from: &Path, to: &Path, backup: &Path) -> windows::core::Result<()> {
    use windows::Win32::Storage::FileSystem::ReplaceFileW;
    let from = wide(from.as_os_str());
    let to = wide(to.as_os_str());
    let backup = wide(backup.as_os_str());
    unsafe {
        ReplaceFileW(
            PCWSTR(to.as_ptr()),
            PCWSTR(from.as_ptr()),
            PCWSTR(backup.as_ptr()),
            Default::default(),
            None,
            None,
        )
    }
}
