# Independent direct-writer integration: AxiomCAD

For reproducible startup, request and journal-growth measurements of this
component, see the [overhead benchmark](../../docs/benchmarks/README.md).

This fixture exercises the actual development HTTP server from
[wieslawsoltes/AxiomCAD at 817b75edfd330cb4346d941528928b7ef0c46eef](https://github.com/wieslawsoltes/AxiomCAD/tree/817b75edfd330cb4346d941528928b7ef0c46eef).
Its asynchronous file handler directly calls `res.end(bytes)` at `serve.mjs:30`.
The original [server](upstream/serve.mjs), [HTML entry page](upstream/index.html)
and [MIT license](upstream/LICENSE) are preserved verbatim. This tests that
server component serving its original HTML and one generated file, not
the CAD interface, renderer, full application build or a production deployment.

AxiomCAD does **not** use hot-hook upstream. This fixture adds an explicit dev
integration with hot-hook 1.1.0; it is not evidence of upstream adoption or an
existing AxiomCAD stale-handler defect. No stale bug is injected or claimed.

## Reproduce

Use the repository's supported Node 24 version and npm on PATH:

```sh
cargo build --locked --release
node scripts/test-external-axiom.mjs target/release/ghostepoch
```

On Windows, use `target/release/ghostepoch.exe`. The script needs npm registry
access, verifies source hashes, installs the lockfile with scripts disabled,
generates disposable files and runs identical Node-only and observed controls.
It uses a canonical physical temp path, an isolated compile cache and a random
loopback port, then removes its copies and checks journal cleanup. It does not
edit the vendored files, installed hot-hook, detector or original project.

## Exact adaptations and probe contract

- The temporary copy replaces the upstream `server.listen(...)` statement with
  `export { server };` and removes its SIGINT/SIGTERM process-exit registration.
  The driver owns the socket and process lifecycle. Every byte through the end
  of the original request handler is asserted unchanged at setup.
- The driver owns one stable HTTP server. For each request, it dynamically
  imports `serve.mjs` and dispatches to that revision's real Node request listener.
  No response methods are wrapped by the fixture and no observation events are
  synthesized. Ghostepoch's own adapter observes the real `end()` call.
- A private test manifest declares `./serve.mjs` a hot-hook boundary. No other
  runtime dependency is needed; the fixture pins and audits hot-hook 1.1.0.
- The server serves its original `index.html` from upstream. The driver also
  generates a 1 MiB `large.html` filled with ASCII `A`. Browser JavaScript,
  stylesheets and other CAD assets are not loaded or executed by this test.
- `GET /index.html` is the probe: the real handler directly sends a successful
  body from the same module as both other paths. Independent HTTP assertions
  check every body and the `Cache-Control` header; the detector reads neither.

Request order in **each** fresh process:

1. Probe `/index.html`: original HTML bytes and MIME type, header `no-store` (baseline).
2. Begin `/large.html` and select the old module. A request-local driver barrier
   holds dispatch before the real handler runs. This explicit scheduling device
   makes overlap deterministic without altering the upstream handler; it is
   not an upstream latency feature or a retained reference used for new requests.
3. Edit the real module's header literal from `no-store` to `no-cache`. Poll the
   probe until the actual response header changes; hot-hook performs the reload.
4. Send three new `/` requests and assert the original HTML bytes and new header.
   Assert the old response has not finished yet.
5. Release the old request. Assert its **old** header, complete 1 MiB length and
   SHA-256 body digest. The request arrived before reload and its writer is old;
   Ghostepoch must classify it as `IN FLIGHT`, never `STALE`.

The probe can be polled several times before the watcher reloads. Request IDs
and script IDs can vary; counts, header transition, bodies, call site and exit
codes are mandatory assertions. The test fails on timeout, missing reload,
false stale/unknown results, missing observations or a body mismatch.

## Recorded results and limits

The [actual sanitized Windows transcript](results/windows-node24.txt) was recorded
on 2026-12-10 with Node 24.22.3 and a native Windows x64 Ghostepoch build. Both controls exit 0.
The observed run has `CURRENT 3`, `IN FLIGHT 1`, `STALE 0`, `UNKNOWN 0`, with the
actual writer at `serve.mjs:30`. CI runs the same fixture on Linux, Windows and
macOS, including the minimum Node 24.11.1 on Linux.

No false positive or unsupported-writer result occurred in this supported case.
The separate [external H3 fixture](../tracking-pixel-server/README.md) retains
the real unsupported-helper `UNKNOWN` control. Successful results here do not
establish general framework compatibility, prove a natural stale defect, or
validate streaming, HEAD, failed responses, multiple writers or the CAD UI.

An initial backpressure experiment paused a client's large response. On local
Windows, the server's `finish` event occurred before the edit for both 16 MiB
and 64 MiB bodies, so it did **not** establish overlap. That approach was rejected;
the committed scenario uses the explicit request barrier above. No detector
semantics were changed to obtain these results.

## Provenance

SHA-256, enforced by the runner before any adaptation:

```text
45924220def768afc9e73be6dc0356fa02138ab0a374eb2a0677556c6155218b  serve.mjs
289213cff05b67995a56a56557bbe33ca05efb8256c5a413c2a045f5515a74aa  index.html
4bda6b852000c8561f953baa19785337d6114f51d7d17ffab669ab1b90d4e932  LICENSE
```

Upstream copyright: 2026 Axiom CAD contributors, MIT. The fixture driver and
runner are original Ghostepoch code under MIT OR Apache-2.0. Preserve the
separate upstream notice when copying the server.
