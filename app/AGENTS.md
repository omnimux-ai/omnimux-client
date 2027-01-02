# app/ — OmniMux Desktop shell rules

This `app/` subtree owns the desktop product around a pinned DeepSeek Harness checkout. **It is the shipping OmniMux desktop line**: `/Applications/OmniMux.app` and released builds come from here.

## Prerequisites and setup

- Use Node.js `^24.22.3` and Yarn `4.18.0` through Corepack inside `app/`.
- Initialize the pinned upstream checkout from the repository root with `git submodule update --init --recursive`.
- Install desktop workspace dependencies inside `app/` with `corepack yarn install --immutable`.

## Build, run, and verify

- Start the desktop development workflow with `corepack yarn dev`.
- Build the desktop package with `corepack yarn build`.
- The bundled `dshmarket` version and its Desktop compatibility patch live in the root `resolutions` (`dshmarket@npm:1.88.0` → `.yarn/patches/dshmarket-desktop.patch`); commit the version, the patch, and the lockfile together. Installed apps do not hot-update executable plugins on launch. Releases build the committed version (`DSH_MARKET_USE_VENDORED=1` set in `.github/workflows/release.yml`) instead of following the npm `latest` tag.
- Before each release, run `corepack yarn aa:prepare-release` to build the official Agents Anywhere `main` for `dsh-desktop-next` (see `scripts/agents-anywhere-release-policy.mjs`). Commit the resulting artifact, provenance, manifests, and lockfile before packaging. Releases build reproducibly from the committed artifact: with `DSH_AA_USE_VENDORED=1` (set by `.github/workflows/release.yml`) `aa:prepare-release` and the signed-macOS/root-Windows verification pin to the exact commit recorded in `vendor/agents-anywhere/provenance.json` instead of the upstream main head (which may target a newer DSH line than this repo ships). Refresh the vendored artifact deliberately, and only together with a matching DSH line bump. `DSH_AA_SOURCE_REF=pinned` is still rejected.
- Run unit tests with `corepack yarn test`.
- Run type checking with `corepack yarn typecheck`.
- Run the complete headless gate with `corepack yarn check`.
- Validate the pinned DSH vendored runtime (`vendor/dsh-runtime/0.4.0-rc.1/`) with `corepack yarn check:vendored-runtime`, and run non-intrusive background golden desktop E2E with `OMNIMUX_E2E_BACKGROUND=1 corepack yarn e2e:golden`.
- `dsh-desktop-next/` is the sole OmniMux product shell, branded in-tree from the upstream Next shell. It carries the shipped identity (`OmniMux` / `ai.omnimux.desktop` / `~/.omnimux`) through `src/product-identity.ts` and serves root `dev` / `start` / `build` / `typecheck` / `test` / `check` / `package:dir` / `dist:*` commands and release workflows (legacy `dsh-plugin-desktop/`, `0.2.1-rc.3`, and `dsh-better-sidebar` have been retired and removed; the workbench now uses native `ui-sidebar-right`, and upstream's `dsh-plugin-desktop-beta` variant remains deliberately absent).
- Run upstream operations through the root scripts, such as `corepack yarn upstream:build`.


## OmniMux plugin ops (this repo is the day-to-day entry)

This subtree is the **main ops entry** for OmniMux plugin develop / browser QA / sync-to-app / release. Plugin source lives in this repository's `plugins/` directory; the desktop shell (`app/`) and product plugins (`plugins/`) are developed and released together from this single repository (single ops entry; no per-plugin deploy lanes).

| Command | Purpose |
| --- | --- |
| `yarn omnimux:sync --isolated --wait [plugin…]` | Build then materialize into the active Profile (`desktop-next.json` / `profiles/omnimux` / `profiles/desktop`) under `~/.omnimux-dev` (`--prod` targets `~/.omnimux`, keeping production version-override protection and printing override status), queueing on active locks and skipping unchanged source SHA unless `--force` (**does not restart App**) |
| `yarn omnimux:restart dev --wait` | Reload the Dev app after syncing the merged build, waiting on active operation locks |
| `yarn omnimux:profile upgrade-dev --app <app> --recovery-dir <batch>` | Rebuild shared macOS Dev with a same-volume App move and temporary NAS recovery for managed dependencies and launch settings |
| `yarn omnimux:doctor` | Compliance check (prod must not link, etc.) |
| `yarn omnimux:path` | Print resolved product/plugin paths |
| `yarn omnimux:prod-reset` | Dry-run wipe of local **production** install (`OmniMux.app` + `~/.omnimux`); add `--yes` to execute. Never touches Dev. For clean user-scenario retests. |
| `yarn omnimux:dev-reset` | Reset **Dev** to first-run state so the runtime guide reappears; auto-backs up `~/.omnimux-dev/profiles/omnimux/cordis.patch.yml`; `--dry-run` previews, `--restart` quits/reopens Dev. |

MUST NOT hand-`rsync`/`cp` into any profile. Use `omnimux:sync` and, when a reload is needed, `omnimux:restart dev` for shared Dev verification after merge. Packaging uses `package:dir` / `package:dev` / `dist:*` directly (local plugins are bundled automatically).
For shared macOS Dev upgrades, follow the [Dev upgrade procedure](../plugins/README.md#重建并升级共享-macos-dev). Keep the default scoped recovery for routine upgrades. Assess incompatible user data migrations before proceeding and explicitly select `--full-backup` when whole-profile recovery is required.
**Packaging Pre-requisite Rule**: Before `yarn package:dir` / `package:dev` / `dist:*`, build product plugins (`corepack pnpm --dir ../plugins run build:all` if needed — `dsh-desktop-next` packaging invokes `prepare-local-plugins.mjs` automatically and no longer uses legacy `stage-preset-profile` / `omnimux:stage`) and run `corepack yarn install --immutable` inside `app/` when `node_modules` may be stale: a hollow tree (declared `@deepseek-ai/*` missing from workspace `node_modules`) fails `tsc --emitDeclarationOnly` and makes electron-builder abort on missing production deps such as `@deepseek-ai/dsh-api-session-controller`.

- `deepseek-harness/` is a pinned upstream Git submodule. Never edit files inside it from a desktop feature branch.
- `dsh-desktop-next/` owns the OmniMux Desktop shell, Profiles and recovery, and adapters for the existing AA bridge and Community Market. Keep its upstream reference and published runtime versions aligned; do not fork the official main frontend. Its product identity lives in `src/product-identity.ts` and must keep the shipped appId and `.omnimux` home so an upgrade stays one application.
- `dsh-community-fabric/` owns the community interoperability RFC. Until schemas and a reviewed reference adapter exist, it remains a private documentation scaffold and must not declare loadable DSH or package entry points.
- `dsh-community-market/` owns the active Community Market host/client workspace package (`lib/index.js`, `lib/client.js`, `./contracts`), built and tested alongside `dsh-desktop-next`.
- The `app/` desktop workspace and all owned packages inside it use Yarn `4.18.0` with `nodeLinker: node-modules` (the repository root uses pnpm for `plugins/`).
- The upstream submodule keeps its own pnpm workspace. Run upstream commands through the root `upstream:*` scripts, whose Yarn portable-shell commands enter the submodule before invoking Corepack.
- Compatibility mode must run the upstream default client without overrides. Advanced presentation belongs to desktop-owned client plugins and may replace documented slots or services through profile composition.
- Keep graphical application launch explicit. Builds, typechecks, unit tests, and Loader smokes must remain headless-safe.
- Commit before major changes of direction and keep the submodule pin update separate from desktop behavior changes.
- Keep the repository topology and package-manager split consistent.

## Repository ecosystem

This desktop product is one part of the OmniMux client: the whole client ships as this single public repository (`app/` and `plugins/`), carrying desktop source, installers, and GitHub Releases, and talks to the OmniMux Go gateway over `OMNIMUX_BASE_URL`. Public-repo boundaries live in [../AGENTS.md](../AGENTS.md); `app/deepseek-harness` is a pinned submodule and must never be edited from a feature branch.

## Upstream sync contract

This desktop subtree syncs with upstream weekly. Before any merge from `origin/main`, follow the four-tier merge decision ladder (auto-merge / template-resolve / user-confirm / reject) and record every decision in the sync decision log. A merge without a log entry is not done.

## Release & R2 Distribution SOP

Distribution assets (macOS arm64/x64 DMGs & Windows x64 NSIS) are hosted in Cloudflare R2 bucket `omnimux-dist` via `https://dl.omnimux.ai`.

- macOS artifact standard: **separate arm64 and x64 DMGs** (`OmniMux-<version>-arm64.dmg` / `OmniMux-<version>-x64.dmg`), each built, signed, notarized, and stapled independently. No universal build is produced.
- **Release branch isolation**: Cut a protected `release/v<version>` branch from a clean `main` commit for desktop release stabilization, multi-platform verification, Windows/R2 dispatch (`release.yml` / `r2-publish.yml`), and signed local macOS builds (set `DSH_RELEASE_BRANCH=release/v<version>` when running inside a detached `run-build` worktree). Branch suffix must exactly match `app/dsh-desktop-next/package.json` `version`. Cherry-pick general release fixes back to `main` via PR; **never freeze `main` or convert unrelated PRs to Draft** during release verification.
- macOS release builds run on a local Mac with the Developer ID keychain: wrap ephemeral release/dev builds with `bash plugins/scripts/worktree.sh run-build <release-build-<ver>|dev-build-<ver>> -- ...` (export final `.dmg`/`.app` outputs outside the worktree before exit so `run-build` auto-removes the clean worktree on success) and run `corepack yarn release:mac:arm64` and `corepack yarn release:mac:x64` (or `corepack yarn release:mac:all`), then attach the resulting DMGs to the GitHub Release with `gh release upload v<version> ...`; `.github/workflows/release.yml` builds only the Windows installer.
- Windows artifact standard: **x64 NSIS Installer** (`OmniMux-<version>-x64-Setup.exe`). In-app auto-updates launch the installer with `--updated --force-run` and show extraction progress (`SetSilent normal` in `dsh-desktop-next/build/installer.nsh`); website / CDN distribution builds use `yarn dist:win` (unsigned).
- **Current Windows policy**: website-first, Microsoft Store paused (zero extra signing budget). Paid Authenticode / Store resubmission remains optional and only after an explicit paid-signing decision.
- **Public download page**: primary CTAs MUST point at `https://dl.omnimux.ai/` (not Store, not legacy `dshdesktop.cn`).
- **Forward-only CDN**: `r2-publish.yml` and `r2-dist-sync.mjs upload` run `verify-version-advance.mjs` first; a candidate version equal to or older than the live `version-<channel>.json` is rejected. Rollback is a forward-fix with a higher version, never a latest re-point to an older build.
- Sync artifacts to R2: `yarn dist:r2-sync` (or `node scripts/r2-dist-sync.mjs upload`).
- Verify CDN endpoints: `yarn dist:r2-verify` (or `node scripts/r2-dist-sync.mjs verify`).
- List R2 bucket assets: `yarn dist:r2-list` (or `node scripts/r2-dist-sync.mjs list`).

## Parallel development & PR contract

Multi-session desktop work tracks leases under `.workbuddy/` and updates `.workbuddy/pr-board.md` when a PR opens or merges; plugin work stays in `plugins/`.

Follow root [research and design](../AGENTS.md#从需求到方案) and [merge and acceptance](../AGENTS.md#合并与复核) rules. Never use the desktop `scripts/worktree.sh ship` for PR delivery (it merges locally, pushes directly, and removes the worktree before Dev verification).

DSH PreToolUse worktree guard: `scripts/ops/guard-worktree.mjs` denies tracked-file edits and protected-scope new files in the main checkout — enforced both through `edit`/`write` and through shell writes (`>`/`tee`/`cp`/`mv`/`sed -i`, nested `bash -c`) — plus primary `git switch`/`checkout`. It is wired in via the hub dispatcher `.dsh/hooks.local.json` → `.dsh/guard-dispatch.mjs` (`REPO_GUARDS`), and may also be registered in this repo's own `.dsh/hooks.json` for standalone sessions. Guards/config: bash-editable only.
