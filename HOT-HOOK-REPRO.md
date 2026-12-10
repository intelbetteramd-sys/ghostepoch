# hot-hook 1.1.0 skips registered dispose callbacks for percent-encoded file paths

**Environment tested** — Node 24.22.3 on Linux x86_64, hot-hook 1.1.0 from npm, in-process ESM reload. The repro adapts [node_http_basic](https://github.com/Julien-R44/hot-hook/tree/252e221943c30d44ded34ce4d4d1ecd65af3dbd9/examples/node_http_basic) to JavaScript and adds an event listener with a disposal callback. The listener and callback are identical in both cases.

## Reproduce without Ghostepoch

From the extracted project root, run these commands. An existing demo install already satisfies the first one.

```sh
npm ci --prefix example --ignore-scripts --no-audit --no-fund
node example/repro.mjs
```

The standalone script uses two isolated copies of hot-hook at the same path containing a space. It spawns Node with `--import hot-hook/register`. The Ghostepoch adapter and Rust executable are not loaded. The first run uses the stock implementation. The second changes just the key conversion in the local package copy, with an added import. It leaves the installed package untouched.

1. A module registers a process-level listener and calls `await import.meta.hot.dispose(...)` to unregister that listener before reload.
2. A client checks that the current module and the listener both return 10. It also starts a delayed request.
3. The client edits the source on disk. It waits for a GET through the dynamically imported, current handler to return 15. Requests stay in one server process during this change.
4. Three subsequent GETs invoke the event. A separate event counts calls to the disposal callback. The old pending request is released last.

**Expected** — one call to dispose and three new responses with 15.

**Observed** — the new module successfully serves 15. With a space in the project path, dispose is skipped and all three new requests return 10. The stale response is sent from `example/src/app.js` line 7. The older request correctly returns 10 in both runs.

## Controls run on Linux without the observer

These additional path controls used a separate harness that recorded the callback and response bodies. Plain paths here mean the entire absolute path had no spaces or non-ASCII characters.

| Path component | Package | Cleanup observed | New responses |
|---|---|---|---|
| `plain-…` | stock | Yes | 15, 15, 15 |
| `space here-…` | stock | No | 10, 10, 10 |
| `русский-…` | stock | No | 10, 10, 10 |
| `space here-…` | local fix | Yes | 15, 15, 15 |
| `русский-…` | local fix | Yes | 15, 15, 15 |

## Why this happens

[Registration](https://github.com/Julien-R44/hot-hook/blob/252e221943c30d44ded34ce4d4d1ecd65af3dbd9/packages/hot_hook/src/hot.ts#L167-L169) stores the callback under `new URL(url).pathname`. For a folder named `demo app`, the key contains `demo%20app`. The [loader](https://github.com/Julien-R44/hot-hook/blob/252e221943c30d44ded34ce4d4d1ecd65af3dbd9/packages/hot_hook/src/loader.ts) uses filesystem paths, including `fileURLToPath` and `realpath`. The [lookup on invalidation](https://github.com/Julien-R44/hot-hook/blob/252e221943c30d44ded34ce4d4d1ecd65af3dbd9/packages/hot_hook/src/hot.ts#L55-L60) therefore receives `demo app`. The two map keys differ. See the [Node URL documentation](https://nodejs.org/api/url.html#urlfileurltopathurl-options).

## Proposed change

Use `fileURLToPath(url)` when registering the dispose callback. The bundled [source patch](hot-hook-dispose.patch) passed `git apply --check` against commit `252e221943c30d44ded34ce4d4d1ecd65af3dbd9` in the earlier investigation. The runtime comparison applies the equivalent change to compiled JavaScript in a disposable copy of the npm package. On 2026-12-10, the same stock/patched HTTP comparison also passed on Windows x64 with Node 24.22.3, both with the native Ghostepoch build and without its observer, including a clean-install path with spaces and Cyrillic characters. The full upstream test suite has not been run. No upstream issue or patch has been submitted.

An upstream regression test could put a dynamically imported boundary under a folder containing spaces or Cyrillic characters, invalidate it, and assert that its registered dispose callback ran exactly once before checking the next event response.
