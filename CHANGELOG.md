# Changelog

Changes follow Semantic Versioning. No release has been published.

## [Unreleased]

### Added

- A 64 MiB observation-journal budget, configurable with `run --probe /path --journal-limit-bytes N entry`. Whole-record admission reserves terminal space, exhaustion fails explicitly with operational exit 2, and handled failures reap the target and clean owned files. Added cross-platform budget, in-flight, exact-boundary and write-failure regressions.

- Reproducible AxiomCAD server overhead benchmark with paired Node-only controls, startup and request distributions, a sustained load run, journal-growth accounting and a cross-platform correctness smoke profile. The initial Windows report documents noisy timings and linear journal growth without making general performance claims.

- A pinned AxiomCAD dev-server fixture validates its unchanged direct HTTP handler with an explicitly added hot-hook integration: real header reload, three CURRENT responses and one deterministically scheduled old IN FLIGHT response, with Node-only controls and preserved MIT provenance.
- Rust CLI with `demo` and `run --probe`, backed by an embedded Node hot-hook adapter.
- Per-request `STALE`, `CURRENT`, `IN FLIGHT` and `UNKNOWN` evidence using script identity and module revisions.
- Real HTTP/HMR comparison of stock hot-hook 1.1.0 and an isolated dispose-path fix.
- Transport regressions covering spoofed, partial, split and binary application logs, corrupt records and abrupt exits.
- Contribution guidelines, architecture decisions, issue templates and cross-platform CI configuration.
- Enforced code, commit, PR-title and branch conventions, with Biome for JavaScript and policy regression tests.
- Working branches require their GitHub Issue number, with a specific exception for Dependabot-authored branches.
- A pinned external tracking-pixel-server fixture verifies real HMR through H3 and an explicit UNKNOWN outcome instead of a false comparable result, with Node-only controls and audited dependency adaptations.

### Fixed

- Journal draining now uses bounded batches and fully drains final backlogs after target exit. Transport failures permanently prevent successful completion; a throwing application exit hook cannot keep Node alive after an unrecoverable observer write failure.
- A target resumed by a throwing normal-exit hook cannot write observations through the closed journal descriptor into a later application file.

- GE-101: application stdout no longer carries observer events. A separate synchronous event journal detects missing, corrupt and truncated observations.
- Commit policy checks read raw headers so Git's display normalization cannot hide malformed whitespace or empty messages.
- External fixture setup canonicalizes temporary paths so old hot-hook sees consistent module and watcher paths on Windows, with an aliased-directory regression.

### Validation

- Native Windows x64 build and real hot-hook demo verified with Node 24.22.3. CI also verified Linux x64, Windows x64 (MSVC) and macOS arm64 with Node 24.22.3, plus Linux with Node 24.11.1. Current results are available in the repository's Actions tab.
