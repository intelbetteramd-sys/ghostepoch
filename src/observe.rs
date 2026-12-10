use serde::Deserialize;
use std::collections::HashMap;

#[derive(Debug, Deserialize, Clone)]
pub struct Writer {
    pub file: String,
    pub script: String,
    pub revision: u64,
    pub line: u32,
    #[serde(default)]
    pub generated: bool,
    pub name: String,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "event", rename_all = "lowercase")]
pub enum Event {
    Start {
        id: u64,
        server: u64,
        method: String,
        path: String,
    },
    Finish {
        id: u64,
        status: u16,
        writer: Option<Writer>,
    },
    Abort {
        id: u64,
    },
}

// Every request captures its own reference point. Never compare only at finish.
struct Request {
    server: u64,
    label: String,
    probe: bool,
    at_start: Option<Writer>,
}

#[derive(Default)]
struct Server {
    active: Option<Writer>,
    // Only exact revisions previously observed on successful probes qualify.
    superseded: HashMap<(u64, String), u64>,
}

#[derive(Default, Debug, PartialEq)]
pub struct Counts {
    pub changes: usize,
    pub stale: usize,
    pub current: usize,
    pub overlap: usize,
    pub incomplete: usize,
}

pub struct Observer {
    probe: String,
    requests: HashMap<u64, Request>,
    servers: HashMap<u64, Server>,
    counts: Counts,
    last: u64,
}

fn clean(s: &str) -> String {
    s.chars().filter(|c| !c.is_control()).take(250).collect()
}

impl Observer {
    pub fn new(probe: String) -> Self {
        Self {
            probe,
            requests: HashMap::new(),
            servers: HashMap::new(),
            counts: Counts::default(),
            last: 0,
        }
    }

    pub fn event(&mut self, event: Event) -> Result<(), String> {
        match event {
            Event::Start {
                id,
                server,
                method,
                path,
            } => {
                if id != self.last + 1 {
                    return Err("missing request or unexpected second process".into());
                }
                self.last = id;
                let at_start = self.servers.entry(server).or_default().active.clone();
                let label = format!("#{id} {} {}", clean(&method), clean(&path));
                self.requests.insert(
                    id,
                    Request {
                        server,
                        label,
                        probe: method == "GET" && path == self.probe,
                        at_start,
                    },
                );
            }
            Event::Abort { id } => {
                self.requests.remove(&id).ok_or("abort without request")?;
                self.unknown(&format!("#{id} disconnected"));
            }
            Event::Finish { id, status, writer } => {
                let r = self.requests.remove(&id).ok_or("finish without request")?;
                if !(200..300).contains(&status) || matches!(status, 204 | 205) {
                    self.unknown(&format!("{} HTTP {status}", r.label));
                } else if let Some(w) = writer {
                    self.response(r, w);
                } else {
                    self.unknown(&format!("{} no direct hot-hook writer", r.label));
                }
            }
        }
        Ok(())
    }

    fn unknown(&mut self, why: &str) {
        self.counts.incomplete += 1;
        println!("  UNKNOWN     {why}");
    }

    fn response(&mut self, r: Request, w: Writer) {
        let state = self.servers.get_mut(&r.server).unwrap();
        let location_kind = if w.generated { " [generated]" } else { "" };
        let origin = format!(
            "{}:{} {}(){location_kind}",
            clean(&w.file),
            w.line,
            clean(&w.name)
        );
        if r.probe {
            if let Some(old) = &state.active {
                if old.file != w.file
                    || w.revision < old.revision
                    || (w.revision == old.revision) != (w.script == old.script)
                {
                    self.unknown(&format!("{} ambiguous probe", r.label));
                    return;
                }
                if old.revision == w.revision {
                    return;
                }
                println!(
                    "  RELOADED    {}  g{} -> g{}  {origin}",
                    r.label, old.revision, w.revision
                );
                state
                    .superseded
                    .insert((old.revision, old.script.clone()), w.revision);
                self.counts.changes += 1;
            } else {
                println!("  BASELINE    {}  g{}  {origin}", r.label, w.revision);
            }
            state.active = Some(w);
            return;
        }

        let Some(start) = r.at_start else {
            self.unknown(&format!("{} no successful probe at arrival", r.label));
            return;
        };
        if w.file != start.file {
            self.unknown(&format!("{} writer outside probed module", r.label));
            return;
        }
        let current = state.active.as_ref().unwrap();
        if w.revision == start.revision && w.script == start.script {
            if current.revision != start.revision {
                self.counts.overlap += 1;
                println!(
                    "  IN FLIGHT   {}  began on g{}, finished on g{} after reload",
                    r.label, start.revision, w.revision
                );
            } else if !state.superseded.is_empty() {
                self.counts.current += 1;
                println!("  CURRENT     {}  g{}  {origin}", r.label, w.revision);
            }
        } else if state
            .superseded
            .get(&(w.revision, w.script.clone()))
            .is_some_and(|retired_by| *retired_by <= start.revision)
        {
            self.counts.stale += 1;
            println!(
                "  STALE       {}  g{} answered, g{} active at arrival  {origin}",
                r.label, w.revision, start.revision
            );
        } else {
            self.unknown(&format!("{} unconfirmed revision or crossover", r.label));
        }
    }

