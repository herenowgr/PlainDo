// SPDX-License-Identifier: MIT
//! Telegram Bot API requests for the user's own bot. Telegram puts the token inside the address, so
//! addresses never leave this file: errors are reported without them.
use crate::windows_secrets::crypt_with_entropy;
use crate::desktop_folder::{DesktopFolder, atomic_write, stage_reader};
use reqwest::blocking::Client;
use reqwest::{header, redirect};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

type Result<T> = std::result::Result<T, String>;

const API: &str = "https://api.telegram.org";
const ENTROPY: &[u8; 32] = b"plaindo.telegram.connection.v1..";
const REPLY_LIMIT: u64 = 8 * 1024 * 1024;
/// The Bot API does not let a bot download more.
const DOWNLOAD_LIMIT: u64 = 20 * 1024 * 1024;

#[derive(Clone, Deserialize, Serialize)]
struct Connection {
    token: String,
    bot: u64,
    username: String,
    owner: u64,
}

#[derive(Deserialize, Serialize)]
struct PendingBot {
    token: String,
    bot: u64,
    username: String,
    code: String,
}

#[derive(Deserialize, Serialize)]
struct Setup {
    id: String,
    pending: Option<PendingBot>,
}

impl Setup {
    fn public(&self) -> Value {
        self.pending.as_ref().map_or_else(
            || json!({ "id": self.id }),
            |bot| json!({ "id": self.id, "bot": bot.bot, "username": bot.username, "code": bot.code }),
        )
    }
}

#[derive(Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct TelegramPreferences {
    connection: Option<Connection>,
    setup: Option<Setup>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum SavedTelegram {
    Legacy(Connection),
    Preferences(TelegramPreferences),
}

pub struct WindowsTelegram {
    preference: PathBuf,
    candidate: Mutex<Option<String>>,
    api: String,
    client: Client,
}

impl WindowsTelegram {
    pub fn new(private_data: &Path) -> Result<Self> {
        Self::with_api(private_data, api())
    }

