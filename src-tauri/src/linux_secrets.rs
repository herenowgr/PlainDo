// SPDX-License-Identifier: MIT
use super::{Account, Credentials, DesktopCalDav, Result, message};
use crate::desktop_folder::atomic_write;
use crate::private_file::{hex, read_json_or_default};
use sha2::{Digest, Sha256};
use std::io::Write;
use std::process::{Command, Stdio};
use zeroize::Zeroizing;

pub(super) const FILE_NAME: &str = "calendar-accounts.json";
const UNAVAILABLE: &str =
    "Could not access the CalDAV password. Check that Secret Service is installed and unlocked.";

fn secret_command(action: &str) -> Command {
    let mut command = crate::linux_launch::host_command("/usr/bin/timeout");
    command.args(["-k", "2s", "25s", "/usr/bin/secret-tool", action]);
    command
}

pub(super) fn secret_tool(
    action: &str,
    key: &str,
    password: Option<&str>,
) -> Result<Zeroizing<Vec<u8>>> {
    // Keep credentials out of argv and diagnostics. Bound unattended unlock prompts.
    let mut command = secret_command(action);
    if password.is_some() {
        command.arg("--label=PlainDo CalDAV").stdin(Stdio::piped());
    } else {
        command.stdin(Stdio::null());
    }
    let mut child = command
        .args(["application", "plaindo-caldav", "account", key])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| UNAVAILABLE)?;
    let written = if let Some(password) = password {
        // Encode empty passwords and embedded line breaks without terminal conventions.
        let bytes = Zeroizing::new(serde_json::to_vec(password).map_err(|_| UNAVAILABLE)?);
        child.stdin.take().expect("piped input").write_all(&bytes)
    } else {
        Ok(())
    };
    let output = child.wait_with_output().map_err(|_| UNAVAILABLE)?;
    let bytes = Zeroizing::new(output.stdout);
    if !output.status.success() || written.is_err() {
        return Err(UNAVAILABLE.into());
    }
    Ok(bytes)
}

// A failed lookup alone cannot distinguish a removed item from a locked one.
// Only a successful search with no locked or unlocked matches proves absence.
fn removed(key: &str) -> Result<bool> {
    use gtk::{
        gio,
        glib::{VariantTy, variant::ToVariant},
    };
    let bus = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE)
        .map_err(|_| UNAVAILABLE)?;
    let attributes =
        std::collections::HashMap::from([("application", "plaindo-caldav"), ("account", key)]);
    let result = bus
        .call_sync(
            Some("org.freedesktop.secrets"),
            "/org/freedesktop/secrets",
            "org.freedesktop.Secret.Service",
            "SearchItems",
            Some(&(attributes,).to_variant()),
            Some(VariantTy::new("(aoao)").unwrap()),
            gio::DBusCallFlags::NONE,
            5000,
            gio::Cancellable::NONE,
        )
        .map_err(|_| UNAVAILABLE)?;
    Ok(result.child_value(0).n_children() == 0 && result.child_value(1).n_children() == 0)
}

impl Credentials {
    pub(super) fn key(&self, id: &str) -> String {
        // A modified metadata file must never direct a saved password to another origin.
        let mut hash = Sha256::new();
        hash.update(id);
        hash.update(self.endpoint.as_bytes());
        hash.update([0]);
        hash.update(self.username.as_bytes());
        hex(&hash.finalize())
    }

    pub(super) fn password(&self) -> Result<Zeroizing<String>> {
        let Some(id) = &self.secret else {
            return Ok(Zeroizing::new(self.password.clone()));
        };
        let bytes = secret_tool("lookup", &self.key(id), None)?;
        serde_json::from_slice(&bytes)
            .map(Zeroizing::new)
            .map_err(|_| UNAVAILABLE.into())
    }
}

impl DesktopCalDav {
    pub(super) fn accounts(&self) -> Result<Vec<Account>> {
        // Listing accounts at startup must not wait for a keyring prompt.
        let accounts: Vec<Account> = read_json_or_default(&self.preference).map_err(message)?;
        for account in &accounts {
            let credentials = &account.credentials;
            if credentials.username.is_empty() != credentials.secret.is_none()
                || credentials
                    .secret
                    .as_deref()
                    .is_some_and(|id| uuid::Uuid::parse_str(id).is_err())
            {
                return Err("The saved calendar accounts could not be opened.".into());
            }
        }
        Ok(accounts)
    }

    pub(super) fn save(&self, accounts: &mut [Account], previous: Option<&Account>) -> Result<()> {
        self.save_with(accounts, previous, secret_tool, removed)
    }

