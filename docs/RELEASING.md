# Release preparation

No release or registry package is published automatically. `publish = false` remains set in Cargo.toml. A release requires a separate maintainer decision.

Before a future release:

1. Close the milestone's acceptance criteria and review the public compatibility matrix.
2. Choose a SemVer version, update Cargo metadata and lockfile, and move Unreleased entries into a dated changelog section.
3. Run CI and dependency audits. Review the complete commit/file set for private context, credentials, personal paths and generated build files.
4. Build native archives on the supported Linux, Windows and macOS targets from a reviewed commit. Include both project licenses, third-party notices and reproducible build metadata.
5. Test each archive on its target platform, generate SHA256 checksums, and verify the installed demo.
6. Prepare release notes and asset manifests for review. Only after explicit authorization, create a version tag and GitHub Release; registry publication requires its own authorization.

The CI workflow validates builds but does not upload executables, create tags or call the release API. Automated artifact packaging and provenance are tracked on the roadmap.
