mod observe;
mod transport;
use observe::{Counts, Observer};
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::{self, Child, Command, ExitCode},
    thread,
    time::Duration,
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn main() -> ExitCode {
    match cli() {
        Ok(n) => ExitCode::from(n),
        Err(error) => {
            eprintln!("ghostepoch: {error}");
            ExitCode::from(2)
        }
    }
}

fn cli() -> Result<u8> {
    let args: Vec<_> = env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("demo") if args.len() == 1 => demo(),
        Some("run") if args.len() >= 4 && args[1] == "--probe" && args[2].starts_with('/') => {
            let (limit, target) = run_target(&args[3..])?;
            let counts = observe(&env::current_dir()?, &args[2], target, false, limit)?;
            Ok(if counts.incomplete > 0 {
                3
            } else if counts.stale > 0 {
                1
            } else {
                0
            })
        }
        Some("--version") => {
            println!("ghostepoch {}", env!("CARGO_PKG_VERSION"));
            Ok(0)
        }
        _ => {
            println!("ghostepoch demo\nghostepoch run --probe /version [--journal-limit-bytes N] src/index.js [args...]\n\nRequires Node 24.11.1+ and hot-hook. Run from the application root.\nThe probe must be a GET route that responds directly from the current module.\nBefore and after editing, call that route. Then call the route being checked.\nJournal limit: 67108864 bytes (64 MiB) by default; N is 4096..9007199254740991 decimal bytes.\nPut the limit option before the entry point. Exhaustion stops observation with exit 2.");
            Ok(if args.is_empty() || args[0] == "--help" {
                0
            } else {
                2
            })
        }
    }
}

fn run_target(args: &[String]) -> Result<(u64, &[String])> {
    if args.first().map(String::as_str) == Some("--journal-limit-bytes") {
        let value = args.get(1).ok_or("missing journal limit")?;
        let limit = transport::parse_limit(value)?;
        let target = args
            .get(2..)
            .filter(|target| !target.is_empty())
            .ok_or("missing Node entry point after journal limit")?;
        Ok((limit, target))
    } else {
        Ok((transport::DEFAULT_LIMIT, args))
    }
}

// A data URL lets the standalone binary preload the observer in another project,
// including on Windows, without copying any files into its source directory.
fn observer_url() -> String {
    let mut url = String::from("data:text/javascript,");
    for byte in include_bytes!("../adapter/observe.mjs") {
        use std::fmt::Write;
        write!(url, "%{byte:02x}").unwrap()
    }
    url
}

fn observe(cwd: &Path, probe: &str, args: &[String], demo: bool, limit: u64) -> Result<Counts> {
    let mut channel = transport::Channel::new(limit)?;
    let mut decoder = transport::Decoder::new(limit);
    let mut cmd = Command::new("node");
    cmd.current_dir(cwd)
        .arg("--enable-source-maps")
        .arg("--import")
        .arg(observer_url())
        .args(["--import", "hot-hook/register"])
        .args(args)
        .env("GHOSTEPOCH_CHANNEL", channel.path())
        .env("GHOSTEPOCH_JOURNAL_LIMIT", limit.to_string());
    if demo {
        cmd.env("PORT", "0").env("HOT_HOOK_WATCH", "true");
    }
    let mut child = RunningChild(
        cmd.spawn()
            .map_err(|e| format!("cannot launch Node.js ({e})"))?,
    );
    let mut observer = Observer::new(probe.to_owned());
    let status = loop {
        let caught_up = channel.drain(&mut decoder, |event| Ok(observer.event(event)?))?;
        if let Some(status) = child.0.try_wait()? {
            // A final read after wait includes synchronous writes made by the
            // Node exit hook after the previous drain reached the current EOF.
            while !channel.drain(&mut decoder, |event| Ok(observer.event(event)?))? {}
            break status;
        }
        if caught_up {
            thread::sleep(Duration::from_millis(10));
        }
    };
    decoder.complete()?;
    if !status.success() {
        return Err(format!("Node exited with {status}").into());
    }
    let c = observer.complete();
    println!(
        "  Summary      {} stale / {} checked   |   {} in flight   |   {} incomplete",
        c.stale,
        c.stale + c.current,
        c.overlap,
        c.incomplete
    );
    Ok(c)
}

