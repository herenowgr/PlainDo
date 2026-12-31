// SPDX-License-Identifier: MIT
use super::*;
use std::rc::Rc;

#[test]
fn xwayland_does_not_count_as_an_x11_session() {
    assert!(x11_session(":1", "x11", "", ""));
    assert!(x11_session(":0", "", "", ""));
    assert!(!x11_session("", "x11", "", ""));
    assert!(!x11_session(":1", "wayland", "", ""));
    assert!(!x11_session(":1", "", "wayland-0", ""));
    assert!(!x11_session(":1", "", "", "5"));
}

#[test]
fn accepts_only_the_shortcuts_offered_by_settings() {
    for (input, label) in [
        ("Alt+Shift+Ctrl+b", "Ctrl+Alt+Shift+B"),
        ("Alt+0", "Alt+0"),
        ("Ctrl+9", "Ctrl+9"),
        ("Ctrl+Shift+Space", "Ctrl+Shift+Space"),
    ] {
        assert_eq!(Shortcut::parse(input).unwrap().label, label);
    }
    for invalid in [
        "",
        "A",
        "Shift+B",
        "Ctrl+",
        "Ctrl+Alt",
        "Ctrl+Ctrl+B",
        "Alt++A",
        "Ctrl+ß",
        "Super+Ctrl+X",
        "Alt+F1",
        "Ctrl+KeyA",
        "Ctrl+space",
    ] {
        assert!(Shortcut::parse(invalid).is_err(), "{invalid}");
    }
}

#[test]
fn conflict_preserves_the_previous_registration_without_writing() {
    let mut active = Some((Shortcut::parse(DEFAULT_SHORTCUT).unwrap(), ()));
    let result = replace_shortcut(
        &mut active,
        Shortcut::parse("Ctrl+J").unwrap(),
        |_| Err("in use".into()),
        |_| panic!("unexpected write"),
    );
    assert_eq!(result.unwrap_err(), "in use");
    assert_eq!(active.unwrap().0.label, DEFAULT_SHORTCUT);
}

#[test]
fn failed_write_releases_only_the_candidate() {
    let old = Rc::new(());
    let new = Rc::new(());
    let mut active = Some((Shortcut::parse(DEFAULT_SHORTCUT).unwrap(), old.clone()));
    let candidate = Shortcut::parse("Ctrl+J").unwrap();
    let key = candidate.key;
    let result = replace_shortcut(
        &mut active,
        candidate,
        |registered| {
            assert_eq!(registered, key);
            Ok(new.clone())
        },
        |_| {
            assert_eq!(Rc::strong_count(&old), 2);
            assert_eq!(Rc::strong_count(&new), 2);
            Err("full".into())
        },
    );
    assert_eq!(result.unwrap_err(), "full");
    assert_eq!(Rc::strong_count(&old), 2);
    assert_eq!(Rc::strong_count(&new), 1);
    assert_eq!(active.unwrap().0.label, DEFAULT_SHORTCUT);
}

#[test]
fn replacement_survives_restart_and_leaves_a_corrupt_preference_untouched() {
    let dir = std::env::temp_dir().join(format!("plaindo-shortcut-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&dir).unwrap();
    let path = dir.join("quick-capture-shortcut");
    let mut active = Some((read_preference(&path).unwrap(), ()));
    assert_eq!(active.as_ref().unwrap().0.label, DEFAULT_SHORTCUT);
    replace_shortcut(
        &mut active,
        Shortcut::parse("Alt+y").unwrap(),
        |_| Ok(()),
        |label| save_preference(&path, label),
    )
    .unwrap();
    assert_eq!(active.as_ref().unwrap().0.label, "Alt+Y");
    assert_eq!(read_preference(&path).unwrap().label, "Alt+Y");
    replace_shortcut(
        &mut active,
        Shortcut::parse("Alt+Y").unwrap(),
        |_| panic!("duplicate registration"),
        |_| panic!("unexpected write"),
    )
    .unwrap();
    std::fs::write(&path, "broken").unwrap();
    assert!(read_preference(&path).is_err());
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "broken");
    std::fs::remove_file(path).unwrap();
    std::fs::remove_dir(dir).unwrap();
}

#[test]
fn distinguishes_unsupported_sessions_from_a_conflicting_shortcut() {
    let unsupported = shortcut_status(false, None);
    assert!(!unsupported.supported);
    assert!(!unsupported.unavailable);
    assert!(unsupported.label.is_none());
    let conflict = shortcut_status(true, None);
    assert!(conflict.supported && conflict.unavailable);
    assert!(conflict.label.is_none());
}

#[test]
#[ignore = "Requires an isolated X11 server (xvfb-run -a)"]
fn x11_conflicts_and_write_failures_preserve_the_old_grab() {
    let dir = env::temp_dir().join(format!("plaindo-x11-{}", uuid::Uuid::new_v4()));
    let path = dir.join("quick-capture-shortcut");
    let second = GlobalHotKeyManager::new().unwrap();
    let mut active = None;
    let candidate = |label| Shortcut::parse(label).unwrap();
    let mut change = |label, path: &Path| {
        replace_shortcut(&mut active, candidate(label), register, |label| {
            save_preference(path, label)
        })
    };
    let claim_released_key = |key| {
        // The global-hotkey worker closes its X11 connection asynchronously.
        let start = std::time::Instant::now();
        while second.register(key).is_err() {
            assert!(
                start.elapsed() < Duration::from_secs(2),
                "{key:?} still grabbed"
            );
        }
    };
    let previous = candidate(DEFAULT_SHORTCUT).key;
    change(DEFAULT_SHORTCUT, &path).unwrap();
    assert!(second.register(previous).is_err());

    second.register(candidate("Ctrl+J").key).unwrap();
    assert!(change("Ctrl+J", &path).is_err());
    assert!(second.register(previous).is_err());
    assert_eq!(read_preference(&path).unwrap().key, previous);

    // The preference file cannot also be a directory, even with elevated privileges.
    let failed = change("Alt+U", &path.join("invalid"));
    assert!(failed.unwrap_err().contains("could not be saved"));
    assert!(second.register(previous).is_err());
    claim_released_key(candidate("Alt+U").key);
    assert_eq!(read_preference(&path).unwrap().key, previous);

    change("Alt+K", &path).unwrap();
    claim_released_key(previous);
    let persisted = read_preference(&path).unwrap();
    assert_eq!(persisted.label, "Alt+K");
    assert!(second.register(persisted.key).is_err());
    fs::remove_file(path).unwrap();
    fs::remove_dir(dir).unwrap();
}
