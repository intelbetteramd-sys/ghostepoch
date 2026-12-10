# Security policy

## Supported versions

Ghostepoch is experimental and has no published release. Security fixes are developed on `main`; no older version receives backports yet. Use it for local development with applications you trust, not as a production security boundary.

## Reporting a vulnerability

Use the repository's **Security → Report a vulnerability** option when private vulnerability reporting is enabled. Do not post exploit details, credentials, private paths or application data in a public issue. If that option is unavailable, contact the repository owner privately through a method listed on their GitHub profile or GitHub Support.

Include the affected revision, environment, minimal reproduction, impact and any proposed fix. We do not promise a response deadline or a bounty. We will investigate, coordinate disclosure where possible and credit reporters with their consent.

## Local data and boundaries

The CLI starts Node with the application's privileges. Its adapter runs inside that trusted process. The temporary event journal contains request method/path and code provenance; query strings and response bodies are not recorded. Normal and handled-error exits remove the journal after the child exits. Forcefully terminating the CLI can leave a journal in the operating system's temporary directory.

The tool is diagnostic. A `CURRENT` result is not a security guarantee, and missing evidence must remain incomplete or fail explicitly.
