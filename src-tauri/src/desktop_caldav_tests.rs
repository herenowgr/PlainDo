// SPDX-License-Identifier: MIT
use super::*;

fn prepare(dav: &DesktopCalDav, username: &str, password: &str) -> Result<Value> {
    dav.dispatch(&json!({
        "action":"prepare","url":"https://dav.example.org/work/",
        "username":username, "password":password
    }))
}

fn save_request(candidate: &Value) -> Value {
    json!({
        "action":"save", "candidate":candidate["candidate"],
        "settings":json!({"calendars":[{"url":"https://dav.example.org/work/"}]}).to_string()
    })
}

fn disconnect(dav: &DesktopCalDav, account: &Value) -> Result<Value> {
    dav.dispatch(&json!({
        "action":"disconnect", "id":account["id"], "revision":account["revision"]
    }))
}

#[test]
fn only_https_or_loopback_and_cancelled_candidates_cannot_be_saved() -> Result<()> {
    for denied in [
        "http://dav.example.org/",
        "https://fixture@dav.example.org/",
        "https://dav.example.org/?token=test",
        "https://dav.example.org/#test",
    ] {
        assert!(endpoint(denied).is_err());
    }
    let dav = DesktopCalDav::new(&std::env::temp_dir().join(Uuid::new_v4().to_string()))?;
    let candidate = prepare(&dav, "fixture", "temporary")?;
    dav.dispatch(&json!({"action":"cancel","candidate":candidate["candidate"]}))?;
    assert!(dav.dispatch(&save_request(&candidate)).is_err());
    assert!(!dav.preference.exists());
    Ok(())
}

#[test]
#[ignore = "requires Python 3 and OpenSSL for an isolated loopback TLS server"]
fn isolated_https() -> Result<()> {
    use std::io::{BufRead, BufReader};
    use std::process::{Command, Stdio};

    let mut server = Command::new(if cfg!(windows) { "python" } else { "python3" })
        .args(["-I", "../tests/desktop-caldav-https.py"])
        .stdout(Stdio::piped())
        .spawn()
        .map_err(message)?;
    let mut fixture = String::new();
    BufReader::new(server.stdout.take().unwrap())
        .read_line(&mut fixture)
        .map_err(message)?;
    let (port, pem): (u16, String) = serde_json::from_str(&fixture).map_err(message)?;
    let url = format!("https://127.0.0.1:{port}/work/");
    let mut dav = DesktopCalDav::new(&std::env::temp_dir().join(Uuid::new_v4().to_string()))?;
    let candidate = dav.dispatch(&json!({
        "action":"prepare","url":url,"username":"fixture","password":Uuid::new_v4().to_string()
    }))?;
    let request = json!({
        "action":"propfind","candidate":candidate["candidate"],"url":url,"depth":0,"body":""
    });
    let client = || Client::builder().no_proxy().timeout(Duration::from_secs(5));
    dav.client = client().build().map_err(message)?;
    assert!(dav.dispatch(&request).is_err());
    let cert = reqwest::Certificate::from_pem(pem.as_bytes()).map_err(message)?;
    dav.client = client().tls_certs_only([cert]).build().map_err(message)?;
    assert_eq!(
        dav.dispatch(&request)?,
        json!({"status":207,"text":"<multistatus/>"})
    );
    assert!(server.wait().map_err(message)?.success());
    Ok(())
}

