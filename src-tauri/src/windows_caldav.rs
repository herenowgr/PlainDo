// SPDX-License-Identifier: MIT
use crate::windows_folder::atomic_write;
use reqwest::blocking::{Client, RequestBuilder};
use reqwest::{Method, Url, header, redirect};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::io::Read;
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use uuid::Uuid;
use windows::Win32::Foundation::LocalFree;
use windows::Win32::Security::Cryptography::{
    CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
};

type Result<T> = std::result::Result<T, String>;

#[derive(Clone, Deserialize, Serialize)]
struct Credentials {
    endpoint: String,
    username: String,
    password: String,
}

#[derive(Clone, Deserialize, Serialize)]
struct Account {
    id: String,
    revision: String,
    credentials: Credentials,
    settings: Value,
}

impl Account {
    fn public(&self) -> Value {
        json!({ "id": self.id, "revision": self.revision, "endpoint": self.credentials.endpoint,
            "username": self.credentials.username, "settings": self.settings })
    }
}

pub struct WindowsCalDav {
    preference: PathBuf,
    pending: Mutex<Option<(String, Credentials)>>,
    client: Client,
}

impl WindowsCalDav {
    pub fn new(path: &Path) -> Result<Self> {
        let client = Client::builder()
            .redirect(redirect::Policy::none())
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(25))
            .build()
            .map_err(message)?;
        Ok(Self {
            preference: path.join("calendar-accounts.bin"),
            pending: Mutex::new(None),
            client,
        })
    }

    fn accounts(&self) -> Result<Vec<Account>> {
        let encrypted = match std::fs::read(&self.preference) {
            Ok(data) => data,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(message(error)),
        };
        let raw = crypt(&encrypted, false)?;
        serde_json::from_slice(&raw)
            .map_err(|_| "The saved calendar accounts could not be opened.".into())
    }

    fn save(&self, accounts: &[Account]) -> Result<()> {
        let bytes = serde_json::to_vec(accounts).map_err(message)?;
        let encrypted = crypt(&bytes, true)?;
        std::fs::create_dir_all(self.preference.parent().expect("private data directory"))
            .map_err(message)?;
        atomic_write(&self.preference, &encrypted, true).map_err(message)
    }

    pub fn dispatch(&self, args: &Value) -> Result<Value> {
        let action = field(args, "action")?;
        let mut pending = self
            .pending
            .lock()
            .map_err(|_| "The calendar account is busy.")?;
        let accounts = self.accounts()?;
        let current = || -> Result<&Account> {
            let id = field(args, "id")?;
            let revision = field(args, "revision")?;
            accounts
                .iter()
                .find(|account| account.id == id && account.revision == revision)
                .ok_or_else(|| "The calendar account changed. Open it again.".into())
        };
        let credentials = || -> Result<Credentials> {
            if let Some(token) = args["candidate"].as_str() {
                return pending
                    .as_ref()
                    .filter(|(candidate, _)| candidate == token)
                    .map(|(_, account)| account.clone())
                    .ok_or_else(|| "Open the CalDAV connection again.".into());
            }
            Ok(current()?.credentials.clone())
        };
        match action {
            "list" => {
                Ok(json!({ "accounts": accounts.iter().map(Account::public).collect::<Vec<_>>() }))
            }
            "prepare" => {
                let username = field(args, "username")?.trim();
                let password = field(args, "password")?;
                if username.contains(':') || (username.is_empty() && !password.is_empty()) {
                    return Err("Enter a valid CalDAV username.".into());
                }
                let endpoint = endpoint(field(args, "url")?)?.to_string();
                let token = Uuid::new_v4().to_string();
                *pending = Some((
                    token.clone(),
                    Credentials {
                        endpoint: endpoint.clone(),
                        username: username.into(),
                        password: password.into(),
                    },
                ));
                Ok(json!({ "endpoint": endpoint, "candidate": token }))
            }
            "propfind" => {
                let account = credentials()?;
                drop(pending);
                let depth = match args["depth"].as_u64() {
                    Some(0) => "0",
                    Some(1) => "1",
                    _ => return Err("Invalid CalDAV depth.".into()),
                };
                let (_, builder) = self.request(&account, args, "PROPFIND")?;
                response(
                    xml_body(builder.header("Depth", depth), args)?,
                    false,
                    4 * 1024 * 1024,
                )
            }
            "event-request" => {
                let account = current()?.clone();
                drop(pending);
                self.event(&account, args)
            }
            "save" => {
                let id = if args["id"].is_string() {
                    current()?.id.clone()
                } else {
                    Uuid::new_v4().to_string()
                };
                let credentials = credentials()?;
                let settings: Value =
                    serde_json::from_str(field(args, "settings")?).map_err(message)?;
                let calendars = settings["calendars"]
                    .as_array()
                    .ok_or("Missing calendars.")?;
                let origin = endpoint(&credentials.endpoint)?;
                for calendar in calendars {
                    authorized(&origin, &endpoint(field(calendar, "url")?)?)?;
                }
                let saved = Account {
                    id,
                    revision: Uuid::new_v4().to_string(),
                    credentials,
                    settings,
                };
                let mut accounts = accounts;
                if let Some(existing) = accounts.iter_mut().find(|account| account.id == saved.id) {
                    *existing = saved.clone();
                } else {
                    accounts.push(saved.clone());
                }
                self.save(&accounts)?;
                if args["candidate"].is_string() {
                    *pending = None;
                }
                Ok(saved.public())
            }
            "cancel" => {
                if pending
                    .as_ref()
                    .is_some_and(|(token, _)| args["candidate"].as_str() == Some(token))
                {
                    *pending = None;
                }
                Ok(Value::Null)
            }
            "disconnect" => {
                let id = current()?.id.clone();
                self.save(
                    &accounts
                        .into_iter()
                        .filter(|account| account.id != id)
                        .collect::<Vec<_>>(),
                )?;
                Ok(Value::Null)
            }
            _ => Err("Unknown calendar operation.".into()),
        }
    }

    fn request(
        &self,
        credentials: &Credentials,
        args: &Value,
        method: &str,
    ) -> Result<(Url, RequestBuilder)> {
        let target = endpoint(field(args, "url")?)?;
        authorized(&endpoint(&credentials.endpoint)?, &target)?;
        let verb = Method::from_bytes(method.as_bytes()).map_err(message)?;
        let builder = self.client.request(verb, target.clone());
        let builder = if credentials.username.is_empty() {
            builder
        } else {
            builder.basic_auth(&credentials.username, Some(&credentials.password))
        };
        Ok((target, builder))
    }

    fn event(&self, account: &Account, args: &Value) -> Result<Value> {
        let calendar = endpoint(field(args, "calendar")?)?;
        let selected = account.settings["calendars"]
            .as_array()
            .and_then(|entries| {
                entries.iter().find(|entry| {
                    entry["url"]
                        .as_str()
                        .and_then(|url| endpoint(url).ok())
                        .as_ref()
                        == Some(&calendar)
                })
            })
            .ok_or("Choose a calendar of this account.")?;
        let method = field(args, "method")?;
        if !matches!(method, "PROPFIND" | "REPORT" | "GET" | "PUT" | "DELETE") {
            return Err("Unknown calendar event operation.".into());
        }
        let (target, mut request) = self.request(&account.credentials, args, method)?;
        authorized(&calendar, &target)?;
        if matches!(method, "PROPFIND" | "REPORT") {
            if calendar != target {
                return Err("Choose the calendar collection address.".into());
            }
            let report = method == "REPORT";
            request = match (report, args["reportDepth"].as_str()) {
                (true, Some("omit")) => request,
                (true, Some("0")) | (false, _) => request.header("Depth", "0"),
                (true, _) => request.header("Depth", "1"),
            };
            request = xml_body(request, args)?;
            return response(
                request,
                false,
                if report {
                    32 * 1024 * 1024
                } else {
                    4 * 1024 * 1024
                },
            );
        }
        let prefix = format!("{}/", calendar.path().trim_end_matches('/'));
        let resource = target
            .path()
            .strip_prefix(&prefix)
            .ok_or("The event is outside this calendar.")?
            .to_ascii_lowercase();
        if resource.is_empty()
            || resource.contains('/')
            || resource.contains("%2f")
            || resource.contains("%5c")
        {
            return Err("The event is outside this calendar.".into());
        }
        if method == "GET" {
            return response(request, true, 4 * 1024 * 1024);
        }
        if selected["access"] != "writable" || selected["mode"] == "read-only" {
            return Err("Choose a writable calendar.".into());
        }
        request = if method == "PUT" && args["create"] == true {
            request.header(header::IF_NONE_MATCH, "*")
        } else {
            request.header(header::IF_MATCH, strong_etag(field(args, "etag")?)?)
        };
        if method == "PUT" {
            request = request
                .header(header::CONTENT_TYPE, "text/calendar; charset=utf-8")
                .body(field(args, "body")?.to_owned());
        }
        response(request, false, 4 * 1024 * 1024)
    }
}

