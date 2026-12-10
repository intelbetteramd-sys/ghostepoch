# Ghostepoch

**The reload worked. Which handler answered?**

Catch a **new HTTP request answered by old code** after a Node.js hot reload.

[![CI](https://github.com/intelbetteramd-sys/ghostepoch/actions/workflows/ci.yml/badge.svg)](https://github.com/intelbetteramd-sys/ghostepoch/actions/workflows/ci.yml)
[![Security](https://github.com/intelbetteramd-sys/ghostepoch/actions/workflows/security.yml/badge.svg)](https://github.com/intelbetteramd-sys/ghostepoch/actions/workflows/security.yml)
![Status: Experimental](https://img.shields.io/badge/status-experimental-orange)
![License: MIT OR Apache-2.0](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue)

**Experimental / Early Development.** A working, narrow CLI prototype. Interfaces may change. No package or binary release has been published.

![A hot reload changes the price to 15. A stale listener still replies 10 until dispose removes it.](demo.gif)

The 15-second animation condenses a [recorded run](demo-output.txt). The price comes from an independent HTTP client. The Rust detector never reads response bodies.

```text
RELOADED    #4 GET /version  g0 -> g1  src/app.js:26 handler()
STALE       #5 GET /quote  g0 answered, g1 active at arrival  src/app.js:7 quote()
IN FLIGHT   #3 GET /slow  began on g0, finished on g0 after reload
```

The probe confirms the new module. A later request still gets the old code; the earlier `/slow` request is correctly excluded.

## Quick start

Install [Rust](https://rustup.rs/) and **Node.js 24.x, version 24.11.1 or later**, including npm. Then:

```sh
git clone https://github.com/intelbetteramd-sys/ghostepoch.git
cd ghostepoch
cargo run --locked --release -- demo
```

The first launch installs pinned example dependencies with `npm ci --ignore-scripts`. It needs npm registry access. The demo edits disposable copies and checks real HTTP responses. The native Windows x64 build was verified with Node 24.22.3; the earlier prototype was also tested on Linux x64.

## Installation

```sh
cargo build --locked --release
```

The executable is `target/release/ghostepoch` on Unix or `target\release\ghostepoch.exe` on Windows. Run it from this checkout for `demo`. The standalone executable embeds its adapter and can run from another application's root. Published downloads and `cargo install ghostepoch` are not available yet. `rust-toolchain.toml` pins the build toolchain.

## What happens

The demo adapts the [official hot-hook HTTP example](https://github.com/Julien-R44/hot-hook/tree/252e221943c30d44ded34ce4d4d1ecd65af3dbd9/examples/node_http_basic) to JavaScript. The app dynamically imports the handler per request. This demo adds a price listener with a proper dispose callback. hot-hook 1.1.0 can miss that callback when the project path contains a space. [Reproduction and proposed patch](HOT-HOOK-REPRO.md). See the [upstream MIT notice](example/LICENSE.hot-hook.md).

1. A GET to `/version` goes through the current module. The server starts a separate `/slow` request and blocks it on an event.
2. The driver edits `src/app.js` on disk in a temporary copy. The real hot-hook watcher invalidates the module. A successful probe now returns 15 instead of 10 in the same process.
3. Three new GETs to `/quote` emit an event. The first registered listener ends the response. The CLI identifies the exact script that called `response.end(body)` for each request.
4. The driver releases the pre-existing request. It returns 10 and is classified as `IN FLIGHT`.
5. A fresh process repeats the same sequence in the same directory. Only the isolated copy of hot-hook changes. The second run uses fileURLToPath(url) to key the dispose callback. No project dependency is patched in place. Both runs register the same cleanup.

```js
await import.meta.hot.dispose(() => {
  process.off('shop:quote', quote)
  process.emit('shop:disposed')
})
```

The demo expects three stale responses on the stock package, zero with the local patch, and one overlapping request in each run. The client independently checks all response bodies. A failed comparison or missing observation fails the demo.

## Usage

Use a local Node HTTP/1 app that already has `hot-hook` installed with its boundaries configured. Launch from that project's root. Ghostepoch preloads its observer and `hot-hook/register`.

```sh
/path/to/ghostepoch run --probe /version src/index.js
```

Replace `/version` with a GET route that reliably returns a response directly from the currently selected version of the **same module** as the route under investigation. The route name is configurable. The app needs no Ghostepoch imports.

Each run has a **64 MiB observation-journal budget** by default. To choose a larger budget, place `--journal-limit-bytes N` before the entry script; this example allows 256 MiB:

```sh
/path/to/ghostepoch run --probe /version --journal-limit-bytes 268435456 src/index.js
```

`N` must contain only decimal ASCII digits and be between `4096` and `9007199254740991`, inclusive. Leading zeros are accepted; `0` does not disable the limit. Arguments after the entry script are passed to the application unchanged. The budget covers journal records, including framing and control records; it does not limit application stdout/stderr or store response bodies.

If the next observation cannot fit, Ghostepoch reports `observation journal limit reached (N bytes)`, exits **2**, stops and reaps its own Node target, and removes its journal. Earlier findings are partial evidence; there is no successful `Summary`. Reduce traffic or choose an explicit larger budget and start a fresh run. The journal is never silently truncated, rotated or resumed. See the [bounded-journal decision](docs/adr/0002-bounded-observation-journal.md) for record limits and failure handling.

1. Request the probe and the route to test.
2. Edit the module. Request the probe again until the new response and `RELOADED` appear.
3. Request the suspect route. Read the result and the call site. A line points to the version that sent the response. The file on disk may already have changed.

## How it works

The small Node adapter uses [http.server.request.start](https://nodejs.org/docs/latest-v24.x/api/diagnostics_channel.html) to assign local request numbers. It wraps each response's `end` method and uses [getCallSites](https://nodejs.org/api/util.html) to read the direct caller. A successful finish and an explicit probe route establish a reference version per server. Rust matches the file, V8 script ID and hot-hook revision against the state recorded **at arrival**. Only a previously observed and superseded script can trigger `STALE`. A source map is used for line numbers when it points to the same file.

- `STALE` means an older observed script sent the body after a successful probe of a newer one. Intentional coexistence is possible. The result alone cannot identify a leaked subscription or its registration site.
- `CURRENT` means the observed writer matches the active revision at arrival. `IN FLIGHT` means the request had started on the older version. `UNKNOWN` marks an unverified result.
- This is a narrow development prototype for one process, a single direct response writer, and one probed module per server. A probe cannot establish the global state of every route. Streaming, framework-level response helpers, other runtimes and worker processes are outside this test. A cached probe can hide a reload.
- Events use a separate temporary journal with synchronous writes, sequence numbers and start/end markers. Application stdout and stderr are inherited without parsing or rewriting. Missing or corrupt records fail explicitly. Observer writes obey the configured byte budget; an encoded record larger than 64 KiB also fails explicitly. Normal and handled-error exits remove the journal after Node exits; forcefully terminating the CLI can leave it behind. See the [architecture](docs/ARCHITECTURE.md), [transport decision](docs/adr/0001-isolated-event-journal.md) and [budget policy](docs/adr/0002-bounded-observation-journal.md).
- This is a trusted local development tool. Paths and routes are displayed without query strings; response bodies are not recorded. Journal storage grows with requests until normal exit or an explicit budget failure. The cap governs cooperating observer writes, not an application deliberately modifying its journal. An [initial independent-server benchmark](docs/benchmarks/README.md) records startup, HTTP cost and a 60-second load run of the earlier uncapped engine; it does not establish performance on large applications or long development sessions. The CLI does not use heap snapshots, coverage counters, a debugger port or a cloud service.
- For a normally exiting target, `run` returns 0 for a complete comparison without detected stale replies, 1 for stale replies, 2 for operational errors, 3 for incomplete observations. Journal-budget or record-size exhaustion is an operational error with exit 2, even if stale or incomplete findings were printed earlier. Interrupting a long-running server is outside this exit-code contract. `demo` returns 0 only when both expected scenarios pass.

## Verify

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run check
npm run test:conventions
npm ci --prefix example --ignore-scripts --no-audit --no-fund
cargo fmt --all -- --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
cargo build --locked --release
node scripts/repro-stdout.mjs target/release/ghostepoch
node scripts/test-transport.mjs target/release/ghostepoch
node scripts/test-journal-limit.mjs target/release/ghostepoch
node scripts/test-external-h3.mjs target/release/ghostepoch
node scripts/test-external-axiom.mjs target/release/ghostepoch
./target/release/ghostepoch demo
```

See [an independent TypeScript run](UPSTREAM.md) for the unmodified example and a second reproduction with an intentionally cached handler. The source archive does not include a published package or npm dependency tree.

On Windows, pass `target/release/ghostepoch.exe` to the Node scripts and run `.\target\release\ghostepoch.exe demo`. An additional clean-install check is available as `pwsh -NoProfile -File scripts/Check-Windows.ps1 -BinaryPath target/release/ghostepoch.exe`. It covers a path with spaces and Cyrillic characters without changing execution policy.

## Compared with other approaches

| Approach | What it helps establish | What Ghostepoch adds in its supported scope |
| --- | --- | --- |
| Application logs | Values and paths the app explicitly logs | A per-request comparison with the probed module and observed writer |
| Reload notifications | That code was invalidated or reloaded | Whether a later request was answered by a known old script |
| Heap snapshots / listener inspection | Retained references and listener counts | Evidence that old code actually sent a particular response |
| Inspector coverage | Which scripts ran | Request-arrival timing to exclude an older in-flight request |

These are complementary techniques. Ghostepoch does not identify every retained reference, prove a memory leak or replace a debugger.

## Compatibility

| Area | Current scope |
| --- | --- |
| Runtime | Node.js 24.x, starting at 24.11.1 |
| Adapter | hot-hook 1.1.0, ESM, Node HTTP/1 |
| Local verification | Windows x64, Node 24.22.3, native Rust build; earlier prototype tested on Linux x64 |
| Verified CI | Linux x64, Windows x64 (MSVC), macOS arm64 with Node 24.22.3; Linux also with Node 24.11.1 ([run](https://github.com/intelbetteramd-sys/ghostepoch/actions/runs/48530224835)) |
| TypeScript | [Controlled upstream example](UPSTREAM.md); [external H3 application](fixtures/tracking-pixel-server/README.md) correctly reports UNKNOWN; no general framework compatibility claim |
| Independent direct writer | [AxiomCAD dev-server fixture](fixtures/axiom-cad/README.md): actual file handler, explicitly added hot-hook integration; 3 CURRENT, 1 IN FLIGHT, no false STALE or UNKNOWN |

Workers, Express/Fastify response helpers, HTTP/2 and other runtimes remain unverified. Read the limitations above before interpreting a finding.

## Roadmap and contributing

Follow the [public roadmap](ROADMAP.md) and [issues](https://github.com/intelbetteramd-sys/ghostepoch/issues). The next priorities are transport lifecycle hardening, measured overhead and further independent integrations. More adapters and a GUI are not current commitments.

Small reproductions, compatibility reports, tests and documentation improvements are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md), the [Code of Conduct](CODE_OF_CONDUCT.md) and [security reporting policy](SECURITY.md). If this helps you diagnose a reload bug, a reproducible report is especially useful; a star helps others find the project.

## License

Original code is licensed under **MIT OR Apache-2.0**, at your option: [MIT](LICENSE-MIT) / [Apache-2.0](LICENSE-APACHE). Third-party code retains its notices; see [THIRD-PARTY.txt](THIRD-PARTY.txt) and the [hot-hook example license](example/LICENSE.hot-hook.md).
