use crate::{observe::Event, Result};
use serde::Deserialize;
use std::{
    fs::{self, File, OpenOptions},
    io::Read,
    path::{Path, PathBuf},
    process,
    time::{SystemTime, UNIX_EPOCH},
};

const MAX_RECORD: usize = 64 * 1024;

// A private, append-only journal works with synchronous Node writes on both
// Windows and Unix, including process.exit(). Application stdio is never parsed.
pub struct Channel {
    file: Option<File>,
    path: PathBuf,
}

impl Channel {
    pub fn new() -> Result<Self> {
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos();
        for attempt in 0..100 {
            let path = std::env::temp_dir().join(format!(
                "ghostepoch-{}-{stamp}-{attempt}.events",
                process::id()
            ));
            let mut options = OpenOptions::new();
            options.read(true).write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            match options.open(&path) {
                Ok(file) => {
                    return Ok(Self {
                        file: Some(file),
                        path,
                    })
                }
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e.into()),
            }
        }
        Err("cannot create observation channel".into())
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn drain(
        &mut self,
        decoder: &mut Decoder,
        mut event: impl FnMut(Event) -> Result<()>,
    ) -> Result<()> {
        let mut bytes = [0; 8192];
        loop {
            let size = self.file.as_mut().unwrap().read(&mut bytes)?;
            if size == 0 {
                return Ok(());
            }
            decoder.push(&bytes[..size], &mut event)?;
        }
    }
}

impl Drop for Channel {
    fn drop(&mut self) {
        // Close our handle before removing the file on Windows. The caller has
        // already waited for Node to exit and release its writer handle.
        drop(self.file.take());
        if let Err(error) = fs::remove_file(&self.path) {
            eprintln!("ghostepoch: cannot remove observation channel ({error})");
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "transport", rename_all = "lowercase")]
enum Record {
    Ready { version: u8 },
    Event { sequence: u64, payload: Event },
    End { sequence: u64 },
}

#[derive(Default)]
pub struct Decoder {
    pending: Vec<u8>,
    ready: bool,
    ended: bool,
    sequence: u64,
}

impl Decoder {
    pub fn push(&mut self, bytes: &[u8], mut event: impl FnMut(Event) -> Result<()>) -> Result<()> {
        for &byte in bytes {
            if self.ended {
                return Err("observation data after channel end".into());
            }
            if byte != b'\n' {
                if self.pending.len() == MAX_RECORD {
                    return Err("observation record too large".into());
                }
                self.pending.push(byte);
                continue;
            }
            let record: Record = serde_json::from_slice(&self.pending)
                .map_err(|e| format!("invalid observation record ({e})"))?;
            self.pending.clear();
            match record {
                Record::Ready { version: 1 } if !self.ready => self.ready = true,
                Record::Event { sequence, payload }
                    if self.ready && sequence == self.sequence + 1 =>
                {
                    event(payload)?;
                    self.sequence = sequence;
                }
                Record::End { sequence } if self.ready && sequence == self.sequence => {
                    self.ended = true
                }
                _ => return Err("missing, repeated or unsupported observation record".into()),
            }
        }
        Ok(())
    }

    pub fn complete(&self) -> Result<()> {
        if !self.ready || !self.ended || !self.pending.is_empty() {
            return Err(
                "observation channel interrupted (missing ready/end or truncated record)".into(),
            );
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const READY: &str = "{\"transport\":\"ready\",\"version\":1}\n";
    const EVENT: &str = "{\"transport\":\"event\",\"sequence\":1,\"payload\":{\"event\":\"start\",\"id\":1,\"server\":1,\"method\":\"GET\",\"path\":\"/тест\"}}\n";
    const END: &str = "{\"transport\":\"end\",\"sequence\":1}\n";

    #[test]
    fn records_survive_every_byte_boundary_including_utf8() {
        let bytes = format!("{READY}{EVENT}{END}").into_bytes();
        for split in 0..=bytes.len() {
            let mut decoder = Decoder::default();
            let mut seen = 0;
            let mut handle = |event| {
                assert!(matches!(event, Event::Start { path, .. } if path == "/тест"));
                seen += 1;
                Ok(())
            };
            decoder.push(&bytes[..split], &mut handle).unwrap();
            decoder.push(&bytes[split..], &mut handle).unwrap();
            decoder.complete().unwrap();
            assert_eq!(seen, 1);
        }
    }

    #[test]
    fn interrupted_or_truncated_channels_never_succeed() {
        let bytes = format!("{READY}{EVENT}{END}").into_bytes();
        for end in 0..bytes.len() {
            let mut decoder = Decoder::default();
            decoder.push(&bytes[..end], |_| Ok(())).unwrap();
            assert!(decoder.complete().is_err());
        }
    }

    #[test]
    fn corrupt_missing_repeated_or_trailing_records_fail() {
        for records in [
            format!("{EVENT}{END}"),
            format!("{READY}{READY}"),
            format!("{READY}{EVENT}{EVENT}"),
            format!("{READY}{END}"),
            format!("{READY}not json\n"),
            format!("{READY}{EVENT}{END}{EVENT}"),
            format!(
                "{READY}{}",
                EVENT.replace("\"sequence\":1", "\"sequence\":2")
            ),
            READY.replace("\"version\":1", "\"version\":2"),
            "x".repeat(MAX_RECORD + 1),
        ] {
            assert!(Decoder::default()
                .push(records.as_bytes(), |_| Ok(()))
                .is_err());
        }
    }
}
