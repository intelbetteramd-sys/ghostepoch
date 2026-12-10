# External H3 application fixture

Source: [davidmyersdev/tracking-pixel-server](https://github.com/davidmyersdev/tracking-pixel-server), commit [c9dad00e32b5614d13c993b6f6283773ecb1899c](https://github.com/davidmyersdev/tracking-pixel-server/tree/c9dad00e32b5614d13c993b6f6283773ecb1899c). The upstream source and MIT license are preserved verbatim in `upstream/`. Copyright remains with David Myers. The application predates this fixture; it is not a generated example of a stale-handler bug.

## Purpose

The upstream app dynamically imports a TypeScript pixel handler using hot-hook and returns a Buffer through H3's `toNodeHandler`. It does not directly call Node's `response.end` from the hot module. This fixture verifies that real HTTP reloads still work and that Ghostepoch returns explicit incomplete evidence instead of a false `CURRENT` or `STALE`.

This is a negative compatibility result. It does not establish support for H3, nor does it confirm a stale response or a memory leak in the upstream application.

## Adaptations

The test copies source into disposable directories. It changes the fixed port to an ephemeral port, binds to loopback and exports the server handle for shutdown. The driver makes synthetic loopback requests with a fixed test cookie/user-agent, changes the `Content-Type` literal from `image/gif` to `image/png`, and waits for that exact wire-level change. It checks status 200 and the original 68-byte body; no synthetic observer events are injected.

Temporary paths are resolved to physical paths before launching Node. On Windows, an 8.3 TEMP alias or a directory junction can give old hot-hook a different module-graph key from the watcher's path, causing a failed reload or a missing-node error. CI exposed this with hot-hook 0.4.0; a controlled Windows junction reproduced a failed reload locally. `scripts/test-external-h3-paths.mjs` retains that aliased-directory regression. This normalizes test setup without patching hot-hook or weakening the HTTP reload assertion.

Only `h3`, `nanoid` and `hot-hook` are needed to run the app with Node 24's TypeScript support. The upstream Vite build and TypeScript development tools are omitted. Each lockfile pins its dependency tree. Tests compare hot-hook **0.4.0**, as resolved in the upstream lockfile, and **1.1.0**, the adapter's verified demo version.

The original source revision pins H3 2.0.1-rc.5 and resolves nanoid 5.1.6. An isolated Windows run with those versions confirmed reloads and CLI exit 3, but npm audit reports known advisories. The committed fixtures use **H3 2.0.8** and **nanoid 5.1.16** instead; their npm audits passed on 2026-12-10. This dependency change is explicit: the committed test is an adaptation of the upstream application, not an unchanged reproduction of its dependency tree. See the [H3/srvx advisory](https://github.com/advisories/GHSA-p36q-q72m-gchr) and [nanoid advisory](https://github.com/advisories/GHSA-28wg-ghj8-5hjv).

## Run

From the project root after building Ghostepoch, with Node 24 and npm available:

```sh
node scripts/test-external-h3.mjs target/release/ghostepoch
```

On Windows pass `target/release/ghostepoch.exe`. The script installs dependencies with `npm ci --ignore-scripts` in temporary directories, tests both versions with and without the observer, then removes the copies. It needs npm registry access or a suitable cache. Never run the driver directly against the vendored source: the driver edits its working copy.

Expected: four passing checks. Node-only runs exit 0; observed runs return CLI 3 with `UNKNOWN ... no direct hot-hook writer`, zero comparable/stale results and a confirmed HTTP header change. The number of probe retries can vary with watcher timing. Raw application tracking logs are not printed by the wrapper.

## Source integrity

The wrapper verifies SHA256 before making a copy:

| File in upstream/ | SHA256 |
| --- | --- |
| src/index.ts | a8e98f1e63ffee09463d11b3db2f63bb0d942652f49aa2d7357ed5a338f636bc |
| src/pixel.ts | 15ccf0a1623e41b8adf2a6eed870dca31381ef2354ff3e4069de062f052920e9 |
| LICENSE | 844cfb6d6654fd135074a7bd81217209b7b2c4618f9510218608f4d1bbac4461 |

Keep the upstream files' formatting and license intact. Any future upstream update must name a new revision and re-establish the controls.
