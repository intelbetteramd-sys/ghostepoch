# ADR 0001: isolate observation events in a synchronous journal

Status: accepted. Date: 2026-12-10. Related defect: GE-101.

## Context

The initial adapter wrote `@ghostepoch ` JSON records to application stdout. A preceding partial log made the request-start event unrecognizable. A subsequent finish caused `finish without request`. Application logs could also imitate protocol records. Changing a prefix or adding line breaks would not isolate these streams.

The transport must work on Windows and Unix and retain final events even when the target calls `process.exit()`. It must report missing observations as failure, preserve raw application output and clean up after handled failures.

## Decision

Use a parent-created temporary event journal with synchronous Node writes and live parent reads. Pass its path only to the initial target process, then remove the environment entry. Require a versioned ready record, consecutive event sequence numbers and an exit-hook end record containing the final sequence. Bound individual records and reject corruption or trailing data. Inherit stdout and stderr directly. Kill and reap the target on read/parse errors before removing the journal.

The parent creates the file exclusively; on Unix it requests mode 0600. On Windows it inherits the user's temporary-directory ACL. This protocol assumes a trusted local application.

## Alternatives

- Stdout or stderr framing cannot prevent collisions with application output.
- An extra inherited pipe needs platform-specific handle management in this small Rust/Node implementation.
- An asynchronous loopback socket is portable, but forced Node exit can drop buffered writes unless process-exit behavior is changed.

The journal keeps the implementation within the existing standard-library and serde dependencies and does not replace the target's exit function.

## Consequences

Synchronous disk writes add overhead. The original implementation had no total
storage bound; [ADR 0002](0002-bounded-observation-journal.md) adds an explicit
budget and terminal failure without changing stdout isolation or request
evidence. Idle reads poll at 10 ms. Hard termination of the parent can leave a
temporary file. The file is not a security boundary against deliberate tampering.

The [initial independent-server benchmark](../benchmarks/README.md) records
startup/HTTP distributions and a sustained Windows run. That run added about
27.44 MiB of journal data in one minute, confirming the need for a bounded
storage policy before long-session recommendations. Its noisy timings do not
isolate a polling bottleneck or justify changing the interval. This evidence
led to the bounded fail-stop policy in ADR 0002. Rotation remains future work
and must preserve sequence/completeness checks without silent truncation.

Unit tests cover every byte split, truncated streams, invalid order/counts and record bounds. Integration checks cover raw logs, spoofing, immediate normal exits, abrupt exit, corruption and cleanup. Windows is verified locally; cross-platform runtime validation belongs to CI.
