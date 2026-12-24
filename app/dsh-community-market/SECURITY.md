# Security Policy

[中文说明](SECURITY.zh.md)

## Trust model

Catalog responses are untrusted remote data. A listing, provider badge, repository link, or **Installable** result is not a security review, maintainer verification, recommendation, or compatibility guarantee.

Installed plugins and their dependency trees run locally with the user's permissions. The Market intentionally does not claim to inspect their code or dependencies for malicious behavior.

## Package-operation boundary

- Installation starts only after explicit user confirmation.
- The confirmation shows the Host-resolved npm package, npm `latest` stable version, and active Profile.
- Provider commands, scripts, HTML, headers, credentials, and package-manager argv are never accepted from catalog data.
- Automatic installation requires one valid npm package identity and a valid `dsh.bundle.patch` declaration in the official npm `latest` manifest.
- Source-provided versions and verification claims are not installation authority.
- Market package changes delegate exclusively to the official upstream `pluginManager` (`installBundle`, `setBundleEnabled`, `removeBundle`, `listBundles`, `listVersions`, `updateBundle`), never arbitrary `desktopPnpm` commands.
- The Renderer submits source/item identities for install, or a package name validated against `pluginManager.listBundles()` for enable, disable, update, or uninstall; it never chooses an arbitrary package name at execution time.
- Installed inventory comes from the official plugin manager's bundle list reduced to community plugins, so packages installed by other markets or the DSH CLI are visible and support enable, disable, update, and uninstall.
- Market creates no install receipt, install-specific snapshot, retry, cleanup, or rollback. Recovery is owned by Desktop's unified healthy-start checkpoints and the manager's own restoration on failed installs/updates.
- Changes apply live where the Host runs HMR; when the manager reports `restart-required`, the completion notice informs the user instead of issuing a restart grant or restarting automatically.
- **Open DSH Terminal** carries an empty body and only opens Desktop's terminal; it never pastes or executes a displayed command.

These rules constrain authority and identity. They do not make a third-party plugin safe.

## Catalog sources

Adding or selecting a source is an explicit local action. A remote manifest cannot enable itself, choose priority, supply adapter code, or supply credentials.

Production source requests are HTTPS-only and credential-free. They enforce bounded redirects, timeouts, concurrency, decoded response size, item counts, nesting, and string lengths. Redirect and DNS targets are checked against loopback, private, link-local, and cloud-metadata destinations. JSON must satisfy the published schema before normalization.

Exactly one source is selected for browsing. Source failure never silently selects a fallback, changes the active Profile, or blocks DSH Desktop startup.

## Reporting a vulnerability

Report suspected vulnerabilities privately via [GitHub Security Advisories](https://github.com/omnimux-ai/omnimux-client/security/advisories/new) or by email to [hello@omnimux.ai](mailto:hello@omnimux.ai) (see also the repository-root [`SECURITY.md`](../../SECURITY.md)). Include the affected version or commit, operating system, reproduction steps, expected impact, and a minimal proof of concept that can be shared safely.

Do not include secrets or personal data, and do not open a public issue for an unpatched vulnerability. Ordinary bugs, catalog corrections, and feature requests may use the public issue tracker.