fn endpoint(value: &str) -> Result<Url> {
    let url = Url::parse(value.trim()).map_err(|_| "Enter a valid CalDAV URL.")?;
    let loopback = url.host_str().is_some_and(|host| {
        host.eq_ignore_ascii_case("localhost")
            || host
                .trim_matches(['[', ']'])
                .parse::<IpAddr>()
                .is_ok_and(|ip| ip.is_loopback())
    });
    if url.host_str().is_none()
        || !(url.scheme() == "https" || (url.scheme() == "http" && loopback))
    {
        return Err(
            "Use HTTPS for CalDAV. HTTP is available for a server on this computer.".into(),
        );
    }
    if !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("Enter the CalDAV URL without credentials, a query or a fragment.".into());
    }
    Ok(url)
}

fn authorized(origin: &Url, target: &Url) -> Result<()> {
    if origin.origin() != target.origin() {
        return Err("Use the final CalDAV URL supplied by your calendar provider.".into());
    }
    Ok(())
}

fn strong_etag(value: &str) -> Result<&str> {
    if value
        .strip_prefix('"')
        .and_then(|tag| tag.strip_suffix('"'))
        .is_some_and(|tag| {
            tag.bytes()
                .all(|byte| byte == b'!' || (b'#'..=b'~').contains(&byte))
        })
    {
        return Ok(value);
    }
    Err("Refresh the calendar before changing the event.".into())
}