    pub fn complete(mut self) -> Counts {
        self.counts.incomplete += self.requests.len();
        if self.counts.changes == 0 || self.counts.stale + self.counts.current == 0 {
            self.unknown("need a confirmed reload and a subsequent comparable request");
        }
        self.counts
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn begin(o: &mut Observer, id: u64, path: &str) {
        o.event(Event::Start {
            id,
            server: 1,
            method: "GET".into(),
            path: path.into(),
        })
        .unwrap();
    }
    fn finish(o: &mut Observer, id: u64, status: u16, version: u64, script: &str) {
        o.event(Event::Finish {
            id,
            status,
            writer: Some(Writer {
                file: "src/app.js".into(),
                revision: version,
                script: script.into(),
                line: 7,
                generated: false,
                name: "quote".into(),
            }),
        })
        .unwrap();
    }
    fn setup() -> Observer {
        let mut o = Observer::new("/version".into());
        begin(&mut o, 1, "/version");
        finish(&mut o, 1, 200, 0, "A");
        o
    }
    #[test]
    fn failed_probe_cannot_supersede_a_successful_handler() {
        let mut o = setup();
        begin(&mut o, 2, "/version");
        finish(&mut o, 2, 500, 1, "B");
        begin(&mut o, 3, "/quote");
        finish(&mut o, 3, 200, 0, "A");
        let c = o.complete();
        assert_eq!((c.changes, c.stale), (0, 0));
        assert!(c.incomplete > 0);
    }
    #[test]
    fn only_a_known_script_can_be_stale_after_a_later_probe() {
        let mut o = setup();
        begin(&mut o, 2, "/slow");
        begin(&mut o, 3, "/version");
        finish(&mut o, 3, 200, 1, "B");
        begin(&mut o, 4, "/quote");
        begin(&mut o, 5, "/unrelated");
        finish(&mut o, 5, 200, 0, "DIFFERENT");
        finish(&mut o, 4, 200, 0, "A");
        finish(&mut o, 2, 200, 0, "A");
        assert_eq!(
            o.complete(),
            Counts {
                changes: 1,
                stale: 1,
                current: 0,
                overlap: 1,
                incomplete: 1
            }
        );
    }

    #[test]
    fn a_request_without_a_probe_is_incomplete() {
        let mut o = Observer::new("/version".into());
        begin(&mut o, 1, "/quote");
        finish(&mut o, 1, 200, 0, "A");
        let counts = o.complete();
        assert_eq!((counts.changes, counts.stale, counts.current), (0, 0, 0));
        assert!(counts.incomplete > 0);
    }

    #[test]
    fn another_server_cannot_borrow_the_probe() {
        let mut o = setup();
        begin(&mut o, 2, "/version");
        finish(&mut o, 2, 200, 1, "B");
        o.event(Event::Start {
            id: 3,
            server: 2,
            method: "GET".into(),
            path: "/quote".into(),
        })
        .unwrap();
        finish(&mut o, 3, 200, 0, "A");
        let counts = o.complete();
        assert_eq!((counts.stale, counts.current), (0, 0));
        assert!(counts.incomplete > 0);
    }
}
