# Observer overhead measurement

This benchmark measures the complete Ghostepoch observation path against a
Node-only hot-hook control. It exercises the real, pinned [AxiomCAD development
HTTP server](../../fixtures/axiom-cad/README.md), serving its original 6,570-byte
HTML page. AxiomCAD has no upstream HMR: both controls use the same explicitly
added dev integration and unchanged upstream request handler. The CAD UI and
production framework workloads are outside this measurement.

## Reproduce

Build the CLI, make Node 24 and npm available on PATH, then run:

```sh
cargo build --locked --release
node scripts/measure-overhead.mjs target/release/ghostepoch --output artifacts/overhead.json
```

On Windows, pass `target/release/ghostepoch.exe`. The default run takes about
three minutes plus dependency installation and setup. Existing report files
are never overwritten. The default destination is a unique JSON file under
`artifacts/`, excluded from Git. Publishing a report is a separate manual step.

The current engine defaults to a 64 MiB journal budget. A full profile can hit
that budget on a faster workload; that is an explicit operational failure, not
a partial successful benchmark. To measure a longer run with an explicit larger
budget, pass `--journal-limit-bytes 268435456` to this script. It forwards the
option before the observed target's entry and records the choice in JSON.
The benchmark's own 512 MiB guard still applies. Without this option it uses
the supplied binary's default, including in CI smoke checks.

For a correctness check, rather than a performance result:

```sh
node scripts/measure-overhead.mjs target/release/ghostepoch --smoke
```

CI runs the smoke profile on every platform and supported Node matrix entry.
It verifies real HTTP/HMR, event counts, complete CLI results and cleanup, with
no latency or throughput threshold. Hosted runner timings are not performance
claims. The full profile is run deliberately on the measurement machine.

## Method

- Install the existing pinned fixture lockfile once with scripts disabled,
  outside timing. Verify the original server, HTML and MIT notice hashes.
- Start a fresh application process for each sample from a canonical temporary
  path. Each process has its own initially empty Node compile-cache directory.
  This measures a cold process, not a cold OS disk cache. Child `NODE_OPTIONS`,
  coverage hooks and compile-cache disabling flags are cleared. Both targets
  must resolve the same physical Node executable as the client.
- Baseline: `node --import hot-hook/register benchmark-server.mjs`. Observed:
  `ghostepoch run --probe /index.html benchmark-server.mjs`. The only additional
  instrumentation in the latter is Ghostepoch. A file watcher handles readiness
  and normal shutdown identically in both; there are no HTTP control routes.
- Startup is parent wall time from spawning the process to completion and
  validation of its first HTTP probe. Readiness-file polling adds up to roughly
  5 ms scheduling resolution. Package installation and workspace preparation
  are excluded; Node startup, hot-hook setup and first handler import are included.
- Five paired samples alternate Node-only/observed order. Each warms up for
  500 ms, measures 2 seconds of stable traffic, changes the module's actual
  `Cache-Control` literal, polls a real probe until it changes, warms up for
  another 500 ms and measures 2 seconds after reload. Editing, probe polling,
  warmup and statistics calculation are outside timed traffic windows.
- Traffic is closed loop: 16 concurrent workers, HTTP/1 keep-alive, no TLS,
  compression or pipelining, `GET /`, on loopback. Every response's status,
  MIME type, cache header and exact original HTML bytes are checked. Latency
  ends when the full body arrives; throughput includes client validation and
  any tail requests needed to finish the window. Every worker must finish.
- Two additional runs measure 60 seconds each after a real reload, observed
  first and then Node-only. These sustained runs establish journal growth and
  completion under load; their fixed order is not a controlled statistical
  throughput comparison. The smoke profile instead uses one pair, 2 workers,
  100 ms warmups, 150 ms windows and 500 ms sustained windows.
- Both processes inherit stdout/stderr redirected to files on the same host.
  Stable traffic has no per-request comparable output before the first reload.
  Post-reload traffic includes the CLI's actual CURRENT output. File output is
  measured; interactive terminal rendering cost is not. This is the complete
  observer cost, including stack collection, synchronous journal writes, Rust
  decoding/polling and output. It does not isolate a particular component.
