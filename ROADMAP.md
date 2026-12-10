# Roadmap

Ghostepoch is **Experimental / Early Development**. These are milestones and acceptance criteria, not delivery dates. Track actual work in GitHub Issues; proposals can change as independent usage provides evidence.

## MVP: prove the diagnosis

- [x] Observe the response writer and compare it with the module active at request arrival.
- [x] Exclude old in-flight requests from stale-request findings.
- [x] Demonstrate stock and patched hot-hook behavior with independently checked HTTP bodies.
- [x] Isolate observation events from application stdout/stderr (GE-101).
- [x] Verify the native Windows build and clean-install demo.
- [x] Validate an independent project's direct HTTP writer: AxiomCAD's dev server with an explicitly added hot-hook integration; document adaptations, in-flight scheduling and results.
- [x] Verify that an independent H3 application with a response helper reports unsupported writer evidence without false comparable results.
- [x] Confirm the CI matrix across Windows, Linux, macOS and the supported Node 24 range.

## Pre-release: make runs dependable

- [x] Record an initial startup/HTTP/journal-growth benchmark on an independent project's actual dev server, with paired controls, raw samples and a sustained run.
- [x] Bound observer journal writes with an explicit byte budget and fail-stop outcome; preserve complete evidence instead of truncating records.
- [ ] Harden interruption, shutdown and temporary-file recovery without changing evidence semantics.
- [ ] Document compatibility and unsupported response styles with reproducible fixtures.
- [ ] Prepare reproducible release archives, checksums and third-party notices. Publishing needs an explicit release decision.
- [ ] Make installation and failure messages clear enough for a first-time user.

## v1.0.0: earn a stable interface

- [ ] Establish a stable CLI, exit-code contract and documented compatibility policy.
- [ ] Demonstrate repeatable diagnosis in independent integrations.
- [ ] Validate release provenance, maintenance and security reporting procedures.
- [ ] Publish tested installation paths and a migration policy.

## Beyond current scope

Framework adapters, other runtimes, HTTP/2, retention analysis and a graphical interface are research ideas. They are not implemented promises. Bring a concrete use case and reproduction before expanding scope.
