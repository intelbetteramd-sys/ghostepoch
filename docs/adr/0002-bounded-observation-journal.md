# ADR 0002: bound journal storage and fail explicitly on exhaustion

Status: accepted. Date: 2026-12-10. Related issue: [#17](https://github.com/intelbetteramd-sys/ghostepoch/issues/17). Extends [ADR 0001](0001-isolated-event-journal.md).

## Context

The append-only journal isolates observations from application stdout/stderr
and retains synchronous events through ordinary Node exit. Its original design
had no total storage limit. The [initial AxiomCAD server benchmark](../benchmarks/README.md)
recorded 28,774,194 journal bytes for 91,455 measured HTTP responses in about one
minute: 314.63 bytes/request for that workload. A projection at that rate would
reach about 1.61 GiB in an hour; an hour was not measured, and event size is not
a universal constant.

Long development sessions need an explicit disk budget. Losing events while
continuing to display a successful comparison would invalidate arrival-time
references and script history. The existing sequence, ready/end and corruption
checks must remain meaningful. Evidence already printed cannot be retracted
from an inherited terminal stream, so exhaustion must end with an unambiguous
operational error rather than a successful summary.

## Decision

### Budget and command-line contract

Use a finite **67,108,864-byte (64 MiB)** journal budget by default. This is a
bounded default for an experimental local tool, not a promised retention time.
It applies to the complete journal, including framing and terminal records.
It does not bound application logs or other files.

The operator may choose another budget:

```sh
ghostepoch run --probe /version --journal-limit-bytes 268435456 src/index.js [args...]
```

The optional `--journal-limit-bytes N` occurs before the entry script. `N` is an
ASCII decimal integer in the inclusive range `4096..9007199254740991`; leading
zeros are accepted. The upper bound is JavaScript's largest safe integer.
There is no unlimited `0` mode. Invalid values fail
before the target launches. Arguments after the entry script are forwarded to
Node unchanged, including any argument with the same spelling as the option.
The demo uses the default budget.

The parent passes the validated, canonical budget to the embedded adapter.
The adapter removes that internal environment value along with the channel
path before application code runs. It does not trust an inherited application
environment value as an alternative configuration path.

### Whole-record admission and terminal reserve

The Node adapter serializes each observation before writing it. An encoded
record, including its terminating newline, may contain at most **65,536 bytes**.
This size limit concerns observation metadata, not HTTP response bodies.

Reserve **128 bytes** of the configured budget for a terminal control record.
Ready and event records may use only the remaining normal-record budget.
A normal end marker or a terminal failure may use the reserve. Consequently a
run can complete near its normal-record budget without incorrectly rejecting
an end marker that fits in the reserved space.

Before writing any bytes of a record, compare its full wire size with the
remaining admissible budget. Use subtraction from the remaining budget to
avoid rounding an intermediate sum near the maximum supported integer. Do not
truncate a record or retry it later as if it had been observed successfully.
Commit an event's sequence number only after its complete synchronous write.
Partial successful writes advance the byte count by the actual written size.

The cooperating adapter's writes never exceed the configured total budget.
This is a trusted local process protocol: application code can deliberately
write to, replace or corrupt its own journal. The budget is not a security or
filesystem isolation boundary against such behavior.

### Explicit failure protocol

Keep ready protocol version 1 and add a terminal failure record:

```json
{"transport":"failure","sequence":42,"reason":"limit"}
```

`sequence` is the last fully written event sequence. The only reasons are
`limit`, when the next record would exceed the available budget, and `record`,
when its encoded size exceeds 65,536 bytes. The normal end marker and either
failure record fit within the 128-byte reserve.

Enter failed state before writing this terminal record. Once failed, the
adapter emits no further observations or normal end marker. Rust accepts the
failure only after ready, with the expected last sequence and a recognized
reason. It permanently prevents transport completion from succeeding. A
failure before ready, after end or with an invalid sequence/reason remains a
protocol error. Earlier version-1 readers that do not recognize this additive
record fail explicitly rather than interpreting it as successful completion.

Rust reports either:

```text
observation journal limit reached (N bytes)
observation record too large (maximum 65536 bytes)
```

The CLI returns **2**, with no successful `Summary`. This takes precedence over
any earlier stale or incomplete findings. It kills and reaps only the owned
Node target, then closes and removes its owned journal. Existing findings are
partial evidence from a failed run, not a complete diagnostic result.

If a synchronous write throws, makes zero progress or fails after a partial
write, appending another record may produce corrupt JSON or also fail. Mark
the adapter failed, attempt a static write-error message to stderr, and call
the original Node `process.exit(2)` captured before application code runs.
The exit hook skips the normal end marker. A throwing application exit hook can
interrupt the first exit call, so a `finally` block repeats the captured exit
call; the already-entered hooks are skipped. Rust treats a missing or partial
terminal stream as an operational error. An application's exception handler
must not keep an observably failed target running indefinitely.

A normal exit hook can also throw after END has already closed the journal.
Mark the descriptor closed before closing it. Any subsequent record attempt
forces an operational failure instead of writing to a descriptor that an
application file might have reused. A resumed target cannot silently continue
observing through that stale handle.

### Parent validation and scheduling

The Rust reader also rejects a journal whose length exceeds the configured
budget or shrinks below the consumed offset. This detects inconsistent or
modified files; it does not turn the trusted application into a confined one.

Each drain reads a snapshot of the current file end, with at most **256 KiB**
per call. It does not chase a continuously appending writer indefinitely.
Retain partial records across calls, check child status between drains and
avoid the idle sleep while unread snapshot data remains. The idle polling
interval stays at 10 ms.

After the owned child exits, repeatedly drain the final data until EOF and
then require complete protocol validation. This preserves final exit-hook
events and prevents a valid backlog from becoming a false incomplete result.
An early EOF inside the captured snapshot is an explicit read/truncation
error. Application stdout/stderr remain inherited without parsing or rewriting.

## Recovery and alternatives

On exhaustion, reduce traffic or choose an explicit larger budget and start
a fresh run. There is no transparent resume, journal truncation or rotation.
Raising the budget increases the permitted disk cost and does not guarantee a
particular run duration. Forcefully terminating the parent can still leave
its file behind; Ctrl+C and hard-termination recovery remain [issue #5](https://github.com/intelbetteramd-sys/ghostepoch/issues/5).

- An unlimited default retains the demonstrated linear storage growth.
- Silently dropping or truncating records destroys the evidence contract.
- Safe rotation requires a reader acknowledgement/cursor protocol, ownership
  rules and recovery tests. A finite fail-stop budget is the smaller first step.
- Changing the polling interval does not bound disk storage. Existing noisy
  timings do not identify polling as a bottleneck or justify that change.

## Consequences and validation

The policy bounds observer journal writes, rather than making an arbitrarily
long session succeed. An active or in-flight request can be terminated when
the observation budget is exhausted. This failure must remain explicit and
must not be reported as a comparable request result or successful run.

Regression coverage must exercise default/custom budgets, invalid options and
argument forwarding, exhaustion during actual HTTP traffic and while a request
is in flight, exact admission/end boundaries, large and partial records,
write failures, child reaping and preservation of unrelated processes/files.
Existing HMR, stdout-isolation, H3 UNKNOWN and Axiom controls remain required.
Recorded platform results belong in the PR and issue reports.

The recorded benchmark is historical evidence from the uncapped engine. Its
roughly 29 MB final journal is below the new default, but that alone does not
measure the new admission checks or validate their effect under load. Repeat
sustained measurements before claiming a performance improvement. The budget
does not change request-arrival comparisons, script identity or UNKNOWN rules.