#[test]
fn response_cap_and_timeout() -> Result<()> {
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;

    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(message)?;
    let url = format!(
        "http://{}/work/event.ics",
        listener.local_addr().map_err(message)?
    );
    let client = Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()
        .map_err(message)?;
    let server = std::thread::spawn(move || {
        for body in ["1234", "12345", "slow"] {
            let (mut socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            for line in BufReader::new(&socket).lines() {
                if line.unwrap().is_empty() {
                    break;
                }
            }
            if body == "slow" {
                std::thread::sleep(Duration::from_millis(600));
            }
            let _ = write!(
                socket,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
        }
    });
    assert_eq!(response(client.get(&url), true, 4)?["text"], "1234");
    assert!(
        response(client.get(&url), true, 4)
            .unwrap_err()
            .contains("more data")
    );
    let slow = client.get(&url).timeout(Duration::from_millis(150));
    assert!(response(slow, true, 4).is_err());
    server.join().unwrap();
    Ok(())
}

#[test]
fn restart_then_disconnect_preserves_second_account_and_rejects_stale_revision() -> Result<()> {
    let dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
    let dav = DesktopCalDav::new(&dir)?;
    let first = dav.dispatch(&save_request(&prepare(&dav, "", "")?))?;
    let second = dav.dispatch(&save_request(&prepare(&dav, "", "")?))?;
    drop(dav);
    let dav = DesktopCalDav::new(&dir)?;
    let mut stale = first.clone();
    stale["revision"] = json!("stale");
    assert!(disconnect(&dav, &stale).is_err());
    disconnect(&dav, &first)?;
    assert_eq!(
        dav.dispatch(&json!({"action":"list"}))?,
        json!({"accounts":[second]})
    );
    disconnect(&dav, &second)?;
    std::fs::remove_file(dav.preference).map_err(message)?;
    std::fs::remove_dir(dir).map_err(message)
}

#[cfg(windows)]
#[test]
fn legacy_windows_profile_retains_dpapi_password_after_edit_and_restart() -> Result<()> {
    use crate::windows_secrets::crypt_with_entropy;

    let dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
    std::fs::create_dir(&dir).map_err(message)?;
    let entry = json!({
        "id":"old", "revision":"r1",
        "credentials":{"endpoint":"https://dav.example.org/work/","username":"fixture","password":"old-synthetic"},
        "settings":{"calendars":[]}
    });
    let bytes = serde_json::to_vec(&[entry]).map_err(message)?;
    let path = dir.join("calendar-accounts.bin");
    std::fs::write(&path, crypt_with_entropy(&bytes, true, None)?).map_err(message)?;
    let dav = DesktopCalDav::new(&dir)?;
    let mut edit = save_request(&Value::Null);
    edit["id"] = json!("old");
    edit["revision"] = json!("r1");
    let changed = dav.dispatch(&edit)?;
    assert!(!changed.to_string().contains("old-synthetic"));
    drop(dav);
    let dav = DesktopCalDav::new(&dir)?;
    assert!(dav.accounts()?[0].credentials.password == "old-synthetic");
    disconnect(&dav, &changed)?;
    assert!(dav.accounts()?.is_empty());
    std::fs::remove_file(path).map_err(message)?;
    std::fs::remove_dir(dir).map_err(message)
}

#[cfg(target_os = "linux")]
#[test]
fn linux_account_list_needs_no_secret_service_and_never_serializes_passwords() -> Result<()> {
    let dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
    std::fs::create_dir(&dir).map_err(message)?;
    let dav = DesktopCalDav::new(&dir)?;
    let mut credentials = Credentials {
        endpoint: "https://dav.example.org/".into(),
        username: "fixture".into(),
        password: "synthetic-marker".into(),
        secret: Some(Uuid::new_v4().to_string()),
    };
    let encoded = serde_json::to_string(&credentials).map_err(message)?;
    assert!(!encoded.contains("password") && !encoded.contains("synthetic-marker"));
    let account = |credentials: &Credentials| {
        json!([{
            "id":"a","revision":"rev","credentials":credentials,"settings":{"calendars":[]}
        }])
    };
    std::fs::write(&dav.preference, account(&credentials).to_string()).map_err(message)?;
    let listed = dav.dispatch(&json!({"action":"list"}))?;
    assert_eq!(listed["accounts"][0]["username"], "fixture");
    assert!(!listed.to_string().contains("secret"));
    credentials.secret = None;
    let corrupt = account(&credentials).to_string();
    std::fs::write(&dav.preference, &corrupt).map_err(message)?;
    assert!(dav.dispatch(&json!({"action":"list"})).is_err());
    assert_eq!(
        std::fs::read_to_string(&dav.preference).map_err(message)?,
        corrupt
    );
    std::fs::remove_file(dav.preference).map_err(message)?;
    std::fs::remove_dir(dir).map_err(message)
}

#[cfg(target_os = "linux")]
#[test]
#[ignore = "requires an isolated disposable D-Bus session and a synthetic keyring"]
fn isolated_keyring() -> Result<()> {
    assert_eq!(
        std::env::var("PLAINDO_TEST_ISOLATED_KEYRING").as_deref(),
        Ok("1")
    );
    assert!(std::env::var_os("DBUS_SESSION_BUS_ADDRESS").is_some());
    let dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
    let dav = DesktopCalDav::new(&dir)?;
    let password = " synthetic-marker\nΩ ";
    let first = dav.dispatch(&save_request(&prepare(&dav, "first", password)?))?;
    let second = dav.dispatch(&save_request(&prepare(&dav, "second", "other")?))?;
    drop(dav);
    let dav = DesktopCalDav::new(&dir)?;
    let original = &dav.accounts()?[0].credentials;
    assert!(original.password()?.as_str() == password);
    let mut wrong_origin = original.clone();
    wrong_origin.endpoint = "https://other.example.org/work/".into();
    assert!(wrong_origin.password().is_err());
    let mut edit = save_request(&prepare(&dav, "first", "replacement")?);
    edit["id"] = first["id"].clone();
    edit["revision"] = first["revision"].clone();
    let edited = dav.dispatch(&edit)?;
    assert!(original.password().is_err());
    let replacement = &dav.accounts()?[0].credentials;
    assert!(replacement.password()?.as_str() == "replacement");
    let plain = std::fs::read_to_string(&dav.preference).map_err(message)?;
    assert!(!plain.contains("synthetic-marker") && !plain.contains("replacement"));
    // A user may remove an item directly in their password manager.
    let forget = |entry: &Credentials| {
        let key = entry.key(entry.secret.as_deref().unwrap());
        storage::secret_tool("clear", &key, None).map(|_| ())
    };
    forget(replacement)?;
    assert!(replacement.password().is_err());
    let mut repair = save_request(&prepare(&dav, "first", "recovered")?);
    repair["id"] = edited["id"].clone();
    repair["revision"] = edited["revision"].clone();
    let repaired = dav.dispatch(&repair)?;
    let recovered = &dav.accounts()?[0].credentials;
    assert!(recovered.password()?.as_str() == "recovered");
    forget(recovered)?;
    disconnect(&dav, &repaired)?;
    assert!(dav.accounts()?[0].credentials.password()?.as_str() == "other");
    disconnect(&dav, &second)?;
    std::fs::remove_file(dav.preference).map_err(message)?;
    std::fs::remove_dir(dir).map_err(message)
}

#[cfg(target_os = "linux")]
#[test]
#[ignore = "requires an isolated unavailable or locked D-Bus secret service"]
fn isolated_keyring_unavailable() -> Result<()> {
    assert_eq!(
        std::env::var("PLAINDO_TEST_ISOLATED_KEYRING").as_deref(),
        Ok("1")
    );
    assert!(std::env::var_os("DBUS_SESSION_BUS_ADDRESS").is_some());
    let dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
    let dav = DesktopCalDav::new(&dir)?;
    let anonymous = dav.dispatch(&save_request(&prepare(&dav, "", "")?))?;
    let private = prepare(&dav, "fixture", "synthetic-marker")?;
    let error = dav.dispatch(&save_request(&private)).unwrap_err();
    assert!(error.contains("Secret Service") && !error.contains("synthetic-marker"));
    let existing = dav.dispatch(&json!({"action":"list"}))?;
    assert_eq!(existing, json!({"accounts":[anonymous]}));
    disconnect(&dav, &anonymous)?;
    std::fs::remove_file(dav.preference).map_err(message)?;
    std::fs::remove_dir(dir).map_err(message)
}

#[test]
fn conditional_event_requests() {
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;

    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let calendar = format!("http://{}/work/", listener.local_addr().unwrap());
    let account = Account {
        id: "local".into(),
        revision: "1".into(),
        credentials: Credentials {
            endpoint: calendar.clone(),
            username: String::new(),
            password: String::new(),
            #[cfg(target_os = "linux")]
            secret: None,
        },
        settings: json!({"calendars":[{"url":calendar,"access":"writable"}]}),
    };
    let mut dav = DesktopCalDav::new(Path::new(".")).unwrap();
    dav.client = Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()
        .unwrap();
    let event = |method: &str, create: bool, tag: &str| {
        dav.event(
            &account,
            &json!({
                "method":method, "calendar":calendar, "url":format!("{calendar}meeting.ics"),
                "body":"meeting", "create":create, "etag":tag
            }),
        )
    };
    for method in ["PUT", "DELETE"] {
        assert_eq!(
            event(method, false, "W/\"old\"").unwrap_err(),
            "Refresh the calendar before changing the event."
        );
    }
    let server = std::thread::spawn(move || {
        for (method, condition, status) in [
            ("PUT", "if-none-match: *", "201 Created"),
            ("PUT", "if-match: \"Old\"", "412 Precondition Failed"),
            ("DELETE", "if-match: \"Old\"", "204 No Content"),
        ] {
            let (mut socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut reader = BufReader::new(&socket);
            let mut lines = reader.by_ref().lines().map(|line| line.unwrap());
            assert_eq!(
                lines.next().unwrap(),
                format!("{method} /work/meeting.ics HTTP/1.1")
            );
            let conditions: Vec<_> = lines
                .take_while(|line| !line.is_empty())
                .filter_map(|line| {
                    let (key, value) = line.split_once(": ")?;
                    let key = key.to_ascii_lowercase();
                    key.starts_with("if-").then(|| format!("{key}: {value}"))
                })
                .collect();
            assert_eq!(conditions, [condition]);
            if method == "PUT" {
                let mut bytes = [0; 7];
                reader.read_exact(&mut bytes).unwrap();
                assert_eq!(&bytes, b"meeting");
            }
            write!(socket, "HTTP/1.1 {status}\r\nETag: \"new\"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
        }
    });
    for (method, create, status) in [
        ("PUT", true, 201),
        ("PUT", false, 412),
        ("DELETE", false, 204),
    ] {
        assert_eq!(
            event(method, create, "\"Old\"").unwrap(),
            json!({"status":status,"etag":"\"new\""})
        );
    }
    server.join().unwrap();
}

#[cfg(windows)]
#[test]
fn unreadable_calendar_credentials_are_not_replaced() -> Result<()> {
    let dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
    std::fs::create_dir(&dir).map_err(message)?;
    let dav = DesktopCalDav::new(&dir)?;
    let bytes = b"unreadable account";
    std::fs::write(&dav.preference, bytes).map_err(message)?;
    for request in [
        json!({"action":"list"}),
        json!({"action":"disconnect","id":"old"}),
    ] {
        assert!(
            dav.dispatch(&request)
                .unwrap_err()
                .contains("protected calendar credentials")
        );
        assert_eq!(std::fs::read(&dav.preference).map_err(message)?, bytes);
    }
    std::fs::remove_file(dav.preference).map_err(message)?;
    std::fs::remove_dir(dir).map_err(message)
}

#[test]
fn calendar_redirect_does_not_forward_credentials() -> Result<()> {
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;

    let origin = TcpListener::bind(("127.0.0.1", 0)).map_err(message)?;
    let other = TcpListener::bind(("127.0.0.1", 0)).map_err(message)?;
    let url = format!("http://{}/work/", origin.local_addr().map_err(message)?);
    let redirect = format!("http://{}/work/", other.local_addr().map_err(message)?);
    let dav = DesktopCalDav::new(&std::env::temp_dir().join(Uuid::new_v4().to_string()))?;
    let prepared = dav.dispatch(&json!({
        "action":"prepare","url":url,"username":"fixture","password":Uuid::new_v4().to_string()
    }))?;
    let request = |target: &str| {
        dav.dispatch(&json!({
            "action":"propfind","candidate":prepared["candidate"],"url":target,"depth":0,"body":""
        }))
    };
    assert!(request(&redirect).is_err());
    let location = format!("Location: {redirect}\r\n");
    let server = std::thread::spawn(move || {
        for status in [
            format!("302 Found\r\n{location}"),
            "401 Unauthorized\r\n".into(),
        ] {
            let (mut socket, _) = origin.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let headers = BufReader::new(&socket)
                .lines()
                .map(|line| line.unwrap())
                .take_while(|line| !line.is_empty())
                .collect::<Vec<_>>();
            assert!(headers.iter().any(|line| {
                line.to_ascii_lowercase()
                    .starts_with("authorization: basic ")
            }));
            write!(
                socket,
                "HTTP/1.1 {status}Content-Length: 0\r\nConnection: close\r\n\r\n"
            )
            .unwrap();
        }
    });
    assert_eq!(request(&url)?, json!({"status":302,"location":redirect}));
    assert_eq!(request(&url)?, json!({"status":401}));
    server.join().unwrap();
    other.set_nonblocking(true).map_err(message)?;
    assert_eq!(
        other.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
    Ok(())
}
