// SPDX-License-Identifier: MIT
use plaindo_journal::Journal;
use serde_json::Value;
use std::sync::Arc;
use tauri::{Manager, State};

#[cfg(desktop)]
mod app_install;
mod app_update;
#[cfg(windows)]
mod windows_app_lock;
#[cfg(windows)]
mod windows_backup;
#[cfg(windows)]
mod windows_caldav;
#[cfg(windows)]
mod windows_capture;
#[cfg(windows)]
mod windows_folder;
#[cfg(windows)]
mod windows_profile;
#[cfg(windows)]
mod windows_recorder;
#[cfg(windows)]
mod windows_reminders;
#[cfg(windows)]
mod windows_settings_file;
#[cfg(windows)]
mod windows_telegram;

struct NativeJournal {
    preview: Arc<Journal>,
    webdav: Arc<Journal>,
    local: Arc<Journal>,
    storage: Arc<Journal>,
    caldav: Arc<Journal>,
    appearance: Arc<Journal>,
    review_positions: Arc<Journal>,
    local_calendar: Arc<Journal>,
    project_calendar_links: Arc<Journal>,
}

#[cfg(target_os = "android")]
struct CalDavHandle(tauri::plugin::PluginHandle<tauri::Wry>);

#[cfg(target_os = "android")]
struct TelegramHandle(tauri::plugin::PluginHandle<tauri::Wry>);

#[cfg(target_os = "android")]
struct VoiceRecorderHandle(tauri::plugin::PluginHandle<tauri::Wry>);

#[cfg(target_os = "android")]
struct SettingsFileHandle(tauri::plugin::PluginHandle<tauri::Wry>);

#[cfg(target_os = "android")]
struct AndroidCalendarHandle(tauri::plugin::PluginHandle<tauri::Wry>);

#[cfg(target_os = "android")]
struct ReminderHandle(tauri::plugin::PluginHandle<tauri::Wry>);

#[cfg(target_os = "android")]
struct AppearanceHandle(tauri::plugin::PluginHandle<tauri::Wry>);

#[cfg(target_os = "android")]
struct AppLockHandle(tauri::plugin::PluginHandle<tauri::Wry>);

impl NativeJournal {
    fn select(&self, scope: &str) -> Result<Arc<Journal>, String> {
        match scope {
            "preview" => Ok(Arc::clone(&self.preview)),
            "webdav" => Ok(Arc::clone(&self.webdav)),
            "local" => Ok(Arc::clone(&self.local)),
            "storage" => Ok(Arc::clone(&self.storage)),
            "caldav" => Ok(Arc::clone(&self.caldav)),
            "appearance" => Ok(Arc::clone(&self.appearance)),
            "review-positions" => Ok(Arc::clone(&self.review_positions)),
            "local-calendar" => Ok(Arc::clone(&self.local_calendar)),
            "project-calendar-links" => Ok(Arc::clone(&self.project_calendar_links)),
            _ => Err("Invalid local collection scope.".into()),
        }
    }
}

#[tauri::command]
async fn read_local_journal(
    journal: State<'_, NativeJournal>,
    scope: String,
    known_stamp: Option<String>,
) -> Result<Option<Value>, String> {
    let journal = journal.select(&scope)?;
    tauri::async_runtime::spawn_blocking(move || match known_stamp {
        Some(stamp) => journal.read_conditionally(&stamp).map(Some),
        None => journal.read(),
    })
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn commit_local_journal(
    journal: State<'_, NativeJournal>,
    scope: String,
    expected: Option<u64>,
    next: Value,
    omit_saved_current: Option<bool>,
) -> Result<Value, String> {
    let journal = journal.select(&scope)?;
    tauri::async_runtime::spawn_blocking(move || {
        if omit_saved_current == Some(true) {
            journal.commit_without_saved_snapshot(expected, next)
        } else {
            journal.commit(expected, next)
        }
    })
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())
}

/// Returns whether Android asks for high contrast. Windows reports it to the page itself.
#[tauri::command]
async fn set_system_bar_appearance(app: tauri::AppHandle, dark: bool) -> Result<bool, String> {
    #[cfg(target_os = "android")]
    {
        let result: Value = tauri::async_runtime::spawn_blocking(move || {
            app.state::<AppearanceHandle>()
                .0
                .run_mobile_plugin::<Value>("setSystemBars", serde_json::json!({ "dark": dark }))
                .map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())??;
        Ok(result.get("highContrast").and_then(Value::as_bool).unwrap_or(false))
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, dark);
        Ok(false)
    }
}