    fn with_api(private_data: &Path, api: String) -> Result<Self> {
        let client = Client::builder()
            .redirect(redirect::Policy::none())
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(120))
            .build()
            .map_err(|error| error.without_url().to_string())?;
        Ok(Self {
            preference: private_data.join("telegram-connection.bin"),
            candidate: Mutex::new(None),
            api,
            client,
        })
    }

    fn preferences(&self) -> Result<TelegramPreferences> {
        let encrypted = match std::fs::read(&self.preference) {
            Ok(data) => data,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(TelegramPreferences::default());
            }
            Err(error) => return Err(error.to_string()),
        };
        crypt_with_entropy(&encrypted, false, Some(ENTROPY))
            .ok()
            .and_then(|raw| serde_json::from_slice(&raw).ok())
            .map(|saved| match saved {
                SavedTelegram::Legacy(connection) => TelegramPreferences {
                    connection: Some(connection),
                    setup: None,
                },
                SavedTelegram::Preferences(preferences) => preferences,
            })
            .ok_or_else(|| {
                "The saved Telegram connection could not be opened. Connect the bot again.".into()
            })
    }

    fn save_preferences(&self, preferences: &TelegramPreferences) -> Result<()> {
        let raw = match (&preferences.connection, &preferences.setup) {
            (Some(connection), None) => serde_json::to_vec(connection),
            (None, None) => {
                return match std::fs::remove_file(&self.preference) {
                    Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
                        Err(error.to_string())
                    }
                    _ => Ok(()),
                };
            }
            _ => serde_json::to_vec(preferences),
        }
        .map_err(|error| error.to_string())?;
        let encrypted = crypt_with_entropy(&raw, true, Some(ENTROPY))?;
        std::fs::create_dir_all(self.preference.parent().expect("private data directory"))
            .map_err(|error| error.to_string())?;
        atomic_write(&self.preference, &encrypted, true).map_err(|error| error.to_string())
    }

    fn saved(&self) -> Result<Option<Connection>> {
        Ok(self.preferences()?.connection)
    }

    fn token(&self, args: &Value) -> Result<String> {
        if args["candidate"] == true {
            let candidate = self.candidate()?;
            let setup = current_setup(self.preferences()?.setup, args)?;
            return setup
                .pending
                .map(|bot| bot.token)
                .or_else(|| candidate.clone())
                .ok_or_else(|| "Enter the bot token again.".into());
        }
        let connection = self.saved()?.ok_or("Connect a Telegram bot first.")?;
        // A request for a bot that was replaced meanwhile must not use the new bot's token.
        if args["bot"].as_u64() != Some(connection.bot) {
            return Err("The Telegram connection changed. Try again.".into());
        }
        Ok(connection.token)
    }

    fn candidate(&self) -> Result<std::sync::MutexGuard<'_, Option<String>>> {
        self.candidate
            .lock()
            .map_err(|_| "The Telegram connection is busy.".into())
    }

    pub fn dispatch(&self, folder: &DesktopFolder, args: &Value) -> Result<Value> {
        match field(args, "action")? {
            "account" => Ok(self.saved()?.map_or_else(
                || json!({}),
                |saved| json!({ "bot": saved.bot, "username": saved.username, "owner": saved.owner }),
            )),
            "setup" => Ok(self.preferences()?.setup.map_or(Value::Null, |setup| setup.public())),
            "begin" => {
                let _guard = self.candidate()?;
                let mut preferences = self.preferences()?;
                if let Some(setup) = &preferences.setup {
                    return Ok(setup.public());
                }
                let setup = Setup { id: field(args, "id")?.into(), pending: None };
                let result = setup.public();
                preferences.setup = Some(setup);
                self.save_preferences(&preferences)?;
                Ok(result)
            }
            "prepare" => {
                let token = field(args, "token")?.trim();
                if !valid_token(token) {
                    return Err(
                        "This does not look like a bot token. Copy it again from @BotFather."
                            .into(),
                    );
                }
                let mut candidate = self.candidate()?;
                let setup = current_setup(self.preferences()?.setup, args)?;
                if setup.pending.is_some() {
                    return Err("This Telegram setup is already waiting for Start.".into());
                }
                *candidate = Some(token.into());
                Ok(json!({}))
            }
            "stage" => {
                let mut candidate = self.candidate()?;
                let mut preferences = self.preferences()?;
                let mut setup = current_setup(preferences.setup.take(), args)?;
                if setup.pending.is_some() {
                    return Ok(setup.public());
                }
                setup.pending = Some(PendingBot {
                    token: candidate.clone().ok_or("Enter the bot token again.")?,
                    bot: args["bot"].as_u64().ok_or("Missing bot.")?,
                    username: field(args, "username")?.into(),
                    code: field(args, "code")?.into(),
                });
                let result = setup.public();
                preferences.setup = Some(setup);
                self.save_preferences(&preferences)?;
                *candidate = None;
                Ok(result)
            }
            "cancel" => {
                let mut candidate = self.candidate()?;
                let mut preferences = self.preferences()?;
                current_setup(preferences.setup.take(), args)?;
                self.save_preferences(&preferences)?;
                *candidate = None;
                Ok(json!({}))
            }
            "save" => {
                let mut candidate = self.candidate()?;
                let mut preferences = self.preferences()?;
                let setup = current_setup(preferences.setup.take(), args)?;
                let bot = setup.pending.ok_or("Check the bot token first.")?;
                preferences.connection = Some(Connection {
                    token: bot.token,
                    bot: bot.bot,
                    username: bot.username,
                    owner: args["owner"].as_u64().ok_or("Missing owner.")?,
                });
                self.save_preferences(&preferences)?;
                *candidate = None;
                Ok(json!({}))
            }
            "disconnect" => {
                let mut candidate = self.candidate()?;
                self.save_preferences(&TelegramPreferences::default())?;
                *candidate = None;
                Ok(json!({}))
            }
            "call" => {
                let method = field(args, "method")?;
                if !matches!(method, "getMe" | "getWebhookInfo" | "getUpdates") {
                    return Err("Unknown Telegram request.".into());
                }
                self.call(
                    &self.token(args)?,
                    method,
                    args["body"].as_str().unwrap_or("{}"),
                )
            }
            "download" => self.download(folder, args),
            _ => Err("Unknown Telegram operation.".into()),
        }
    }

    fn call(&self, token: &str, method: &str, body: &str) -> Result<Value> {
        let request = self
            .client
            .post(format!("{}/bot{token}/{method}", self.api))
            .timeout(Duration::from_secs(25))
            .header(header::CONTENT_TYPE, "application/json")
            .body(body.to_owned());
        let Ok(reply) = request.send() else {
            return Ok(json!({ "status": 0 }));
        };
        let status = reply.status().as_u16();
        let mut bytes = Vec::new();
        if reply.take(REPLY_LIMIT + 1).read_to_end(&mut bytes).is_err() {
            return Ok(json!({ "status": 0 }));
        }
        if bytes.len() as u64 > REPLY_LIMIT {
            return Err("Telegram sent more data than PlainDo can read at once.".into());
        }
        Ok(json!({ "status": status, "text": String::from_utf8_lossy(&bytes) }))
    }

    fn download(&self, folder: &DesktopFolder, args: &Value) -> Result<Value> {
        let token = self.token(args)?;
        let body = json!({ "file_id": field(args, "file")? }).to_string();
        let reply = self.call(&token, "getFile", &body)?;
        if reply["status"] != 200 {
            return Ok(reply);
        }
        let result: Value =
            serde_json::from_str(reply["text"].as_str().unwrap_or_default()).unwrap_or_default();
        let path = result["result"]["file_path"].as_str().unwrap_or_default();
        if !valid_file_path(path) {
            return Ok(json!({ "status": 400 }));
        }
        let Ok(reply) = self
            .client
            .get(format!("{}/file/bot{token}/{path}", self.api))
            .send()
        else {
            return Ok(json!({ "status": 0 }));
        };
        match reply.status().as_u16() {
            200 => (),
            404 => return Ok(json!({ "status": 400 })),
            status => return Ok(json!({ "status": status })),
        }
        match stage_reader(folder, field(args, "id")?, reply, DOWNLOAD_LIMIT) {
            Ok(true) => Ok(json!({ "status": 200 })),
            Ok(false) => Ok(json!({ "status": 400 })),
            // The body stopped arriving. Anything else is a problem on this computer.
            Err(error)
                if error
                    .get_ref()
                    .is_some_and(|inner| inner.is::<reqwest::Error>()) =>
            {
                Ok(json!({ "status": 0 }))
            }
            Err(error) if error.kind() == std::io::ErrorKind::StorageFull => {
                Err("There is not enough space on this computer to save the file.".into())
            }
            Err(error) => Err(format!(
                "The file could not be saved on this computer: {}",
                error.kind()
            )),
        }
    }
}