    fn save_with(
        &self,
        accounts: &mut [Account],
        previous: Option<&Account>,
        mut secret_tool: impl FnMut(&str, &str, Option<&str>) -> Result<Zeroizing<Vec<u8>>>,
        removed: impl Fn(&str) -> Result<bool>,
    ) -> Result<()> {
        std::fs::create_dir_all(self.preference.parent().expect("private data directory"))
            .map_err(message)?;
        let mut old = previous.and_then(|account| {
            let credentials = &account.credentials;
            credentials
                .secret
                .as_ref()
                .filter(|id| {
                    !accounts
                        .iter()
                        .any(|entry| entry.credentials.secret.as_ref() == Some(id))
                })
                .map(|id| credentials.key(id))
        });
        if let Some(key) = &old
            && secret_tool("lookup", key, None).is_err()
        {
            if !removed(key)? {
                return Err(UNAVAILABLE.into());
            }
            old = None;
        }
        let rollback = if old.is_some() {
            Some(std::fs::read(&self.preference).map_err(message)?)
        } else {
            None
        };

        // A dispatch can introduce at most one new candidate. Stage its password
        // under a fresh key until the atomic account replacement succeeds.
        let mut staged = None;
        if let Some(account) = accounts.iter_mut().find(|entry| {
            !entry.credentials.username.is_empty() && entry.credentials.secret.is_none()
        }) {
            let credentials = &mut account.credentials;
            let id = uuid::Uuid::new_v4().to_string();
            let key = credentials.key(&id);
            secret_tool("store", &key, Some(&credentials.password))?;
            credentials.secret = Some(id);
            staged = Some(key);
        }

        let result = serde_json::to_vec(accounts)
            .map_err(message)
            .and_then(|bytes| atomic_write(&self.preference, &bytes, true).map_err(message));
        let result = if let (Ok(()), Some(key), Some(bytes)) = (&result, old, rollback) {
            let cleared = secret_tool("clear", &key, None).map(|_| ());
            if cleared.is_err() {
                // Keep a replacement usable on uncertainty. A disconnect needs its account to retry.
                match removed(&key) {
                    Ok(true) => return Ok(()),
                    Err(error) if staged.is_some() => return Err(error),
                    _ => {}
                }
                atomic_write(&self.preference, &bytes, true).map_err(message)?;
            }
            cleared
        } else {
            result
        };
        if result.is_err()
            && let Some(key) = staged
            // A directory sync can fail after the new account file became visible.
            && self.accounts().is_ok_and(|saved| !saved.iter().any(|entry| {
                let credentials = &entry.credentials;
                credentials.secret.as_deref().is_some_and(|id| credentials.key(id) == key)
            }))
        {
            secret_tool("clear", &key, None)?;
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn existing_account() -> Account {
        Account {
            id: "fixture".into(),
            revision: "before".into(),
            credentials: Credentials {
                endpoint: "https://dav.example.org/".into(),
                username: "fixture".into(),
                password: String::new(),
                secret: Some(uuid::Uuid::new_v4().to_string()),
            },
            settings: serde_json::json!({"calendars":[]}),
        }
    }

    #[test]
    fn disconnect_can_retry_an_unconfirmed_clear() -> Result<()> {
        let dir = tempfile::tempdir().map_err(message)?;
        let dav = DesktopCalDav::new(dir.path())?;
        let original = existing_account();
        let bytes = serde_json::to_vec(&[&original]).map_err(message)?;
        std::fs::write(&dav.preference, &bytes).map_err(message)?;
        let result = dav.save_with(
            &mut [],
            Some(&original),
            |action, _, _| match action {
                "lookup" => Ok(Zeroizing::new(Vec::new())),
                "clear" => Err(UNAVAILABLE.into()),
                _ => unreachable!(),
            },
            |_| Err(UNAVAILABLE.into()),
        );
        assert!(result.is_err());
        assert_eq!(std::fs::read(&dav.preference).map_err(message)?, bytes);
        Ok(())
    }

    #[test]
    fn lost_clear_reply_keeps_a_usable_password() -> Result<()> {
        for (deleted, absent) in [
            (true, Ok(true)),
            (false, Ok(false)),
            (true, Err(UNAVAILABLE.to_owned())),
            (false, Err(UNAVAILABLE.to_owned())),
        ] {
            let dir = tempfile::tempdir().map_err(message)?;
            let dav = DesktopCalDav::new(dir.path())?;
            let original = existing_account();
            let bytes = serde_json::to_vec(&[&original]).map_err(message)?;
            std::fs::write(&dav.preference, bytes).map_err(message)?;
            let mut next = original.clone();
            next.revision = "after".into();
            next.credentials.secret = None;
            next.credentials.password = "synthetic".into();
            let key = |entry: &Account| {
                let c = &entry.credentials;
                c.key(c.secret.as_ref().unwrap())
            };
            let old = key(&original);
            let mut keys = std::collections::HashSet::from([old.clone()]);
            let result = dav.save_with(
                &mut [next],
                Some(&original),
                |action, id, _| {
                    match action {
                        "lookup" => assert!(keys.contains(id)),
                        "store" => assert!(keys.insert(id.to_owned())),
                        "clear" if id == old => {
                            if deleted {
                                assert!(keys.remove(id));
                            }
                            return Err(UNAVAILABLE.into());
                        }
                        "clear" => assert!(keys.remove(id)),
                        _ => unreachable!(),
                    }
                    Ok(Zeroizing::new(Vec::new()))
                },
                |id| {
                    assert_eq!(id, old);
                    absent.clone()
                },
            );
            let saved = &dav.accounts()?[0];
            assert!(keys.contains(&key(saved)));
            assert_eq!(keys.len(), if !deleted && absent.is_err() { 2 } else { 1 });
            assert_eq!(saved.revision == "before", absent == Ok(false));
            assert_eq!(result.is_ok(), absent == Ok(true));
        }
        Ok(())
    }

    #[test]
    fn secret_tool_uses_host_paths() {
        let exe = std::env::current_exe().unwrap();
        let mount = exe.parent().unwrap();
        if std::env::var_os("PLAINDO_TEST_MOUNT").is_none() {
            let status = Command::new(&exe)
                .arg("secret_tool_uses_host_paths")
                .env("PLAINDO_TEST_MOUNT", "1")
                .env("APPDIR", mount)
                .env("PATH", format!("{}/bin:/usr/bin", mount.display()))
                .status()
                .unwrap();
            assert!(status.success());
            return;
        }
        let command = secret_command("lookup");
        assert!(
            command
                .get_envs()
                .any(|(name, value)| name == "APPDIR" && value.is_none())
        );
        assert!(
            command
                .get_envs()
                .any(|(name, value)| name == "PATH"
                    && value == Some(std::ffi::OsStr::new("/usr/bin")))
        );
    }
}
