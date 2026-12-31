// SPDX-License-Identifier: MIT
use super::{windows_secrets::crypt_with_entropy, desktop_folder::atomic_write};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs::{self, File, OpenOptions},
    io::{ErrorKind, Read},
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{Emitter, Manager};
use windows::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    Security::Cryptography::{
        BCRYPT_HMAC_SHA256_ALG_HANDLE, BCRYPT_USE_SYSTEM_PREFERRED_RNG, BCryptDeriveKeyPBKDF2,
        BCryptGenRandom,
    },
    System::RemoteDesktop::{
        NOTIFY_FOR_THIS_SESSION, WTSRegisterSessionNotification, WTSUnRegisterSessionNotification,
    },
    UI::{
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::{
            WM_NCDESTROY, WM_WTSSESSION_CHANGE, WTS_SESSION_LOCK, WTS_SESSION_UNLOCK,
        },
    },
};
use zeroize::Zeroizing;

const CHANGED: &str = "plaindo:app-lock-changed";
const UNAVAILABLE: &str = "PlainDo could not access App Lock in this Windows profile.";
const VERIFIER_MARKER: &[u8] = b"PlainDo App Lock verifier v1";
const ITERATIONS: u64 = 600_000;
const MAX_RETRY_SECONDS: u64 = 300;
const MAX_FILE_BYTES: u64 = 16_384;

#[derive(Default, Deserialize, Serialize)]
struct Profile {
    verifier: Option<Verifier>,
    failures: u32,
    retry_at: u64,
}

#[derive(Deserialize, Serialize)]
struct Verifier {
    salt: [u8; 16],
    sealed: Vec<u8>,
}

#[derive(Clone, Copy, PartialEq, Serialize)]
struct Status {
    supported: bool,
    enabled: bool,
    locked: bool,
}

pub(super) struct WindowsAppLock {
    data: PathBuf,
    unlocked: Mutex<Option<([u8; 16], u64)>>,
    hook_ready: AtomicBool,
    session_locked: AtomicBool,
    session_epoch: AtomicU64,
}

fn redact_reminders(profile: Result<Profile, &'static str>) -> bool {
    profile.map_or(true, |profile| profile.verifier.is_some())
}

impl Profile {
    fn retry_wait(&mut self, now: u64) -> u64 {
        self.retry_at = self.retry_at.min(now.saturating_add(MAX_RETRY_SECONDS));
        self.retry_at.saturating_sub(now)
    }
}

impl WindowsAppLock {
    pub(super) fn new(data: &Path) -> Self {
        Self {
            data: data.to_owned(),
            unlocked: Mutex::new(None),
            hook_ready: AtomicBool::new(false),
            session_locked: AtomicBool::new(false),
            session_epoch: AtomicU64::new(0),
        }
    }

    pub(super) fn redact_reminders(data: &Path) -> bool {
        redact_reminders(Self::read_profile(data))
    }

