# Bundled Agents Anywhere (Beta)

Desktop consumes `@agents-anywhere/dsh-bridge-next` as an external package. The
pinned tarball is built from the AA v2 commit recorded in `provenance.json`;
Desktop does not require an adjacent AA checkout at runtime. It includes the
Host and browser bundles, their source maps, and Python Connector sources.
The source code is unchanged. The manifest has a Desktop build version and
explicit peers for the current Desktop runtime (including the emitted
`dsh-llm` and `dsh-session` imports). The SHA-256 identifies the exact shipped artifact.

## Release-time updates

Desktop development and packaging commands such as `yarn dev`, `yarn package:dir`, and `yarn dist:*` run `yarn aa:prepare-release`.
By default (when `DSH_AA_USE_VENDORED=1` is not set), preparation resolves GitHub `main` once, fetches that exact commit into
an isolated temporary checkout, and builds `dsh-bridge-next` with the Connector
sources from the same commit. Commands such as `yarn package:dev`, `yarn release:mac:*`,
and release CI set `DSH_AA_USE_VENDORED=1` to pin to the committed artifact in
`provenance.json`. It never changes an adjacent AA checkout.
Each development launch checks GitHub once before starting Desktop; it does
not poll or update the running application. Direct workspace commands use the
installed pin; PR CI continues to validate the committed pin without querying
AA's moving branch.

```sh
# Read-only comparison with the current remote main head
corepack yarn aa:check
# Prepare the latest AA package without packaging Electron
corepack yarn aa:prepare-release
# Development: resolve latest AA, then launch Desktop
corepack yarn dev
# Check the committed AA artifact and installed peers
DSH_AA_USE_VENDORED=1 corepack yarn aa:check
# Package Dev with the committed AA artifact
corepack yarn package:dev
# Select an exact full 40-character commit instead of the moving branch
DSH_AA_SOURCE_REF=<commit> corepack yarn aa:prepare-release
```

Set `DSH_AA_USE_VENDORED=1` to select the committed source commit and verify the
local artifact. In PowerShell, use `$env:DSH_AA_USE_VENDORED = '1'`.
`DSH_AA_SOURCE_REF` accepts a branch name or a full commit SHA.
`DSH_AA_SOURCE_REPOSITORY` defaults to the public AA GitHub repository.

The preparation step runs AA's build, typecheck and build-artifact checks. It
removes prepack/postpack hooks in staging because the full upstream integration
suite requires additional Server/Web/Python fixtures. It updates the Desktop
dependency, root resolution, `yarn.lock`, and `provenance.json`. Artifact
versions reflect the source commit and Desktop peer ranges. Preparation reuses
the current artifact when its inputs and checksum match.
Review and commit the generated dependency, artifact and provenance changes
when adopting an update into the repository.

The DSH `0.4.0-alpha.2` refresh keeps the AA source commit in
[provenance.json](provenance.json). To reproduce the path cleanup, inspect
`package/lib/client.js` in the generated archive. For each generated
`// \0dsh-css:` comment that refers to the staging checkout, replace its
absolute package-root prefix with the package-relative `src/…` path. In
`package/TECHNICAL.md`, use `"$AA_ROOT"` for the checkout root in the four
example `cd` commands. Repack the archive, set its SHA-256 in
`provenance.json`, and rerun the installed
artifact and Connector checks below. The refresh changed seven generated
comments without changing their line numbers or the source maps.

Network, source build, or dependency-install failures stop packaging; they do
not silently ship the old plugin. On failure the dependency manifests, lockfile
and provenance are restored. If root installation had started, rerun
`corepack yarn install --immutable` to restore installed dependencies before
retrying. The source SHA and artifact checksum identify exactly what shipped.
Run `corepack yarn install --immutable` before checking installed peers.

Before adopting an update, run `node --test scripts/agents-anywhere-connector.test.mjs`
from `app/` and verify AA loads in the candidate Desktop. Check that packaged
Connector sources are unpacked outside `app.asar`. Device onboarding requires
the matching AA Server and Web versions.

## Product behavior

The AA option is stored per Profile in Desktop preferences, independently of the
market provider. Old preferences and first-run selections default to disabled;
skipping Setup explicitly saves disabled. Safe Mode excludes AA. Changing the
option acknowledges persistence before scheduling a Desktop restart.

Enabling adds AA to the selected bundle list, resolves it through the same
Desktop/Profile package overlay as dshmarket, and reads the package's declared
`dsh.bundle.patch`. Desktop preserves that patch and supplies only the real
DSH home and the physical Connector payload path required by Electron ASAR.
The package retains ownership of login, device pairing, account storage, and
its native runtime endpoint. Desktop does not rewrite `stateRoot` or invent a
separate DSH home for each Profile. Native AA account/device state may therefore
be reused across Profiles; the Desktop enable/disable preference stays per Profile.

A missing or malformed bundle, invalid canonical entry, missing Connector
payload, or conflicting AA user patch disables AA for that generation. Desktop
logs the diagnostic and Settings shows a retry action. This preflight follows
the market loading boundary; it does not suppress arbitrary errors thrown later
by a plugin during Cordis initialization.

Connector startup requires uv (on PATH or via `UV_PATH`) and Python 3.12+, and
may download Python dependencies. AA's native handling of an installed Agents
Anywhere desktop app remains in effect. The older `@agents-anywhere/dsh-bridge`
is a separate user plugin, not the bundled `dsh-bridge-next`; its configuration
is not migrated or removed by this option.

The earlier integration wrote AA accounts under each Profile's `agents-anywhere`
directory. Those files are preserved but are no longer selected automatically;
users may need to sign in once using AA's native state directory. No account,
credential, or device binding is silently copied between the two layouts.

## Validation history

An earlier artifact was prepared by the release script from AA v2 commit
`c26402633cb840d376048b0bdb42c2db59e7cb33`. Build, typecheck and build-artifact
checks passed. Both Desktop variants passed actual AA Host/client profile
loading, and repeating preparation reused the verified artifact. No signed
Electron package or interactive device onboarding was tested for this update.

The previous manually prepared artifact came from AA v2 commit
`ae47731c50f02033728faed1ba55f95c8008ec86` and includes the matching Python
Connector sources. This updates deleted-device recovery during a fresh login,
Windows discovery (avoiding `os.kill(pid, 0)`), and Windows-safe `pwd` imports.
The plugin configuration and bundle contracts remain unchanged; `dsh-session`,
`dsh-llm`, and `dsh-typert-protocol` retain explicit Desktop-compatible peers.

In an isolated source export, TypeScript checking, Host/client builds, build
artifact and real Client factory DOM checks passed. All 111 plugin tests passed
with `--test-concurrency=1`; 35 targeted Connector tests passed, including the
Windows regression tests. This includes controlled Python/backend integration,
not an interactive real-model, phone, or native Windows acceptance test.

That update left source code unchanged. Desktop validation for that update
covers both variants' profile tests and actual Host/client loading, including
failure fallback. A new signed release package is not part of this update.
