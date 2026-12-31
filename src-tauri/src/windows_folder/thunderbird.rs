// SPDX-License-Identifier: MIT
use serde_json::Value;
use std::ffi::OsStr;
use std::io;
use std::os::windows::ffi::OsStringExt;
use std::path::{Component, PathBuf, Prefix};
use std::process::Command;
use windows::Win32::Foundation::ERROR_SUCCESS;
use windows::Win32::System::Registry::{
    HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ, RRF_SUBKEY_WOW6432KEY, RegGetValueW,
};
use windows::core::{PCWSTR, w};

pub(super) fn open_message(message_id: &str) -> io::Result<Value> {
    let argument = thunderbird_message_argument(message_id)?;
    let executable = registered_thunderbird().ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::NotFound,
            "Windows cannot find an installed Thunderbird.",
        )
    })?;
    Command::new(executable)
        .arg(argument)
        .spawn()
        .map_err(|error| io::Error::other(format!("Thunderbird could not be opened: {error}")))?;
    Ok(Value::Null)
}

fn thunderbird_message_argument(message_id: &str) -> io::Result<String> {
    let dot_atom = |part: &str| {
        part.split('.').all(|segment| {
            !segment.is_empty()
                && segment.bytes().all(|byte| {
                    byte.is_ascii_alphanumeric() || b"!#$%&'*+-/=?^_`{|}~".contains(&byte)
                })
        })
    };
    let domain_literal = |part: &str| {
        part.strip_prefix('[')
            .and_then(|part| part.strip_suffix(']'))
            .is_some_and(|part| {
                !part.is_empty()
                    && part.bytes().all(|byte| {
                        ((b'!'..=b'Z').contains(&byte) && byte != b'"')
                            || (b'^'..=b'~').contains(&byte)
                    })
            })
    };
    // Older Thunderbird treats the MID argument as raw. Newer versions may
    // decode %HH before trying the original ID, so reject ambiguous raw IDs.
    let ambiguous_escape = message_id.as_bytes().windows(3).any(|bytes| {
        bytes[0] == b'%' && bytes[1].is_ascii_hexdigit() && bytes[2].is_ascii_hexdigit()
    });
    let path_id = message_id.contains('/')
        && message_id.split('/').all(|part| {
            !part.is_empty()
                && !part.starts_with('.')
                && part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._~-".contains(&b))
        });
    if message_id.len() > 996
        || ambiguous_escape
        || !(path_id
            || message_id.split_once('@').is_some_and(|(local, domain)| {
                dot_atom(local) && (dot_atom(domain) || domain_literal(domain))
            }))
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "This Thunderbird message ID is not supported.",
        ));
    }
    Ok(format!("mid:{message_id}"))
}

fn registered_thunderbird() -> Option<PathBuf> {
    // The Thunderbird Windows installer stores its executable's absolute path here.
    // Use the registered executable directly so no protocol or command interpreter
    // can rewrite the raw Message-ID before Thunderbird handles it.
    let app_paths = w!("Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\thunderbird.exe");
    let mut buffer = vec![0u16; 32_768];
    for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        for flags in [RRF_RT_REG_SZ, RRF_RT_REG_SZ | RRF_SUBKEY_WOW6432KEY] {
            let mut size = (buffer.len() * std::mem::size_of::<u16>()) as u32;
            let result = unsafe {
                RegGetValueW(
                    root,
                    app_paths,
                    PCWSTR::null(),
                    flags,
                    None,
                    Some(buffer.as_mut_ptr().cast()),
                    Some(&mut size),
                )
            };
            if result != ERROR_SUCCESS {
                continue;
            }
            let Some(length) = buffer.iter().position(|character| *character == 0) else {
                continue;
            };
            let path = PathBuf::from(std::ffi::OsString::from_wide(&buffer[..length]));
            if path.is_absolute()
                && matches!(
                    path.components().next(),
                    Some(Component::Prefix(prefix))
                        if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_))
                )
                && path
                    .file_name()
                    .and_then(OsStr::to_str)
                    .is_some_and(|name| name.eq_ignore_ascii_case("thunderbird.exe"))
                && path.is_file()
            {
                return Some(path);
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thunderbird_accepts_one_raw_message_id_argument() {
        for id in [
            "abc123@example.org",
            "org/repo/actions/runs/42",
            "a+b=/c?$#d@mx.example.org",
            "a%z@[127.0.0.1]",
        ] {
            assert_eq!(
                thunderbird_message_argument(id).unwrap(),
                format!("mid:{id}")
            );
        }
    }

    #[test]
    fn thunderbird_rejects_non_message_ids_before_launch() {
        for id in [
            "",
            "abc",
            "/repo",
            "org//repo",
            "org/../repo",
            "org/repo%2F4",
            "org/repo#4",
            "org/repo -compose",
            "@example.org",
            "abc@example.org@other.org",
            "abc@example.org -compose",
            "abc@example.org\n-compose",
            "<abc@example.org>",
            "abc%20@example.org",
            "abc@example..org",
            "abc@[]",
            "abc@[\"]",
            "abc@[example\" \"-compose]",
        ] {
            assert!(thunderbird_message_argument(id).is_err(), "{id:?}");
        }
        assert!(thunderbird_message_argument(&format!("{}@example.org", "x".repeat(998))).is_err());
    }
}