    fn read_profile(data: &Path) -> Result<Profile, &'static str> {
        let file = match File::open(data.join("app-lock.bin")) {
            Ok(file) => file,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Profile::default()),
            Err(_) => return Err(UNAVAILABLE),
        };
        let mut bytes = Vec::new();
        file.take(MAX_FILE_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| UNAVAILABLE)?;
        if bytes.len() as u64 > MAX_FILE_BYTES {
            return Err(UNAVAILABLE);
        }
        let plaintext = crypt_with_entropy(&bytes, false, None).map_err(|_| UNAVAILABLE)?;
        serde_json::from_slice(&plaintext).map_err(|_| UNAVAILABLE)
    }

    fn write_profile(&self, profile: &Profile) -> Result<(), &'static str> {
        let bytes = serde_json::to_vec(profile).map_err(|_| UNAVAILABLE)?;
        let sealed = crypt_with_entropy(&bytes, true, None).map_err(|_| UNAVAILABLE)?;
        atomic_write(&self.data.join("app-lock.bin"), &sealed, true).map_err(|_| UNAVAILABLE)
    }

    fn status(&self, profile: &Profile, unlocked: Option<([u8; 16], u64)>) -> Status {
        let supported = self.hook_ready.load(Ordering::Acquire);
        Status {
            supported,
            enabled: profile.verifier.is_some(),
            locked: profile.verifier.as_ref().is_some_and(|verifier| {
                !supported
                    || self.session_locked.load(Ordering::Acquire)
                    || unlocked != Some((verifier.salt, self.session_epoch.load(Ordering::Acquire)))
            }),
        }
    }

    fn apply(
        &self,
        action: &str,
        passcode: &str,
        replacement: Option<&str>,
    ) -> Result<(Status, bool), String> {
        let mut unlocked = self.unlocked.lock().map_err(|_| UNAVAILABLE)?;
        fs::create_dir_all(&self.data).map_err(|_| UNAVAILABLE)?;
        let guard = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(self.data.join("app-lock.guard"))
            .map_err(|_| UNAVAILABLE)?;
        guard.lock().map_err(|_| UNAVAILABLE)?;
        let mut profile = Self::read_profile(&self.data)?;
        let epoch = self.session_epoch.load(Ordering::Acquire);
        let before = self.status(&profile, *unlocked);
        match action {
            "status" => (),
            "lock" => *unlocked = None,
            "enable" | "unlock" | "disable" => {
                if !before.supported || self.session_locked.load(Ordering::Acquire) {
                    return Err(UNAVAILABLE.into());
                }
                if action == "enable" {
                    if before.enabled != replacement.is_some() {
                        return Err(if before.enabled {
                            "Verify the current passcode before changing it."
                        } else {
                            "Set a PlainDo passcode first."
                        }
                        .into());
                    }
                    validate_passcode(replacement.unwrap_or(passcode))?;
                }
                if before.enabled {
                    self.verify(&mut profile, passcode)?;
                } else if action != "enable" {
                    return Err("App Lock is turned off.".into());
                }
                if action == "enable" {
                    profile.verifier = Some(new_verifier(replacement.unwrap_or(passcode))?);
                } else if action == "disable" {
                    profile.verifier = None;
                }
                profile.failures = 0;
                profile.retry_at = 0;
                self.write_profile(&profile)?;
                *unlocked = if self.session_locked.load(Ordering::Acquire) {
                    None
                } else {
                    profile
                        .verifier
                        .as_ref()
                        .map(|verifier| (verifier.salt, epoch))
                };
            }
            _ => return Err("Unknown App Lock action.".into()),
        }
        let after = self.status(&profile, *unlocked);
        Ok((after, before != after))
    }

    fn verify(&self, profile: &mut Profile, passcode: &str) -> Result<(), String> {
        let now = unix_seconds()?;
        let deadline = profile.retry_at;
        let wait = profile.retry_wait(now);
        if deadline != profile.retry_at {
            self.write_profile(profile)?;
        }
        if wait > 0 {
            return Err(format!("Try again in {wait} seconds."));
        }
        if passcode.len() > 256 {
            return Err("That passcode is incorrect.".into());
        }
        // Consume an attempt durably before verification, including across forced exits.
        profile.failures = profile.failures.saturating_add(1);
        profile.retry_at = now.saturating_add(retry_delay(profile.failures));
        self.write_profile(profile)?;
        let verifier = profile.verifier.as_ref().ok_or(UNAVAILABLE)?;
        let derived = derive(passcode, &verifier.salt)?;
        let verified = crypt_with_entropy(&verifier.sealed, false, Some(&derived))
            .is_ok_and(|plain| plain == VERIFIER_MARKER);
        if !verified {
            return Err("That passcode is incorrect.".into());
        }
        Ok(())
    }
}

