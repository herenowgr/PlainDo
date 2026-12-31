// SPDX-License-Identifier: MIT
use super::{Account, Credentials, DesktopCalDav, Result, message};
use crate::desktop_folder::atomic_write;
use crate::windows_secrets::crypt_with_entropy;
use zeroize::Zeroizing;

pub(super) const FILE_NAME: &str = "calendar-accounts.bin";

impl Credentials {
    pub(super) fn password(&self) -> Result<Zeroizing<String>> {
        Ok(Zeroizing::new(self.password.clone()))
    }
}

impl DesktopCalDav {
    pub(super) fn accounts(&self) -> Result<Vec<Account>> {
        let encrypted = match std::fs::read(&self.preference) {
            Ok(data) => data,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(message(error)),
        };
        let raw = Zeroizing::new(crypt_with_entropy(&encrypted, false, None)?);
        serde_json::from_slice(&raw)
            .map_err(|_| "The saved calendar accounts could not be opened.".into())
    }

    pub(super) fn save(&self, accounts: &mut [Account], _previous: Option<&Account>) -> Result<()> {
        let bytes = Zeroizing::new(serde_json::to_vec(accounts).map_err(message)?);
        let encrypted = crypt_with_entropy(&bytes, true, None)?;
        std::fs::create_dir_all(self.preference.parent().expect("private data directory"))
            .map_err(message)?;
        atomic_write(&self.preference, &encrypted, true).map_err(message)
    }
}
