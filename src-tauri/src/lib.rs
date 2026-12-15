// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
use plaindo_journal::Journal;
use serde_json::Value;
use std::sync::Arc;
use tauri::{Manager, State};

struct NativeJournal {
    preview: Arc<Journal>,
    webdav: Arc<Journal>,
    local: Arc<Journal>,
    storage: Arc<Journal>,
    caldav: Arc<Journal>,
    appearance: Arc<Journal>,
    review_positions: Arc<Journal>,
}

#[cfg(target_os = "android")]
struct CalDavHandle(tauri::plugin::PluginHandle<tauri::Wry>);

#[cfg(target_os = "android")]
struct AndroidCalendarHandle(tauri::plugin::PluginHandle<tauri::Wry>);

#[cfg(target_os = "android")]
struct ReminderHandle(tauri::plugin::PluginHandle<tauri::Wry>);

#[cfg(target_os = "android")]
struct AppearanceHandle(tauri::plugin::PluginHandle<tauri::Wry>);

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
            _ => Err("Invalid local collection scope.".into()),
        }
    }
}

#[tauri::command]
async fn read_local_journal(
    journal: State<'_, NativeJournal>,
    scope: String,
) -> Result<Option<Value>, String> {
    let journal = journal.select(&scope)?;
    tauri::async_runtime::spawn_blocking(move || journal.read())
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
) -> Result<Value, String> {
    let journal = journal.select(&scope)?;
    tauri::async_runtime::spawn_blocking(move || journal.commit(expected, next))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn set_system_bar_appearance(app: tauri::AppHandle, dark: bool) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        tauri::async_runtime::spawn_blocking(move || {
            app.state::<AppearanceHandle>()
                .0
                .run_mobile_plugin("setSystemBars", serde_json::json!({ "dark": dark }))
                .map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, dark);
        Ok(())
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
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, payload);
        Err(serde_json::json!({ "message": "CalDAV is available in the Android app." }))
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
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, payload);
        Err("Reminders are available in the Android app.".into())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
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
    builder
        .setup(|app| {
            let private_data = app.path().app_local_data_dir()?;
            app.manage(NativeJournal {
                preview: Arc::new(Journal::new(private_data.join("preview-journal"))),
                webdav: Arc::new(Journal::new(private_data.join("webdav-journal"))),
                local: Arc::new(Journal::new(private_data.join("local-folder-journal"))),
                storage: Arc::new(Journal::new(private_data.join("storage-mode-journal"))),
                caldav: Arc::new(Journal::new(private_data.join("caldav-journal"))),
                appearance: Arc::new(Journal::new(private_data.join("appearance-journal"))),
                review_positions: Arc::new(Journal::new(private_data.join("review-positions-journal"))),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            read_local_journal,
            commit_local_journal,
            set_system_bar_appearance,
            undo_notice_timeout,
            webdav_native,
            caldav_native,
            android_calendar_native,
            reminders_native
        ])
        .run(tauri::generate_context!())
        .expect("error while building tauri application");
}