// DS-UNDO-01: how long the Undo notice stays, after Android's accessibility timeout and TalkBack.
#[tauri::command]
async fn undo_notice_timeout(app: tauri::AppHandle, base: u64, talk_back_minimum: u64) -> Result<u64, String> {
    #[cfg(target_os = "android")]
    {
        let result: Value = tauri::async_runtime::spawn_blocking(move || {
            app.state::<AppearanceHandle>()
                .0
                .run_mobile_plugin::<Value>(
                    "noticeTimeout",
                    serde_json::json!({ "base": base, "talkBackMinimum": talk_back_minimum }),
                )
                .map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())??;
        Ok(result.get("timeout").and_then(Value::as_u64).unwrap_or(base))
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, talk_back_minimum);
        Ok(base)
    }
}

#[tauri::command]
async fn webdav_native(app: tauri::AppHandle, payload: Value) -> Result<Value, Value> {
    #[cfg(target_os = "android")]
    {
        return tauri::async_runtime::spawn_blocking(move || {
            let handle = app.state::<tauri::plugin::PluginHandle<tauri::Wry>>();
            handle
                .run_mobile_plugin("dispatch", payload)
                .map_err(|error| serde_json::json!({ "message": error.to_string() }))
        })
        .await
        .map_err(|error| serde_json::json!({ "message": error.to_string() }))?;
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, payload);
        Err(serde_json::json!({ "message": "WebDAV is available in the Android app." }))
    }
}

#[tauri::command]
async fn caldav_native(app: tauri::AppHandle, payload: Value) -> Result<Value, Value> {
    #[cfg(target_os = "android")]
    {
        return tauri::async_runtime::spawn_blocking(move || {
            app.state::<CalDavHandle>()
                .0
                .run_mobile_plugin("dispatch", payload)
                .map_err(|error| serde_json::json!({ "message": error.to_string() }))
        })
        .await
        .map_err(|error| serde_json::json!({ "message": error.to_string() }))?;
    }
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || {
            app.state::<windows_caldav::WindowsCalDav>().dispatch(&payload)
                .map_err(|error| serde_json::json!({ "message": error }))
        }).await.map_err(|error| serde_json::json!({ "message": error.to_string() }))?
    }
    #[cfg(not(any(windows, target_os = "android")))]
    {
        let _ = (app, payload);
        Err(serde_json::json!({ "message": "CalDAV is unavailable on this platform." }))
    }
}

#[tauri::command]
async fn telegram_native(app: tauri::AppHandle, payload: Value) -> Result<Value, String> {
    #[cfg(target_os = "android")]
    {
        return tauri::async_runtime::spawn_blocking(move || {
            app.state::<TelegramHandle>().0.run_mobile_plugin("dispatch", payload).map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?;
    }
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || {
            app.state::<windows_telegram::WindowsTelegram>()
                .dispatch(&app.state::<windows_folder::WindowsFolder>(), &payload)
        })
        .await
        .map_err(|error| error.to_string())?
    }
    #[cfg(not(any(windows, target_os = "android")))]
    {
        let _ = (app, payload);
        Err("Telegram is unavailable on this platform.".into())
    }
}

