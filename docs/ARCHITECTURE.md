# Architecture

Ghostepoch compares the code that answered a new HTTP request with the module version established by an earlier successful probe. It does not infer a reload from a disk edit or a loaded script alone.

## Components

```text
Node HTTP app → embedded adapter → temporary event journal → Rust observer → CLI findings
     └──────────── inherited stdout / stderr ────────────────────────────→ terminal
```

- `src/main.rs` launches Node, embeds the adapter as a data URL, manages the child and implements the CLI/demo.
- `adapter/observe.mjs` subscribes to Node HTTP diagnostics, records request arrival, and captures the direct `response.end(body)` caller.
- `src/transport.rs` creates the journal, reads framed records while Node runs and validates transport completeness.
- `src/observe.rs` owns request/server state and classifies completed responses.
- `example/` supplies an independently checking HTTP client and reproducible application. Temporary wrappers keep source files and installed hot-hook intact.

## Evidence model

Each request records the active writer at arrival. A successful GET to the configured probe can establish or advance a server's active module. The writer consists of source file, hot-hook revision, V8 script ID and response call site. Only an exact script identity previously observed on a successful probe can be retired and later classified as stale.

An old request completing after reload remains `IN FLIGHT`. A writer from another module, an unconfirmed revision, a failed/empty probe or an ambiguous script transition cannot establish a trustworthy comparison and yields `UNKNOWN`. The response line is evidence of sending, not evidence of where a stale reference was created.

## Transport and lifecycle

The parent exclusively creates a temporary file before spawning Node. Node opens it for append and synchronously emits newline-delimited UTF-8 JSON records. A ready marker declares protocol version 1; each event has a consecutive sequence number; the exit hook writes an end marker with the final count. No application output is parsed.

The adapter admits whole records within a 64 MiB total journal budget by default,
configurable with `run --probe /path --journal-limit-bytes N entry [args...]`.
Its 64 KiB record limit includes the wire newline. Ready/events leave 128 bytes
for a terminal end or failure record; event sequence numbers commit only after
complete writes. Exhaustion emits a terminal failure with the last sequence.
The legacy Rust reader's per-record limit excludes the newline; the cooperating
writer uses the stricter wire bound.

The parent retains partial records and reads at most 256 KiB from a captured EOF
per drain, checking child status between batches. It sleeps 10 ms when caught
up, then fully drains after child exit and requires complete protocol validation
before reporting success. Failure poisons completion and returns operational
exit 2 without a successful Summary. Invalid, oversized or truncated data also
fails explicitly. The parent kills and reaps only its owned target before
closing and removing its journal, including handled failures through RAII.

The budget bounds cooperating observer writes, not arbitrary deliberate file
tampering by a trusted local application or application logs. No truncation or
rotation hides lost events. A write failure that cannot carry its terminal
record forces Node to exit nonzero, even if an application exit hook throws.
A closed-descriptor guard also prevents a resumed target from writing records
into an application file that reused the journal's descriptor after END.
Forced termination of the parent can still leave its file behind; stronger
interruption handling remains open. See [ADR 0001](adr/0001-isolated-event-journal.md)
and the [bounded-storage policy](adr/0002-bounded-observation-journal.md).

## Demo controls

Both cases use the same path with a space, application and disposal callback. Only the key conversion in a temporary hot-hook copy changes. The HTTP client checks 10 → 15 independently. Expected totals across both cases: 3 `STALE`, 3 `CURRENT`, 2 `IN FLIGHT`, 0 `UNKNOWN`, dispose calls 0 → 1. A separate Node-only run verifies the same behavior without the adapter.

## Change policy

The [external H3 fixture](../fixtures/tracking-pixel-server/README.md) is a negative compatibility control: its HTTP client proves a real header reload, while the H3 response helper yields `UNKNOWN` and CLI 3. It preserves the upstream source revision and license, documents every dependency/runtime adaptation and checks both hot-hook versions with Node-only controls. It does not broaden the direct-writer adapter's support claim.

Preserve uncertainty when adding support. A new adapter or response style requires a minimal reproduction, a false-positive counterexample and explicit failure behavior. Record consequential architectural changes as ADRs before broadening compatibility claims.