fn validate_passcode(passcode: &str) -> Result<(), &'static str> {
    if passcode.chars().count() < 4 || passcode.len() > 256 {
        return Err("Enter a passcode of at least four characters and up to 256 bytes.");
    }
    Ok(())
}

fn retry_delay(failures: u32) -> u64 {
    (2_u64 << failures.saturating_sub(1).min(8)).min(MAX_RETRY_SECONDS)
}

fn unix_seconds() -> Result<u64, &'static str> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|time| time.as_secs())
        .map_err(|_| UNAVAILABLE)
}

fn derive(passcode: &str, salt: &[u8; 16]) -> Result<Zeroizing<[u8; 32]>, &'static str> {
    let mut derived = Zeroizing::new([0; 32]);
    unsafe {
        BCryptDeriveKeyPBKDF2(
            BCRYPT_HMAC_SHA256_ALG_HANDLE,
            Some(passcode.as_bytes()),
            Some(salt),
            ITERATIONS,
            derived.as_mut(),
            0,
        )
    }
    .ok()
    .map_err(|_| UNAVAILABLE)?;
    Ok(derived)
}

fn new_verifier(passcode: &str) -> Result<Verifier, &'static str> {
    let mut salt = [0; 16];
    unsafe { BCryptGenRandom(None, &mut salt, BCRYPT_USE_SYSTEM_PREFERRED_RNG) }
        .ok()
        .map_err(|_| UNAVAILABLE)?;
    let derived = derive(passcode, &salt)?;
    // DPAPI authenticates the fixed marker with the PBKDF2 output as optional entropy.
    // It authenticates and protects the outer profile separately under the current Windows user.
    let sealed =
        crypt_with_entropy(VERIFIER_MARKER, true, Some(&derived)).map_err(|_| UNAVAILABLE)?;
    Ok(Verifier { salt, sealed })
}

fn take_secret(payload: &mut Value, key: &str) -> Option<Zeroizing<String>> {
    match payload.as_object_mut()?.remove(key)? {
        Value::String(value) => Some(Zeroizing::new(value)),
        _ => None,
    }
}

pub(super) async fn dispatch(app: tauri::AppHandle, mut payload: Value) -> Result<Value, Value> {
    let passcode = take_secret(&mut payload, "passcode");
    let replacement = take_secret(&mut payload, "newPasscode");
    tauri::async_runtime::spawn_blocking(move || {
        let action = payload["action"].as_str().unwrap_or_default();
        let (status, changed) = app
            .state::<WindowsAppLock>()
            .apply(
                action,
                passcode.as_ref().map_or("", |value| value.as_str()),
                replacement.as_ref().map(|value| value.as_str()),
            )
            .map_err(|error| json!(error))?;
        if changed {
            let _ = app.emit(CHANGED, status);
        }
        Ok(json!(status))
    })
    .await
    .map_err(|_| json!(UNAVAILABLE))?
}

pub(super) fn install_session_hook(app: &tauri::AppHandle) -> Result<(), String> {
    let window = app.get_webview_window("main").ok_or(UNAVAILABLE)?;
    let hwnd = HWND(window.hwnd().map_err(|_| UNAVAILABLE)?.0);
    // This is called by setup on the window's UI thread. The subclass owns the handle clone.
    let context = Box::into_raw(Box::new(app.clone()));
    unsafe {
        if WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION).is_err() {
            drop(Box::from_raw(context));
            return Err(UNAVAILABLE.into());
        }
        if !SetWindowSubclass(hwnd, Some(session_window_proc), 1, context as usize).as_bool() {
            let _ = WTSUnRegisterSessionNotification(hwnd);
            drop(Box::from_raw(context));
            return Err(UNAVAILABLE.into());
        }
    }
    app.state::<WindowsAppLock>()
        .hook_ready
        .store(true, Ordering::Release);
    Ok(())
}

