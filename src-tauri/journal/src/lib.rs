// SPDX-License-Identifier: MIT
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{self, BufWriter, ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub struct Journal {
    directory: PathBuf,
    writer: Mutex<()>,
}

impl Journal {
    pub fn new(directory: PathBuf) -> Self {
        Self {
            directory,
            writer: Mutex::new(()),
        }
    }

    fn revisions(&self) -> io::Result<Vec<u64>> {
        let entries = match fs::read_dir(&self.directory) {
            Ok(entries) => entries,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(error),
        };
        let mut revisions = Vec::new();
        for entry in entries {
            let name = entry?.file_name();
            if let Some(number) = name
                .to_str()
                .and_then(|name| name.strip_prefix("revision-"))
                .and_then(|name| name.strip_suffix(".json"))
                .filter(|number| {
                    number.len() == 20 && number.bytes().all(|byte| byte.is_ascii_digit())
                })
                .and_then(|number| number.parse::<u64>().ok())
            {
                revisions.push(number);
            }
        }
        revisions.sort_unstable();
        Ok(revisions)
    }

    fn path(&self, revision: u64) -> PathBuf {
        self.directory.join(format!("revision-{revision:020}.json"))
    }

    fn read_revision(&self, number: u64) -> io::Result<Value> {
        Self::decode_revision(&fs::read(self.path(number))?, number)
    }

    fn decode_revision(bytes: &[u8], number: u64) -> io::Result<Value> {
        let saved: Value = serde_json::from_slice(bytes)?;
        if revision(&saved) != Some(number) {
            return Err(io::Error::new(
                ErrorKind::InvalidData,
                "Invalid revision header",
            ));
        }
        Ok(saved)
    }

    pub fn read(&self) -> io::Result<Option<Value>> {
        let _lock = self
            .writer
            .lock()
            .map_err(|_| io::Error::other("Journal lock unavailable"))?;
        self.revisions()?
            .last()
            .map(|number| self.read_revision(*number))
            .transpose()
    }

    pub fn read_conditionally(&self, known_stamp: &str) -> io::Result<Value> {
        let _lock = self
            .writer
            .lock()
            .map_err(|_| io::Error::other("Journal lock unavailable"))?;
        let Some(number) = self.revisions()?.last().copied() else {
            return Ok(json!({ "current": null }));
        };
        let bytes = fs::read(self.path(number))?;
        // Include the filename revision so a renamed file still has its header checked.
        let digest: String = Sha256::digest(&bytes).iter().map(|byte| format!("{byte:02x}")).collect();
        let stamp = format!("{number}:{digest}");
        if stamp == known_stamp {
            return Ok(json!({ "unchanged": true, "stamp": stamp }));
        }
        Ok(json!({ "current": Self::decode_revision(&bytes, number)?, "stamp": stamp }))
    }

    pub fn commit(&self, expected: Option<u64>, next: Value) -> io::Result<Value> {
        self.commit_revision(expected, next, true)
    }

    pub fn commit_without_saved_snapshot(
        &self,
        expected: Option<u64>,
        next: Value,
    ) -> io::Result<Value> {
        self.commit_revision(expected, next, false)
    }

    fn commit_revision(
        &self,
        expected: Option<u64>,
        next: Value,
        return_snapshot: bool,
    ) -> io::Result<Value> {
        let saved = |next| {
            if return_snapshot {
                json!({ "saved": true, "current": next })
            } else {
                json!({ "saved": true })
            }
        };
        let number = revision(&next)
            .filter(|number| {
                expected.map_or(*number == 0, |previous| {
                    previous.checked_add(1) == Some(*number)
                })
            })
            .ok_or_else(|| io::Error::new(ErrorKind::InvalidInput, "Invalid next revision"))?;
        let _lock = self
            .writer
            .lock()
            .map_err(|_| io::Error::other("Journal lock unavailable"))?;
        let revisions = self.revisions()?;
        let current = revisions.last().copied();
        if expected != current {
            let value = current
                .map(|number| self.read_revision(number))
                .transpose()?;
            if value.as_ref() == Some(&next) {
                sync_directory(&self.directory)?;
                return Ok(saved(next));
            }
            return Ok(json!({ "saved": false, "current": value }));
        }

        if let Some(current) = current {
            self.read_revision(current)?;
        }
        if !self.directory.exists() {
            fs::create_dir_all(&self.directory)?;
            if let Some(parent) = self.directory.parent() {
                sync_directory(parent)?;
            }
        }
        let staging = self.directory.join("pending.json");
        let mut stream = BufWriter::new(File::create(&staging)?);
        serde_json::to_writer(&mut stream, &next)?;
        stream.flush()?;
        stream.get_ref().sync_all()?;
        drop(stream);
        fs::rename(staging, self.path(number))?;
        sync_directory(&self.directory)?;

        // A complete previous revision also survives a failed cleanup.
        for old in revisions.into_iter().rev().skip(1) {
            let _ = fs::remove_file(self.path(old));
        }
        Ok(saved(next))
    }
}

fn revision(value: &Value) -> Option<u64> {
    (value.get("format")?.as_u64()? == 1)
        .then(|| value.get("revision")?.as_u64())
        .flatten()
}

#[cfg(unix)]
fn sync_directory(path: &Path) -> io::Result<()> {
    File::open(path)?.sync_all()
}

#[cfg(not(unix))]
fn sync_directory(_path: &Path) -> io::Result<()> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::thread;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct Scratch(PathBuf);
    impl Scratch {
        fn new() -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let timestamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            Self(std::env::temp_dir().join(format!(
                "plaindo-journal-test-{}-{timestamp}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            )))
        }
    }
    impl Drop for Scratch {
        fn drop(&mut self) {
            if let Ok(entries) = fs::read_dir(&self.0) {
                for entry in entries.flatten() {
                    if entry.file_type().is_ok_and(|kind| kind.is_file()) {
                        let _ = fs::remove_file(entry.path());
                    }
                }
            }
            let _ = fs::remove_dir(&self.0);
        }
    }

    fn snapshot(revision: u64, inbox: &str, actions: &str, pending: &str) -> Value {
        json!({
            "format": 1, "revision": revision,
            "snapshot": { "inbox": inbox, "actions": actions },
            "pending": [pending],
        })
    }

    #[test]
    fn ignores_interrupted_staging_and_keeps_complete_changes_on_retry() {
        let temporary = Scratch::new();
        let journal = Journal::new(temporary.0.clone());
        assert!(journal.read().unwrap().is_none());
        let original = snapshot(0, "Κλείσε ραντεβού\r\n", "", "");
        assert_eq!(
            journal.commit(None, original.clone()).unwrap()["saved"],
            true
        );

        fs::write(temporary.0.join("pending.json"), b"{ interrupted").unwrap();
        let reopened = Journal::new(temporary.0.clone());
        assert_eq!(reopened.read().unwrap(), Some(original.clone()));
        let moved = snapshot(1, "", "Κλείσε ραντεβού\r\n", "move");
        assert_eq!(
            reopened.commit(Some(0), moved.clone()).unwrap()["saved"],
            true
        );
        assert_eq!(
            Journal::new(temporary.0.clone()).read().unwrap(),
            Some(moved.clone())
        );
        assert_eq!(
            reopened.commit(Some(0), moved.clone()).unwrap()["current"],
            moved
        );

        journal
            .commit(Some(1), snapshot(2, "Κλείσε ραντεβού\r\n", "", "undo"))
            .unwrap();
        assert_eq!(journal.revisions().unwrap(), vec![1, 2]);
    }

    #[test]
    fn a_stale_writer_cannot_overwrite_a_committed_revision() {
        let temporary = Scratch::new();
        let journal = Arc::new(Journal::new(temporary.0.clone()));
        journal.commit(None, snapshot(0, "", "", "")).unwrap();
        let results = thread::scope(|scope| {
            let first = Arc::clone(&journal);
            let second = Arc::clone(&journal);
            let left = scope.spawn(move || {
                first
                    .commit(Some(0), snapshot(1, "left", "", "capture"))
                    .unwrap()
            });
            let right = scope.spawn(move || {
                second
                    .commit(Some(0), snapshot(1, "right", "", "capture"))
                    .unwrap()
            });
            [left.join().unwrap(), right.join().unwrap()]
        });
        assert_eq!(
            results
                .iter()
                .filter(|result| result["saved"] == true)
                .count(),
            1
        );
        assert_eq!(results[0]["current"], results[1]["current"]);
    }

    #[test]
    fn compact_acknowledgement_keeps_exact_retries_and_conflicts_distinct() {
        let temporary = Scratch::new();
        let journal = Journal::new(temporary.0.clone());
        let saved = snapshot(0, "first\r\n", "", "");
        let competing = snapshot(0, "second\r\n", "", "");

        for _ in 0..2 {
            assert_eq!(
                journal.commit_without_saved_snapshot(None, saved.clone()).unwrap(),
                json!({ "saved": true })
            );
        }
        assert_eq!(
            journal.commit_without_saved_snapshot(None, competing).unwrap(),
            json!({ "saved": false, "current": saved })
        );
        assert_eq!(journal.read().unwrap(), Some(saved));
    }

    #[test]
    fn conditional_read_compares_exact_bytes_and_validates_replacements() {
        let temporary = Scratch::new();
        let journal = Journal::new(temporary.0.clone());
        assert_eq!(journal.read_conditionally("").unwrap(), json!({ "current": null }));

        let saved = snapshot(0, "first\r\n", "", "");
        journal.commit(None, saved.clone()).unwrap();
        let initial = journal.read_conditionally("").unwrap();
        let stamp = initial["stamp"].as_str().unwrap();
        assert_eq!(initial["current"], saved);
        assert_eq!(journal.read_conditionally(stamp).unwrap(), json!({ "unchanged": true, "stamp": stamp }));

        let changed = snapshot(0, "other\r\n", "", "");
        fs::write(journal.path(0), serde_json::to_vec(&changed).unwrap()).unwrap();
        assert_eq!(journal.read_conditionally(stamp).unwrap()["current"], changed);
        fs::write(journal.path(0), b"corrupt").unwrap();
        assert!(journal.read_conditionally(stamp).is_err());
    }

    #[test]
    fn reports_a_corrupt_committed_file_and_preserves_it() {
        let temporary = Scratch::new();
        let journal = Journal::new(temporary.0.clone());
        journal.commit(None, snapshot(0, "", "", "")).unwrap();
        fs::write(journal.path(0), b"corrupt").unwrap();
        assert!(journal.read().is_err());
        assert!(
            journal
                .commit(Some(0), snapshot(1, "", "", "capture"))
                .is_err()
        );
        assert_eq!(fs::read(journal.path(0)).unwrap(), b"corrupt");
    }
}
