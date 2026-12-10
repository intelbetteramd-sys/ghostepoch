# Code, commit and branch conventions

## Code

- Use English for public documentation, comments and CLI messages. Test data may include non-English paths to exercise platform behavior.
- Rust follows standard rustfmt output: four spaces, snake_case functions/modules, PascalCase types and SCREAMING_SNAKE_CASE constants. Clippy warnings fail CI. Prefer explicit errors and preserve uncertainty in detector results.
- JavaScript uses ESM, two spaces, single quotes, no unnecessary semicolons and a 100-column formatter width. Biome is the formatter and linter; use camelCase for functions/variables and PascalCase for classes. Module filenames use kebab-case. PowerShell scripts follow Verb-Noun.ps1 naming.
- Use UTF-8, LF line endings and a final newline, as configured in .editorconfig and .gitattributes. Do not mix unrelated refactors with a bug fix.
- Never run the demo driver in the original example directory: it edits source. Rebuild Rust after adapter changes because the adapter is embedded.
- Vendored upstream fixture sources retain their original formatting and license; integrity hashes prevent accidental edits. Format and lint our fixture drivers and manifests normally.

```sh
cargo fmt --all
npm ci --ignore-scripts --no-audit --no-fund
npm run format
npm run check
cargo clippy --locked --all-targets -- -D warnings
```

## Commits and PR titles

Use [Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/):

```text
type(optional-scope)!: imperative description

Optional body: explain the trigger, behavior and validation.

Refs #123
```

Types: `build`, `chore`, `ci`, `docs`, `feat`, `fix`, `perf`, `refactor`, `revert`, `style`, `test`. Scopes are optional lowercase kebab-case, such as `transport` or `deps`. `!` marks a breaking change; explain it in the body/footer. Keep headers concise, targeting 72 characters with a hard maximum of 100. Use one line, a space after the colon and no trailing whitespace.

Examples: `fix(transport): reject truncated events`, `test(observer): exclude old in-flight requests`, `docs: explain probe requirements`.

Every PR commit and the PR title must pass. Squash merges use the PR title as the main-branch commit title, so a valid PR title is required even if its commits already pass. Describe the final result and validation in the PR body. Do not force-push shared history to fix a title: correct the PR title or add a new focused commit, and discuss any existing invalid commit before merging.

## Branch names

Use `type/<issue-number>-<short-kebab-case>`, at most 100 characters. Create or choose the GitHub Issue before creating a working branch. Branch types are `build`, `chore`, `ci`, `docs`, `feat`, `fix`, `perf`, `refactor`, `test`.

```text
feat/2-independent-app
fix/1-event-channel
ci/10-require-issue-number
docs/10-branch-conventions
```

The issue number is required: a positive integer without leading zeros. The description starts with a lowercase letter and continues in kebab-case. Reference the same issue in the PR body (`Refs #10` or `Closes #10`). CI validates the name format; the reviewer checks that the issue matches the work. Do not use personal names, spaces, uppercase, underscores or additional slash levels. `main` is reserved for the protected main branch. Dependabot-authored PRs may use GitHub's generated `dependabot/...` names; that exception does not apply to human PRs. Previously merged branches keep their historical names.

## Automated enforcement

The required **Conventions** check runs Biome, policy regression tests, branch validation, every PR commit header and the PR title. Editing a PR title reruns this check without restarting the heavier platform matrix. Main-branch pushes validate the resulting commit headers too. **CI required** covers Rust checks and real cross-platform HMR/transport tests. Both checks are required by branch protection.

Run `npm run test:conventions` and `npm run check:conventions` locally. Outside GitHub, the latter validates the current branch and latest commit; GitHub supplies the full PR range and title. Formatting checks do not prove correctness: meaningful regressions, evidence review and license/privacy checks remain required.