fn publish_status(app: tauri::AppHandle) {
    tauri::async_runtime::spawn_blocking(move || {
        let service = app.state::<WindowsAppLock>();
        let status = service.apply("status", "", None)
            .map(|(status, _)| status)
            .unwrap_or(Status { supported: false, enabled: true, locked: true });
        let _ = app.emit(CHANGED, status);
    });
}

unsafe extern "system" fn session_window_proc(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    id: usize,
    context: usize,
) -> LRESULT {
    if message == WM_WTSSESSION_CHANGE {
        let app = unsafe { &*(context as *const tauri::AppHandle) };
        let service = app.state::<WindowsAppLock>();
        match wparam.0 as u32 {
            WTS_SESSION_LOCK => {
                service.session_locked.store(true, Ordering::Release);
                service.session_epoch.fetch_add(1, Ordering::AcqRel);
                publish_status(app.clone());
            }
            WTS_SESSION_UNLOCK => service.session_locked.store(false, Ordering::Release),
            _ => (),
        }
    }
    if message == WM_NCDESTROY {
        unsafe {
            let app = Box::from_raw(context as *mut tauri::AppHandle);
            app.state::<WindowsAppLock>()
                .hook_ready
                .store(false, Ordering::Release);
            if app.get_webview_window("quick-capture").is_some() {
                publish_status((*app).clone());
            }
            let _ = WTSUnRegisterSessionNotification(hwnd);
            let _ = RemoveWindowSubclass(hwnd, Some(session_window_proc), id);
        }
    }
    unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_passcode_accepts_four_digits_and_verifies_only_the_correct_input() {
        assert!(validate_passcode("0420").is_ok());
        assert!(validate_passcode("042").is_err());
        let verifier = new_verifier("0420").unwrap();
        let correct = derive("0420", &verifier.salt).unwrap();
        assert_eq!(
            crypt_with_entropy(&verifier.sealed, false, Some(&correct)).unwrap(),
            VERIFIER_MARKER
        );
        let wrong = derive("0421", &verifier.salt).unwrap();
        assert!(crypt_with_entropy(&verifier.sealed, false, Some(&wrong)).is_err());
    }

    #[test]
    fn session_generation_stays_locked_after_windows_unlock() {
        let service = WindowsAppLock::new(Path::new("unused"));
        let profile = Profile {
            verifier: Some(Verifier {
                salt: [0; 16],
                sealed: Vec::new(),
            }),
            ..Profile::default()
        };
        assert!(service.status(&profile, Some(([0; 16], 0))).locked);
        service.hook_ready.store(true, Ordering::Release);
        assert!(!service.status(&profile, Some(([0; 16], 0))).locked);
        service.session_epoch.fetch_add(1, Ordering::AcqRel);
        assert!(service.status(&profile, Some(([0; 16], 0))).locked);
        assert!(!service.status(&profile, Some(([0; 16], 1))).locked);
    }

    #[test]
    fn reminder_privacy_follows_the_verifier() {
        assert!(!redact_reminders(Ok(Profile::default())));
        assert!(redact_reminders(Err(UNAVAILABLE)));
        assert!(redact_reminders(Ok(Profile {
            verifier: Some(Verifier { salt: [0; 16], sealed: Vec::new() }),
            ..Profile::default()
        })));
    }

    #[test]
    fn retry_wait_is_bounded_after_clock_rollback() {
        let now = 1000;
        let mut profile = Profile {
            retry_at: now + 30 * 24 * 60 * 60 + 300,
            ..Profile::default()
        };
        assert_eq!(profile.retry_wait(now), 300);
        assert_eq!(profile.retry_wait(now + 1), 299);
        assert_eq!(profile.retry_wait(now + 300), 0);
    }

    #[test]
    fn retry_delay_increases_and_stays_bounded() {
        assert_eq!(retry_delay(1), 2);
        assert_eq!(retry_delay(2), 4);
        assert_eq!(retry_delay(u32::MAX), 300);
    }
}