// Also reap Node on parsing/read failures before dropping the channel file.
struct RunningChild(Child);
impl Drop for RunningChild {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

struct Scratch(PathBuf);
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn demo() -> Result<u8> {
    let cwd = env::current_dir()?;
    let bin = env::current_exe()?;
    let base = [cwd.join("example"), bin.parent().unwrap().join("example")]
        .into_iter()
        .find(|dir| dir.join("drive.mjs").is_file() && dir.join("package-lock.json").is_file())
        .ok_or("run demo in the extracted Ghostepoch directory with example/")?;
    if !base.join("node_modules").exists() {
        eprintln!("First launch: installing pinned demo dependencies in example/ ...");
        #[cfg(windows)]
        let mut npm = {
            let mut cmd = Command::new("cmd.exe");
            cmd.args(["/D", "/C", "npm.cmd"]);
            cmd
        };
        #[cfg(not(windows))]
        let mut npm = Command::new("npm");
        let status = npm
            .current_dir(&base)
            .args(["ci", "--ignore-scripts", "--no-fund", "--no-audit"])
            .status()?;
        if !status.success() {
            return Err("npm ci failed. Check Node 24 and network access.".into());
        }
    }
    let installed: serde_json::Value = serde_json::from_str(&fs::read_to_string(
        base.join("node_modules/hot-hook/package.json"),
    )?)?;
    if installed["version"] != "1.1.0" {
        return Err("demo requires hot-hook 1.1.0".into());
    }
    println!("Ghostepoch  /  Node HTTP + hot-hook 1.1.0   |   price 10 -> 15");
    for (fixed, expected) in [(false, "10"), (true, "15")] {
        // Both copies have the same space in their paths and the same listener cleanup.
        let name = format!(".scenario-{} with space", process::id());
        let dir = base.join(&name);
        fs::create_dir(&dir)?;
        let _cleanup = Scratch(dir.clone());
        let mode = if fixed { "patched" } else { "stock" };
        println!("\n[{mode}] Same cleanup, same directory with a space");
        let status = Command::new("node")
            .current_dir(&base)
            .args(["repro.mjs", "--prepare", &name, mode])
            .status()?;
        if !status.success() {
            return Err("isolated demo setup failed".into());
        }
        let counts = observe(
            &dir,
            "/version",
            &["drive.mjs".into(), expected.into()],
            true,
            transport::DEFAULT_LIMIT,
        )?;
        let expected = Counts {
            changes: 1,
            stale: if fixed { 0 } else { 3 },
            current: if fixed { 3 } else { 0 },
            overlap: 1,
            incomplete: 0,
        };
        if counts != expected {
            return Err(format!("unexpected demo result {counts:?}").into());
        }
    }
    println!("\nPASS   stale responses 3/3 -> 0/3. Both pre-reload requests excluded.");
    Ok(0)
}

#[cfg(test)]
mod cli_tests {
    use super::*;

    fn args(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| (*value).to_owned()).collect()
    }

    #[test]
    fn journal_option_precedes_the_entry_and_target_arguments_are_preserved() {
        let plain = args(&["app.mjs", "--journal-limit-bytes", "0"]);
        let (limit, target) = run_target(&plain).unwrap();
        assert_eq!(limit, transport::DEFAULT_LIMIT);
        assert_eq!(target, plain);
        let configured = args(&["--journal-limit-bytes", "0004096", "app.mjs", "--flag"]);
        let (limit, target) = run_target(&configured).unwrap();
        assert_eq!(limit, 4096);
        assert_eq!(target, &configured[2..]);
        for invalid in [
            args(&["--journal-limit-bytes"]),
            args(&["--journal-limit-bytes", "4096"]),
            args(&["--journal-limit-bytes", "0", "app.mjs"]),
        ] {
            assert!(run_target(&invalid).is_err());
        }
    }
}
