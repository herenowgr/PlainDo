// SPDX-License-Identifier: MIT
use windows::Win32::Foundation::LocalFree;
use windows::Win32::Security::Cryptography::{
    CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
};

pub(super) fn crypt_with_entropy(
    bytes: &[u8],
    protect: bool,
    entropy: Option<&[u8; 32]>,
) -> Result<Vec<u8>, String> {
    let size = u32::try_from(bytes.len()).map_err(|error| error.to_string())?;
    let source = CRYPT_INTEGER_BLOB {
        cbData: size,
        pbData: bytes.as_ptr().cast_mut(),
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    let entropy = entropy.map(|bytes| CRYPT_INTEGER_BLOB {
        cbData: 32,
        pbData: bytes.as_ptr().cast_mut(),
    });
    let entropy = entropy.as_ref().map(std::ptr::from_ref);
    unsafe {
        if protect {
            CryptProtectData(
                &source,
                None,
                entropy,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &source,
                None,
                entropy,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        }
        .map_err(
            |_| "Windows could not access the protected calendar credentials for this profile.",
        )?;
        if output.pbData.is_null() {
            return Err("Windows returned no protected calendar data.".into());
        }
        let bytes = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        let _ = LocalFree(Some(windows::Win32::Foundation::HLOCAL(
            output.pbData.cast(),
        )));
        Ok(bytes)
    }
}
