// SPDX-License-Identifier: MIT
use super::field;
use crate::windows_primitives::wide;
use serde_json::{Value, json};
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;
use windows::Win32::Storage::FileSystem::{
    GetFileVersionInfoSizeW, GetFileVersionInfoW, VS_FIXEDFILEINFO, VerQueryValueW,
};
use windows::core::{PCWSTR, w};

/// Asks the PlainDo Capture Helper, which alone talks to MailCraft.
pub(super) fn mailcraft(payload: &Value) -> io::Result<Value> {
    let operation = field(payload, "operation")?;
    if !matches!(operation, "status" | "on" | "off" | "open" | "choose") {
        return Err(io::Error::other("This MailCraft action is not supported."));
    }
    let helper = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .filter(|folder| folder.is_absolute())
        .map(|folder| folder.join(r"PlainDoCaptureHelper\plaindo-capture-helper.exe"))
        .filter(|helper| helper.is_file());
    let Some(helper) = helper else {
        return Ok(json!({ "helper": "missing" }));
    };
    // An earlier helper would take the argument for a double click and install itself again.
    if file_version(&helper).is_none_or(|version| version < (0, 4)) {
        return Ok(json!({ "helper": "outdated" }));
    }
    let args = payload["args"].as_array().into_iter().flatten().filter_map(Value::as_str);
    let output = Command::new(helper).arg("--mailcraft").arg(operation).args(args).output()?;
    helper_answer(&output.stdout)
}

fn helper_answer(output: &[u8]) -> io::Result<Value> {
    let answer: Value = serde_json::from_slice(output)
        .map_err(|_| io::Error::other("The PlainDo Capture Helper did not answer."))?;
    if answer["ok"] != true {
        let message = answer["error"].as_str().unwrap_or("The PlainDo Capture Helper did not answer.");
        return Err(io::Error::other(message.to_owned()));
    }
    let mut result = answer["result"].as_object().cloned().unwrap_or_default();
    result.insert("helper".into(), json!("ready"));
    Ok(Value::Object(result))
}

/// The major and minor version in the file's properties.
fn file_version(path: &Path) -> Option<(u32, u32)> {
    let name = wide(path.as_os_str());
    unsafe {
        let size = GetFileVersionInfoSizeW(PCWSTR(name.as_ptr()), None);
        let mut data = vec![0u8; size as usize];
        if size == 0 || GetFileVersionInfoW(PCWSTR(name.as_ptr()), None, size, data.as_mut_ptr().cast()).is_err() {
            return None;
        }
        let mut found = std::ptr::null_mut();
        let mut length = 0;
        let read = VerQueryValueW(data.as_ptr().cast(), w!("\\"), &mut found, &mut length);
        if !read.as_bool() || (length as usize) < std::mem::size_of::<VS_FIXEDFILEINFO>() {
            return None;
        }
        // SAFETY: the pointer stays inside `data` and Windows reported the full structure.
        let version = found.cast::<VS_FIXEDFILEINFO>().read_unaligned().dwFileVersionMS;
        Some((version >> 16, version & 0xffff))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn helper_answers_become_results_or_messages() {
        let ready = helper_answer(br#"{"ok":true,"result":{"open":true,"shortcut":null}}"#).unwrap();
        assert_eq!(ready, json!({ "helper": "ready", "open": true, "shortcut": null }));
        let refused = helper_answer(br#"{"ok":false,"error":"Select one.","code":"input"}"#).unwrap_err();
        assert_eq!(refused.to_string(), "Select one.");
        assert!(helper_answer(b"\x02\0\0\0{}").is_err());
    }

    #[test]
    fn file_versions_are_read_from_windows_programs() {
        let system = PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join(r"System32\cmd.exe");
        assert!(file_version(&system).is_some_and(|version| version >= (6, 0)));
        assert_eq!(file_version(Path::new(r"C:\missing.exe")), None);
    }
}
