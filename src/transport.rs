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
const READ_BATCH: u64 = 256 * 1024;
pub const DEFAULT_LIMIT: u64 = 64 * 1024 * 1024;
const MIN_LIMIT: u64 = 4096;
const MAX_LIMIT: u64 = 9_007_199_254_740_991;

pub fn parse_limit(value: &str) -> Result<u64> {
    let parsed = value.parse::<u64>();
    if !value.is_empty() && value.bytes().all(|b| b.is_ascii_digit()) {
        if let Ok(limit @ MIN_LIMIT..=MAX_LIMIT) = parsed {
            return Ok(limit);
        }
    }
    Err(format!("invalid journal limit: expected {MIN_LIMIT}..{MAX_LIMIT} decimal bytes").into())
}

// A private, append-only journal works with synchronous Node writes on both
// Windows and Unix, including process.exit(). Application stdio is never parsed.
pub struct Channel {
    file: Option<File>,
    path: PathBuf,
    limit: u64,
    consumed: u64,
}

impl Channel {
    pub fn new(limit: u64) -> Result<Self> {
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
                        limit,
                        consumed: 0,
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
    ) -> Result<bool> {
        // Bound each pass even if the live writer keeps appending. The caller
        // can check child status between batches and drain fully after wait.
        let length = self.file.as_ref().unwrap().metadata()?.len();
        if length > self.limit {
            return Err(format!("observation journal exceeds limit ({} bytes)", self.limit).into());
        }
        if length < self.consumed {
            return Err("observation channel truncated".into());
        }
        let mut remaining = (length - self.consumed).min(READ_BATCH);
        let mut bytes = [0; 8192];
        while remaining > 0 {
            let take = remaining.min(bytes.len() as u64) as usize;
            let size = self.file.as_mut().unwrap().read(&mut bytes[..take])?;
            if size == 0 {
                return Err("observation channel truncated during read".into());
            }
            self.consumed += size as u64;
            remaining -= size as u64;
            decoder.push(&bytes[..size], &mut event)?;
        }
        Ok(self.consumed == length)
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
    Ready {
        version: u8,
    },
    Event {
        sequence: u64,
        payload: Event,
    },
    End {
        sequence: u64,
    },
    Failure {
        sequence: u64,
        reason: FailureReason,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum FailureReason {
    Limit,
    Record,
}

pub struct Decoder {
    pending: Vec<u8>,
    ready: bool,
    ended: bool,
    sequence: u64,
    limit: u64,
    failed: bool,
}

impl Default for Decoder {
    fn default() -> Self {
        Self::new(DEFAULT_LIMIT)
    }
}

impl Decoder {
    pub fn new(limit: u64) -> Self {
        Self {
            pending: Vec::new(),
            ready: false,
            ended: false,
            sequence: 0,
            limit,
            failed: false,
        }
    }

    pub fn push(&mut self, bytes: &[u8], mut event: impl FnMut(Event) -> Result<()>) -> Result<()> {
        if self.failed {
            return Err("observation channel already failed".into());
        }
        let result = self.records(bytes, &mut event);
        if result.is_err() {
            self.failed = true;
        }
        result
    }

    fn records(&mut self, bytes: &[u8], mut event: impl FnMut(Event) -> Result<()>) -> Result<()> {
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
                Record::Failure { sequence, reason } if self.ready && sequence == self.sequence => {
                    return Err(match reason {
                        FailureReason::Limit => {
                            format!("observation journal limit reached ({} bytes)", self.limit)
                        }
                        FailureReason::Record => {
                            "observation record too large (maximum 65536 bytes)".into()
                        }
                    }
                    .into());
                }
                _ => return Err("missing, repeated or unsupported observation record".into()),
            }
        }
        Ok(())
    }

    pub fn complete(&self) -> Result<()> {
        if self.failed || !self.ready || !self.ended || !self.pending.is_empty() {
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

    #[test]
    fn limits_are_decimal_bounded_and_safe_for_the_node_writer() {
        for (text, expected) in [
            ("4096", MIN_LIMIT),
            ("0004096", MIN_LIMIT),
            ("67108864", DEFAULT_LIMIT),
            ("9007199254740991", MAX_LIMIT),
        ] {
            assert_eq!(parse_limit(text).unwrap(), expected);
        }
        for text in [
            "",
            "0",
            "4095",
            "-4096",
            "+4096",
            " 4096",
            "4096 ",
            "1e6",
            "4.096",
            "４０９６",
            "9007199254740992",
            "18446744073709551616",
        ] {
            assert!(parse_limit(text).is_err(), "{text}");
        }
    }

    #[test]
    fn terminal_failure_at_every_byte_boundary_never_completes() {
        for reason in ["limit", "record"] {
            let failure =
                format!("{{\"transport\":\"failure\",\"sequence\":1,\"reason\":\"{reason}\"}}\n");
            let bytes = format!("{READY}{EVENT}{failure}").into_bytes();
            for split in 0..=bytes.len() {
                let mut decoder = Decoder::new(MIN_LIMIT);
                let mut seen = 0;
                let mut handle = |_| {
                    seen += 1;
                    Ok(())
                };
                let first = decoder.push(&bytes[..split], &mut handle);
                let error = if let Err(error) = first {
                    error
                } else {
                    decoder.push(&bytes[split..], &mut handle).unwrap_err()
                };
                let text = error.to_string();
                assert!(
                    text.contains(if reason == "limit" {
                        "limit reached (4096 bytes)"
                    } else {
                        "record too large (maximum 65536 bytes)"
                    }),
                    "{text}"
                );
                assert_eq!(seen, 1);
                assert!(decoder.complete().is_err());
                assert!(decoder.push(END.as_bytes(), |_| Ok(())).is_err());
                assert!(decoder.complete().is_err());
            }
        }
    }

    #[test]
    fn failure_order_reason_and_sequence_are_validated_and_poison_the_decoder() {
        let failure = "{\"transport\":\"failure\",\"sequence\":1,\"reason\":\"limit\"}\n";
        for records in [
            failure.into(),
            format!("{READY}{failure}"),
            format!("{READY}{EVENT}{END}{failure}"),
            format!(
                "{READY}{EVENT}{}",
                failure.replace("\"sequence\":1", "\"sequence\":2")
            ),
            format!("{READY}{EVENT}{}", failure.replace("limit", "unexpected")),
            format!("{READY}{EVENT}{END}{END}"),
        ] {
            let mut decoder = Decoder::default();
            assert!(decoder.push(records.as_bytes(), |_| Ok(())).is_err());
            assert!(decoder.complete().is_err());
        }
    }

    #[test]
    fn reader_record_bound_excludes_the_newline() {
        // The pre-existing reader accepts MAX_RECORD JSON bytes + newline.
        // The bounded writer is deliberately stricter: MAX_RECORD wire bytes.
        let prefix = "{\"transport\":\"ready\",\"version\":1,\"padding\":\"";
        for extra in [0, 1] {
            let record = format!(
                "{prefix}{}\"}}\n",
                "x".repeat(MAX_RECORD - prefix.len() - 2 + extra)
            );
            let mut decoder = Decoder::default();
            let result = decoder.push(record.as_bytes(), |_| Ok(()));
            if extra == 0 {
                result.unwrap();
                decoder
                    .push(b"{\"transport\":\"end\",\"sequence\":0}\n", |_| Ok(()))
                    .unwrap();
                decoder.complete().unwrap();
            } else {
                assert!(result.is_err());
                assert!(decoder.complete().is_err());
            }
        }
    }

    #[test]
    fn channel_drains_large_final_backlogs_in_bounded_batches() {
        use std::io::Write;
        let mut channel = Channel::new(DEFAULT_LIMIT).unwrap();
        let mut writer = OpenOptions::new()
            .append(true)
            .open(channel.path())
            .unwrap();
        writer.write_all(READY.as_bytes()).unwrap();
        for sequence in 1..=5000 {
            writer
                .write_all(
                    EVENT
                        .replace("\"sequence\":1", &format!("\"sequence\":{sequence}"))
                        .as_bytes(),
                )
                .unwrap();
        }
        writer
            .write_all(b"{\"transport\":\"end\",\"sequence\":5000}\n")
            .unwrap();
        drop(writer);
        let mut decoder = Decoder::default();
        let mut seen = 0;
        let mut batches = 0;
        loop {
            let before = channel.consumed;
            let complete = channel
                .drain(&mut decoder, |_| {
                    seen += 1;
                    Ok(())
                })
                .unwrap();
            assert!(channel.consumed - before <= READ_BATCH);
            batches += 1;
            if complete {
                break;
            }
        }
        assert!(batches > 1);
        assert_eq!(seen, 5000);
        decoder.complete().unwrap();
    }

    #[test]
    fn channel_rejects_external_overgrowth_and_shrinkage() {
        use std::io::Write;
        let mut channel = Channel::new(MIN_LIMIT).unwrap();
        let mut writer = OpenOptions::new().write(true).open(channel.path()).unwrap();
        writer.write_all(READY.as_bytes()).unwrap();
        let mut decoder = Decoder::new(MIN_LIMIT);
        channel.drain(&mut decoder, |_| Ok(())).unwrap();
        writer.set_len(0).unwrap();
        assert!(channel
            .drain(&mut decoder, |_| Ok(()))
            .unwrap_err()
            .to_string()
            .contains("truncated"));
        writer.set_len(MIN_LIMIT + 1).unwrap();
        assert!(channel
            .drain(&mut decoder, |_| Ok(()))
            .unwrap_err()
            .to_string()
            .contains("exceeds limit"));
    }
}