- Before and after each window, inspect the owned journal's size and final
  sequence. Require exactly two events per successful HTTP request. This waits
  for Node's finish records, not proof that Rust has already decoded them.
  The normal shutdown must then exit 0, compare every post-reload route request
  and remove its journal. Shutdown latency includes pending observer work,
  application/socket shutdown, exit polling and cleanup. It is not a pure
  transport-backlog or polling-latency measurement.

The JSON retains every sample, latency min/median/p95/p99/max, throughput,
journal byte deltas, bytes/request, final file size, stdout/stderr byte counts,
shutdown time, environment, binary SHA-256 and relevant source hashes. A phase's
stdout count is the size delta at its boundaries and can lag Rust processing;
the total after exit is complete. Summaries report distributions of sample
statistics; a median of sample p95 values is not a pooled request p95.

The final journal size is captured before normal exit and excludes the small
end marker written at process exit. The benchmark has a 512 MiB journal guard,
two-million-samples-per-window guard, HTTP timeouts and a target deadline. A
limit, HTTP mismatch, missing event, incomplete comparison or failed exit fails
the run without writing a successful report. These guards are properties of
the benchmark. The current CLI additionally enforces its configured journal
budget, described in [ADR 0002](../adr/0002-bounded-observation-journal.md), and
has no rotation.

The client, target, observer and log files share a machine and its filesystem.
Client CPU, OS cache, background activity, antivirus, power and thermal state
can affect results. No CPU-core affinity, frequency control or filesystem-cache
reset is performed. Five pairs are descriptive samples, not confidence bounds.
Do not treat their ratios as a general production slowdown or absolute server
capacity. A normal shutdown and complete comparison also do not demonstrate
Ctrl+C or force-termination recovery; those remain separate lifecycle work.

## Recorded full run

[Raw JSON, Windows x64, 2026-12-10](windows-node24-2026-12-10.json).
AMD Ryzen 7 5800H, 16 logical CPUs, 15,773 MiB RAM; Windows_NT 10.0.26300;
Node 24.22.3; native Windows GNU release build, Rust 1.100.1. The JSON records
the supplied executable's hash and all relevant source hashes.

Five paired samples, median **[min, max]**. These are sample summaries, not
confidence intervals:

| Metric | Node-only + hot-hook | Ghostepoch |
| --- | ---: | ---: |
| Startup, ms | 746 [272, 971] | 662 [318, 1,107] |
| Stable requests/s | 1,308 [743, 1,960] | 750 [137, 1,545] |
| Stable sample p95 latency, ms | 17.66 [10.68, 42.34] | 35.05 [15.28, 258.24] |
| Post-reload requests/s | 1,137 [466, 1,920] | 944 [178, 1,610] |
| Post-reload sample p95 latency, ms | 21.69 [10.87, 83.29] | 50.45 [14.32, 213.61] |

The large spread and overlapping ranges do not support a precise slowdown
percentage, a startup improvement claim or an attribution to journal writes
alone. In particular, the lower observed startup median is not evidence that
instrumentation makes startup faster. Further performance work needs longer
paired windows, repeated sessions and profiling; none of those are implied by
this initial run.

One sustained post-reload window per mode, each about 60 seconds:

| Metric | Node-only + hot-hook | Ghostepoch |
| --- | ---: | ---: |
| Timed successful requests | 102,202 | 91,455 |
| Requests/s | 1,703.22 | 1,524.06 |
| Request p95, ms | 13.96 | 19.53 |
| Journal growth during window, bytes | 0 | 28,774,194 |
| Journal bytes/request | Not applicable | 314.63 |
| Normal shutdown, ms | 102.86 | 109.65 |

The observed process completed **92,256** HTTP requests including warmup and
probes, with **184,512** journal events, no STALE or UNKNOWN results and CLI exit
0. Its final pre-shutdown journal was 29,019,633 bytes and complete stdout was
5,432,100 bytes. Every body matched the original HTML. The baseline also exited
0, and both removed all owned observation journals. The report retains the same
invariants and all metrics for the ten shorter runs.

## Transport conclusion

The historical uncapped engine measured here grew its journal with request
count without reclaiming it. The sustained window added about 27.44 MiB in one minute. At that specific
measured rate, an hour would project to about 1.61 GiB; this is arithmetic, not
an hour-long measurement. Bytes/request depend on path lengths, script identity
and counter widths, so 314.63 is not a universal event-size contract.