/// Debug builds can use a fake server on this computer. Release builds always use Telegram.
fn api() -> String {
    #[cfg(debug_assertions)]
    if let Some(url) = std::env::var("PLAINDO_TELEGRAM_TEST_API")
        .ok()
        .filter(|url| url.starts_with("http://127.0.0.1:"))
    {
        return url;
    }
    API.into()
}

fn current_setup(setup: Option<Setup>, args: &Value) -> Result<Setup> {
    setup
        .filter(|setup| args["id"].as_str() == Some(setup.id.as_str()))
        .ok_or_else(|| "The Telegram setup changed. Try again.".into())
}

fn valid_token(token: &str) -> bool {
    token.split_once(':').is_some_and(|(bot, secret)| {
        (1..=20).contains(&bot.len())
            && bot.bytes().all(|byte| byte.is_ascii_digit())
            && (20..=128).contains(&secret.len())
            && secret
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
    })
}

fn valid_file_path(path: &str) -> bool {
    path.split('/').all(|part| {
        !matches!(part, "" | "." | "..")
            && part
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"_-.".contains(&byte))
    })
}

fn field<'a>(args: &'a Value, key: &str) -> Result<&'a str> {
    args[key].as_str().ok_or_else(|| format!("Missing {key}."))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::net::TcpListener;
    use uuid::Uuid;

    const TOKEN: &str = "110201543:synthetic-token-value-0001";

    fn server(replies: Vec<&'static [u8]>) -> (String, std::thread::JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let worker = std::thread::spawn(move || {
            replies
                .into_iter()
                .map(|body| {
                    let (mut stream, _) = listener.accept().unwrap();
                    let mut request = String::new();
                    let mut byte = [0];
                    while !request.ends_with("\r\n\r\n") && stream.read(&mut byte).unwrap() == 1 {
                        request.push(byte[0].into());
                    }
                    let length = request
                        .lines()
                        .find_map(|line| {
                            line.to_ascii_lowercase()
                                .strip_prefix("content-length: ")?
                                .parse()
                                .ok()
                        })
                        .unwrap_or(0);
                    stream.read_exact(&mut vec![0; length]).unwrap();
                    write!(
                        stream,
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        body.len()
                    )
                    .unwrap();
                    stream.write_all(body).unwrap();
                    request.lines().next().unwrap().to_owned()
                })
                .collect()
        });
        (address, worker)
    }

    #[test]
    fn the_token_is_encrypted_and_media_reaches_private_storage_unchanged() {
        let root = std::env::temp_dir().join(format!("plaindo-telegram-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let folder = DesktopFolder::new(&root);
        let media: [(&str, &[u8], &[u8]); 3] = [
            (
                "voice/file_1.oga",
                br#"{"ok":true,"result":{"file_path":"voice/file_1.oga"}}"#,
                b"OggS",
            ),
            (
                "documents/file_2.pdf",
                br#"{"ok":true,"result":{"file_path":"documents/file_2.pdf"}}"#,
                b"%PDF-1.7\n%\xff\xfe\n%%EOF\n",
            ),
            (
                "videos/file_3.mp4",
                br#"{"ok":true,"result":{"file_path":"videos/file_3.mp4"}}"#,
                b"\x00\x00\x00\x10ftypmp42\x00\x00\x00\x00",
            ),
        ];
        let mut replies: Vec<&[u8]> = media
            .iter()
            .flat_map(|(_, metadata, body)| [*metadata, *body])
            .collect();
        replies.push(br#"{"ok":true,"result":{"file_path":"../secret"}}"#);
        let (api, worker) = server(replies);
        let telegram = WindowsTelegram::with_api(&root, api.clone()).unwrap();
        let run = |value: Value| telegram.dispatch(&folder, &value);
        run(json!({ "action": "begin", "id": "setup" })).unwrap();
        assert!(run(json!({ "action": "prepare", "id": "setup", "token": "abc" })).is_err());
        run(json!({ "action": "prepare", "id": "setup", "token": TOKEN })).unwrap();
        let staged = run(json!({ "action": "stage", "id": "setup", "bot": 110201543, "username": "b", "code": "challenge" })).unwrap();
        let stored = std::fs::read(root.join("telegram-connection.bin")).unwrap();
        assert!(!String::from_utf8_lossy(&stored).contains("synthetic"));
        let telegram = WindowsTelegram::with_api(&root, api).unwrap();
        let run = |value: Value| telegram.dispatch(&folder, &value);
        assert_eq!(run(json!({ "action": "setup" })).unwrap(), staged);
        assert!(!staged.to_string().contains("synthetic"));
        assert!(run(json!({ "action": "cancel", "id": "old" })).is_err());
        run(json!({ "action": "save", "id": "setup", "owner": 7 })).unwrap();
        assert_eq!(run(json!({ "action": "setup" })).unwrap(), Value::Null);
        let account = run(json!({ "action": "account" })).unwrap();
        assert_eq!(account["owner"], 7);
        assert!(!account.to_string().contains("synthetic"));
        run(json!({ "action": "begin", "id": "replacement" })).unwrap();
        assert_eq!(
            run(json!({ "action": "setup" })).unwrap(),
            json!({ "id": "replacement" }),
        );
        assert!(run(json!({ "action": "save", "id": "setup", "owner": 9 })).is_err());
        run(json!({ "action": "cancel", "id": "replacement" })).unwrap();
        assert_eq!(run(json!({ "action": "account" })).unwrap(), account);

        for (_, _, body) in media {
            let id = Uuid::new_v4().to_string();
            let download = json!({ "action": "download", "bot": 110201543, "file": "f", "id": id });
            assert_eq!(run(download).unwrap()["status"], 200);
            assert_eq!(
                std::fs::read(root.join("staged-files").join(&id)).unwrap(),
                body
            );
        }
        let download = json!({ "action": "download", "bot": 110201543, "file": "f", "id": Uuid::new_v4().to_string() });
        assert_eq!(run(download.clone()).unwrap()["status"], 400);
        let requests = worker.join().unwrap();
        for (index, (path, _, _)) in media.iter().enumerate() {
            assert_eq!(
                requests[index * 2 + 1],
                format!("GET /file/bot{TOKEN}/{path} HTTP/1.1")
            );
        }
        // The server is gone: the answer has no address and no token.
        assert_eq!(run(download).unwrap(), json!({ "status": 0 }));
        run(json!({ "action": "disconnect" })).unwrap();
        assert_eq!(run(json!({ "action": "account" })).unwrap(), json!({}));
        std::fs::remove_dir_all(root).unwrap();
    }
}
