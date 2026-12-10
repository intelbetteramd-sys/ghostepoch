# Development and repository policy

## Workflow

Use Conventional Commits and SemVer. Substantial work belongs in a feature branch and a pull request, linked to a focused issue and milestone. Keep the public roadmap and Unreleased changelog accurate. Architectural changes need an ADR. Never force-push shared history or publish private context, credentials, personal paths or local build files.

The `main` protection requires a pull request, `CI required` and `Conventions` checks against an up-to-date branch, resolved conversations, linear history, and no force pushes or deletion. A solo maintainer needs no second approval. Squash merges keep the main history focused. See the [code, commit and branch rules](CONVENTIONS.md). Repository settings, rather than this document alone, enforce these rules.

Protected branches are [available for public repositories on GitHub Free](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches); a paid plan is not needed for this public repository.

## CI scope and cost

Every matrix entry runs `scripts/test-journal-limit.mjs`: real HTTP budget
exhaustion, old in-flight traffic, exact byte/wire boundaries, partial and
terminal write failures, argument validation and owned-process/file cleanup.
Its syscall trace observes actual journal writes without synthesizing events.
The optional `--legacy-control` run requires the pinned historical Git object;
ordinary CI has no history dependency.

Every matrix entry runs the [overhead benchmark's smoke profile](benchmarks/README.md)
to verify HTTP/HMR correctness, complete event counts and cleanup. Full load
measurements run manually with recorded hardware and methodology; CI enforces
no performance thresholds and publishes no benchmark artifacts.

The [AxiomCAD direct-writer integration](../fixtures/axiom-cad/README.md) also
runs in every matrix entry, with Node-only and observed controls. It asserts a
real header reload, three CURRENT responses, an explicitly scheduled old
IN FLIGHT response and no false STALE or UNKNOWN results. Its pinned source
hashes and MIT notice are preserved; its lockfile is included in dependency audits.

The CI matrix builds and tests Linux, Windows and macOS with current Node 24, plus Linux with the minimum Node 24.11.1. Formatting and Clippy run once. Every matrix entry runs unit tests, transport regressions, the real HMR demo and the independent Node-only control, plus an [external H3 application fixture](../fixtures/tracking-pixel-server/README.md) that must remain explicit about unsupported writers. Windows additionally checks a clean install in a path containing spaces and Cyrillic characters.

Dependency audits run for lockfile changes and weekly using RustSec and npm audit. Dependabot groups weekly updates. hot-hook stays pinned to 1.1.0 because it is the reproduction target; changing it requires revalidating the controls. Vulnerability alerts remain relevant even for intentionally pinned dependencies.

Workflows use read-only repository permissions, commit-pinned actions, timeouts and cancellation of superseded runs. They use standard hosted runners, no paid services and no binary artifact uploads. Standard hosted runs in public repositories are [free under GitHub's published billing policy](https://docs.github.com/en/billing/concepts/product-billing/github-actions). Re-evaluate cost and permissions before changing repository visibility or runner class.

## Release boundary

CI verifies builds. It does not publish binaries, tags, GitHub Releases or packages. `publish = false` remains set. Follow [release preparation](RELEASING.md) and obtain explicit maintainer authorization before publication.

## Documentation references

The concise problem-first README, explicit installation paths and documented contribution expectations take inspiration from established Rust tools such as [ripgrep](https://github.com/BurntSushi/ripgrep) and [fd](https://github.com/sharkdp/fd). Ghostepoch makes no comparable adoption or performance claim. Its own limitations and validation results determine what it promises.