#[tauri::command]
async fn voice_recorder_native(app: tauri::AppHandle, payload: Value) -> Result<Value, String> {
    #[cfg(target_os = "android")]
    {
        return tauri::async_runtime::spawn_blocking(move || {
            app.state::<VoiceRecorderHandle>().0.run_mobile_plugin("dispatch", payload).map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?;
    }
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || {
            app.state::<windows_recorder::WindowsRecorder>()
                .dispatch(&app.state::<windows_folder::WindowsFolder>(), &payload)
                .map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?
    }
    #[cfg(not(any(windows, target_os = "android")))]
    {
        let _ = (app, payload);
        Err("Voice recording is unavailable on this platform.".into())
    }
}

#[tauri::command]
async fn settings_file_native(app: tauri::AppHandle, payload: Value) -> Result<Value, String> {
    #[cfg(target_os = "android")]
    {
        return tauri::async_runtime::spawn_blocking(move || {
            app.state::<SettingsFileHandle>().0.run_mobile_plugin("dispatch", payload).map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?;
    }
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || {
            windows_settings_file::dispatch(&app, &payload).map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?
    }
    #[cfg(not(any(windows, target_os = "android")))]
    {
        let _ = (app, payload);
        Err("Settings files are unavailable on this platform.".into())
    }
}

#[tauri::command]
async fn android_calendar_native(app: tauri::AppHandle, payload: Value) -> Result<Value, String> {
    #[cfg(target_os = "android")]
    {
        return tauri::async_runtime::spawn_blocking(move || {
            app.state::<AndroidCalendarHandle>().0.run_mobile_plugin("dispatch", payload).map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?;
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, payload);
        Err("Android calendars are available in the Android app.".into())
    }
}

#[tauri::command]
async fn reminders_native(app: tauri::AppHandle, payload: Value) -> Result<Value, String> {
    #[cfg(target_os = "android")]
    {
        return tauri::async_runtime::spawn_blocking(move || {
            app.state::<ReminderHandle>().0.run_mobile_plugin("dispatch", payload).map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?;
    }
    #[cfg(windows)]
    {
        return windows_reminders::dispatch(app, payload).await;
    }
    #[cfg(not(any(windows, target_os = "android")))]
    {
        let _ = (app, payload);
        Err("Reminders are available in the Android app.".into())
    }
}

#[tauri::command]
async fn app_lock_native(app: tauri::AppHandle, payload: Value) -> Result<Value, Value> {
    #[cfg(target_os = "android")]
    {
        return tauri::async_runtime::spawn_blocking(move || {
            app.state::<AppLockHandle>()
                .0
                .run_mobile_plugin("dispatch", payload)
                .map_err(|error| Value::String(error.to_string()))
        })
        .await
        .map_err(|error| Value::String(error.to_string()))?;
    }
    #[cfg(windows)]
    {
        return windows_app_lock::dispatch(app, payload).await;
    }
    #[cfg(not(any(windows, target_os = "android")))]
    {
        let _ = (app, payload);
        Ok(serde_json::json!({"supported": false, "enabled": false, "locked": false}))
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(windows)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _| {
        let target = app.clone();
        let _ = app.run_on_main_thread(move || match args.as_slice() {
            [_] => windows_reminders::activate(&target, None),
            [_, uri] => windows_reminders::activate(&target, Some(uri)),
            _ => (),
        });
    }));
    #[cfg(target_os = "android")]
    let builder = builder.plugin(
        tauri::plugin::Builder::<tauri::Wry, ()>::new("plaindo-webdav")
            .setup(|app, api| {
                app.manage(api.register_android_plugin("com.gtdtxt.app", "WebDavPlugin")?);
                Ok(())
            })
            .build(),
    );
    #[cfg(target_os = "android")]
    let builder = builder.plugin(
        tauri::plugin::Builder::<tauri::Wry, ()>::new("plaindo-caldav")
            .setup(|app, api| {
                app.manage(CalDavHandle(api.register_android_plugin("com.gtdtxt.app", "CalDavPlugin")?));
                Ok(())
            })
            .build(),
    );
    #[cfg(target_os = "android")]
    let builder = builder.plugin(
        tauri::plugin::Builder::<tauri::Wry, ()>::new("plaindo-telegram")
            .setup(|app, api| {
                app.manage(TelegramHandle(api.register_android_plugin("com.gtdtxt.app", "TelegramPlugin")?));
                Ok(())
            })
            .build(),
    );
    #[cfg(target_os = "android")]
    let builder = builder.plugin(
        tauri::plugin::Builder::<tauri::Wry, ()>::new("plaindo-voice-recorder")
            .setup(|app, api| {
                app.manage(VoiceRecorderHandle(api.register_android_plugin("com.gtdtxt.app", "VoiceRecorderPlugin")?));
                Ok(())
            })
            .build(),
    );
    #[cfg(target_os = "android")]
    let builder = builder.plugin(
        tauri::plugin::Builder::<tauri::Wry, ()>::new("plaindo-settings-file")
            .setup(|app, api| {
                app.manage(SettingsFileHandle(api.register_android_plugin("com.gtdtxt.app", "SettingsFilePlugin")?));
                Ok(())
            })
            .build(),
    );
    #[cfg(target_os = "android")]
    let builder = builder.plugin(
        tauri::plugin::Builder::<tauri::Wry, ()>::new("plaindo-android-calendar")
            .setup(|app, api| {
                app.manage(AndroidCalendarHandle(api.register_android_plugin("com.gtdtxt.app", "AndroidCalendarPlugin")?));
                Ok(())
            })
            .build(),
    );
    #[cfg(target_os = "android")]
    let builder = builder.plugin(
        tauri::plugin::Builder::<tauri::Wry, ()>::new("plaindo-reminders")
            .setup(|app, api| {
                app.manage(ReminderHandle(api.register_android_plugin("com.gtdtxt.app", "ReminderPlugin")?));
                Ok(())
            })
            .build(),
    );
    #[cfg(target_os = "android")]
    let builder = builder.plugin(
        tauri::plugin::Builder::<tauri::Wry, ()>::new("plaindo-appearance")
            .setup(|app, api| {
                app.manage(AppearanceHandle(api.register_android_plugin("com.gtdtxt.app", "AppearancePlugin")?));
                Ok(())
            })
            .build(),
    );
    #[cfg(target_os = "android")]
    let builder = builder.plugin(
        tauri::plugin::Builder::<tauri::Wry, ()>::new("plaindo-app-lock")
            .setup(|app, api| {
                app.manage(AppLockHandle(api.register_android_plugin("com.gtdtxt.app", "AppLockPlugin")?));
                Ok(())
            })
            .build(),
    );
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(app_install::ReadyUpdate::default());
    builder
        .setup(|app| {
            let private_data = app.path().app_local_data_dir()?;
            #[cfg(windows)]
            let private_data = {
                let profile = windows_profile::WindowsProfile::select(&private_data)?;
                let data = profile.data.clone();
                app.manage(profile);
                data
            };
            #[cfg(windows)]
            app.manage(windows_folder::WindowsFolder::new(&private_data));
            #[cfg(windows)]
            app.manage(windows_backup::WindowsBackup::new(&private_data));
            #[cfg(windows)]
            app.manage(windows_caldav::WindowsCalDav::new(&private_data).map_err(std::io::Error::other)?);
            #[cfg(windows)]
            app.manage(windows_telegram::WindowsTelegram::new(&private_data).map_err(std::io::Error::other)?);
            #[cfg(windows)]
            app.manage(windows_recorder::WindowsRecorder::new(&private_data));
            #[cfg(windows)]
            app.manage(windows_capture::CaptureShortcut::default());
            #[cfg(windows)]
            app.manage(windows_app_lock::WindowsAppLock::new(&private_data));
            #[cfg(windows)]
            app.manage(windows_reminders::WindowsReminders::new(&private_data, &app.config().identifier));
            app.manage(NativeJournal {
                preview: Arc::new(Journal::new(private_data.join("preview-journal"))),
                webdav: Arc::new(Journal::new(private_data.join("webdav-journal"))),
                local: Arc::new(Journal::new(private_data.join("local-folder-journal"))),
                storage: Arc::new(Journal::new(private_data.join("storage-mode-journal"))),
                caldav: Arc::new(Journal::new(private_data.join("caldav-journal"))),
                appearance: Arc::new(Journal::new(private_data.join("appearance-journal"))),
                review_positions: Arc::new(Journal::new(private_data.join("review-positions-journal"))),
                local_calendar: Arc::new(Journal::new(private_data.join("local-calendar-journal"))),
                project_calendar_links: Arc::new(Journal::new(private_data.join("project-calendar-links-journal"))),
            });
            #[cfg(windows)]
            {
                let config = app.config().app.windows.iter().find(|window| window.label == "main")
                    .ok_or_else(|| std::io::Error::other("Missing the PlainDo window configuration."))?;
                // PlainDo asks for the microphone only when a recording starts. Windows has its own switch for it.
                let builder = tauri::WebviewWindowBuilder::from_config(app, config)?.on_permission_request(|_, kind| {
                    use tauri::webview::{PermissionKind, PermissionResponse};
                    if kind == PermissionKind::Microphone { PermissionResponse::Allow } else { PermissionResponse::Default }
                });
                let builder = match app.state::<windows_profile::WindowsProfile>().webview_data.clone() {
                    Some(directory) => builder.data_directory(directory),
                    None => builder,
                };
                builder.build()?;
            }
            #[cfg(windows)]
            windows_capture::start(app.handle().clone());
            #[cfg(windows)]
            windows_backup::start(app.handle().clone());
            #[cfg(windows)]
            windows_reminders::start(app.handle().clone());
            #[cfg(windows)]
            let _ = windows_app_lock::install_session_hook(app.handle());
            #[cfg(windows)]
            {
                let mut args = std::env::args_os().skip(1);
                if let (Some(uri), None) = (args.next(), args.next()) {
                    if let Some(uri) = uri.to_str() {
                        windows_reminders::activate(app.handle(), Some(uri));
                    }
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            read_local_journal,
            commit_local_journal,
            set_system_bar_appearance,
            undo_notice_timeout,
            webdav_native,
            caldav_native,
            telegram_native,
            voice_recorder_native,
            settings_file_native,
            android_calendar_native,
            reminders_native,
            app_lock_native,
            app_update::check_app_update,
            #[cfg(desktop)]
            app_install::can_install_update,
            #[cfg(desktop)]
            app_install::download_update,
            #[cfg(desktop)]
            app_install::install_update,
            #[cfg(windows)]
            windows_folder::windows_folder_native,
            #[cfg(windows)]
            windows_backup::windows_backup_native,
            #[cfg(windows)]
            windows_capture::capture_shortcut_status,
            #[cfg(windows)]
            windows_capture::set_capture_shortcut,
            #[cfg(windows)]
            windows_capture::open_quick_capture,
            #[cfg(windows)]
            windows_capture::close_quick_capture,
            #[cfg(windows)]
            windows_capture::fit_quick_capture,
            #[cfg(windows)]
            windows_reminders::take_windows_reminder_activation
        ])
        .run(tauri::generate_context!())
        .expect("error while building tauri application");
}