fn field<'a>(args: &'a Value, key: &str) -> Result<&'a str> {
    args[key].as_str().ok_or_else(|| format!("Missing {key}."))
}

fn message(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn xml_body(request: RequestBuilder, args: &Value) -> Result<RequestBuilder> {
    Ok(request
        .header(header::CONTENT_TYPE, "application/xml; charset=utf-8")
        .body(field(args, "body")?.to_owned()))
}

fn response(request: RequestBuilder, get_event: bool, cap: u64) -> Result<Value> {
    let reply = request
        .send()
        .map_err(|error| message(error.without_url()))?;
    let status = reply.status().as_u16();
    let mut result = json!({ "status": status });
    for (name, header) in [
        ("location", header::LOCATION),
        ("etag", header::ETAG),
        ("retryAfter", header::RETRY_AFTER),
    ] {
        if let Some(value) = reply
            .headers()
            .get(header)
            .and_then(|value| value.to_str().ok())
        {
            result[name] = json!(value);
        }
    }
    if status == 207 || (get_event && status == 200) {
        let mut bytes = Vec::new();
        reply
            .take(cap + 1)
            .read_to_end(&mut bytes)
            .map_err(message)?;
        if bytes.len() as u64 > cap {
            return Err("The CalDAV server sent more data than PlainDo can read at once.".into());
        }
        result["text"] = json!(
            String::from_utf8(bytes)
                .map_err(|_| "The CalDAV server returned invalid UTF-8 data.")?
        );
    }
    Ok(result)
}

fn crypt(bytes: &[u8], protect: bool) -> Result<Vec<u8>> {
    crypt_with_entropy(bytes, protect, None)
}

pub(super) fn crypt_with_entropy(
    bytes: &[u8],
    protect: bool,
    entropy: Option<&[u8; 32]>,
) -> Result<Vec<u8>> {
    let size = u32::try_from(bytes.len()).map_err(message)?;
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