The resulting [bounded policy](../adr/0002-bounded-observation-journal.md) now
fails explicitly at a configured limit. It does not silently truncate the
active journal or claim unlimited session duration. Rotation would still need
an acknowledgement protocol. The raw report above remains immutable historical
evidence for the engine and source hashes it records.

The 60-second run completed with a correct final comparison and about 110 ms
normal shutdown. That does not isolate a polling bottleneck or prove Rust kept
pace at every instant. There is no evidence here to justify changing the 10 ms
polling interval. Measure backlog/CPU with profiling before changing it, and
retain event ordering, completeness checks and stdout isolation in any future
transport design.

## Initial bounded-engine follow-up

[Raw bounded-engine JSON, Windows x64, 2026-12-10](windows-bounded-node24-2026-12-10.json)
records a fresh full 12-process run on the same hardware and Node 24.22.3.
It uses the new admission checks, failure protocol and bounded reader, with an
explicit **268,435,456-byte (256 MiB)** budget for the observed processes:

```sh
node scripts/measure-overhead.mjs target/release/ghostepoch --journal-limit-bytes 268435456 --output artifacts/bounded-overhead.json
```

Use the `.exe` path on Windows. The larger budget permits sustained measurement
without treating cap exhaustion as a successful partial sample; it is not the
product default. Default/minimum/maximum budgets and actual exhaustion are
covered separately by `scripts/test-journal-limit.mjs`. The report retains the
exact configured budget, binary hash, source hashes and every sample. All 12
processes exit 0 and clean their journals.

Five paired samples, medians (descriptive, without confidence bounds):

| Metric | Node-only + hot-hook | Bounded Ghostepoch |
| --- | ---: | ---: |
| Startup, ms | 261.88 | 291.64 |
| Stable requests/s | 2,083.65 | 1,672.89 |
| Stable sample p95 latency, ms | 10.22 | 12.50 |
| Post-reload requests/s | 2,105.37 | 1,833.09 |
| Post-reload sample p95 latency, ms | 9.88 | 10.05 |

The sustained observed window completes **112,482** measured requests in
60,006 ms (1,874.51 requests/s, p95 10.02 ms). It adds **35,445,004 journal bytes**,
or **315.12 bytes/request**. Including warmup and probes, the process verifies
**113,254 responses and 226,508 events**, with a final pre-exit journal of
35,681,511 bytes, complete stdout of 6,684,238 bytes and normal shutdown of
93.60 ms. Every post-reload route response is compared, with no STALE, UNKNOWN
or missing events.

The sustained Node-only window completes 106,023 measured requests (1,766.90
requests/s, p95 13.66 ms), with normal shutdown of 100.30 ms. Its fixed execution
order and shared-machine conditions do not establish that observation increases
throughput. Likewise, comparing this session with the earlier uncapped report
does not establish an optimization: environment/JIT/cache/thermal conditions
are not controlled between sessions. The result demonstrates successful
sustained operation within the explicit budget, not a performance improvement
or removal of linear storage cost. Ordinary records retain their original
shape; counter widths and workload affect average bytes/request.

## Final bounded engine with closed-descriptor protection

[Final bounded-engine JSON, Windows x64, 2026-12-10](windows-bounded-final-node24-2026-12-10.json)
repeats the complete 12-process profile after the guard against a target
resuming after END and reusing the closed journal descriptor. It uses the same
explicit 256 MiB budget, hardware/runtime and workload. Every process exits 0
and removes its owned journal. The raw report records the final source hashes
and executable SHA-256; the earlier bounded report remains a separate snapshot
of its pre-guard engine.

The final sustained observed window verifies **83,018 measured requests** in
60,011 ms (1,383.39 requests/s, p95 17.30 ms), adding **26,106,862 journal bytes**
(314.47 bytes/request). The complete process verifies **83,664 responses and
167,328 events**, with a 26,304,561-byte pre-exit journal, 4,925,172 stdout bytes,
normal shutdown of 126.71 ms and no stale/unknown/missing observations. The
Node-only sustained window verifies 89,670 measured requests (1,494.34 requests/s,
p95 14.84 ms), with normal shutdown of 98.91 ms.

These are additional validation samples, not evidence that the descriptor
guard causes a speedup or slowdown. The control and observed rates both vary
between sessions on this shared machine. All timing, interpretation and
fixed-order limitations above continue to apply. The actual resumed-exit/file
preservation behavior is covered by the dedicated journal regression, rather
than inferred from a normally exiting load run.
