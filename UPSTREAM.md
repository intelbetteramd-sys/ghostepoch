# Independent test with the upstream TypeScript example

For an independent project's supported direct writer, see the
[AxiomCAD dev-server integration](fixtures/axiom-cad/README.md). The TypeScript
runs below remain controlled hot-hook examples.

The command under test was `ghostepoch run --probe / src/index.ts`. The application did not import the demo driver or the Ghostepoch adapter.

[Upstream source and exact revision](https://github.com/Julien-R44/hot-hook/tree/252e221943c30d44ded34ce4d4d1ecd65af3dbd9/examples/node_http_basic) · Linux x64 · Node 24.22.3 · hot-hook 1.1.0 · ts-node 10.9.2 · TypeScript 5.9.3.

## Control

I copied the original `src/` and `tsnode.esm.js` into an isolated directory. I kept the original `hotHook.boundaries` and replaced the monorepo workspace dependencies with the versions above plus `@types/node@24.10.1`. The standalone tsconfig used `target: ES2022`, NodeNext for module and moduleResolution and `ts-node.transpileOnly: true`. I loaded the upstream ts-node bootstrap with `NODE_OPTIONS=--import=./tsnode.esm.js`.

I requested `/` and `/cached` before and after editing the string in the original `src/app.ts` from `Hello, world!` to `Hello, edited!`. The unmodified router resolves the newest handler for both paths. The control run produced the following result.

```text
RELOADED    #3 GET /  g0 -> g1  src/app.ts:9 handler()
CURRENT     #4 GET /cached  g1  src/app.ts:9 handler()
updated Hello, edited! Hello, edited!
```

## Deliberately retained reference

For a second run I added one module-level `let cached: any` to `src/index.ts` and inserted the following branch in the server callback immediately before its original call to `app.default(request, response)`.

```ts
if (request.url === '/cached') {
  cached ??= app.default
  return cached(request, response)
}
```

I repeated the same four HTTP requests and the same file edit. The unmodified `/` path served the edited text, then the new request to `/cached` was answered by the old code.

```text
RELOADED    #3 GET /  g0 -> g1  src/app.ts:9 handler()
STALE       #4 GET /cached  g0 answered, g1 active at arrival  src/app.ts:9 handler()
updated Hello, edited! Hello, world!
```

The line number is the source-mapped call to `response.end()`. It is not the site where the reference was retained. These are controlled reproductions. The original router contained no such deliberate cache. The standalone ts-node loader emitted a deprecation warning for the fs.Stats constructor on this Node release.

## Independent application: H3 tracking-pixel-server

The [pinned external fixture](fixtures/tracking-pixel-server/README.md) uses an existing application, rather than a handler deliberately made stale for this project. A loopback client observes a real hot reload of its HTTP response header and independently checks the unchanged image body. The Node-only control exits 0; Ghostepoch exits 3 with `UNKNOWN ... no direct hot-hook writer` because H3 sends the response outside the directly observed module.

Windows checks passed with hot-hook 0.4.0 and 1.1.0, both with the upstream dependency versions and with the audited dependency adaptation committed as the fixture. The committed tests and CI use the audited versions. This verifies a limitation and the absence of a false comparable result. The direct-writer integration below provides a separate supported case.

## Independent direct writer: AxiomCAD development server

The [pinned fixture and Windows transcript](fixtures/axiom-cad/README.md) preserve
AxiomCAD's MIT-licensed `serve.mjs` at commit
`817b75edfd330cb4346d941528928b7ef0c46eef`. Its real handler reads files and
directly sends their bytes at `serve.mjs:30`. Both Node-only and Ghostepoch runs
observe the actual `Cache-Control` change and identical expected bodies.
Ghostepoch reports three CURRENT responses, one old IN FLIGHT response and no
STALE or UNKNOWN results, exiting 0.

The fixture explicitly adds hot-hook because upstream has no HMR. Only the
listen/export and signal bootstrap changes in temporary copies; the request
handler is preserved. A request-local driver barrier selects the old module
before reload and releases that request afterward. This is a deterministic
overlap test, not an upstream defect or existing hot-hook adoption. The CAD UI
is outside the test. The fixture README documents all adaptations, provenance,
request order, source hashes and unsupported cases.
