# OmniMux Desktop Documentation

[中文文档](README.md)

This directory is the product and plugin developer documentation index for OmniMux Desktop ("Your Content Commerce Team" desktop workbench). The root [`README.en.md`](../README.en.md) is the short product entry point; these pages explain why the project exists, how to use it, and how to build and extend plugins on top of DeepSeek Harness and the Cordis plugin system. Want to contribute? See [Contributing](../CONTRIBUTING.en.md).

## Read by goal

Ordinary users can start with the [user guide](user-guide.en.md) and never need the developer documentation.

### User documentation

| Document | Covers |
| --- | --- |
| [User guide](user-guide.en.md) | Installation, profiles, modes, terminal, plugins, and updates |
| [FAQ](faq.en.md) | Direct answers about platforms, bundled runtime, project status, data, plugins, and updates |
| [Privacy Policy](../PRIVACY.md) | Official updates, downloads, local data, third-party services, and user choices |
| [Why Desktop](why-desktop.en.md) | The boundary with upstream Harness and the case for plugins |

### Developer and maintainer documentation

| Document | Covers |
| --- | --- |
| [Plugin ecosystem manifesto](plugin-ecosystem.en.md) | The vision of an open, composable, sustainable plugin ecosystem and its three principles |
| [Plugin development](plugin-development.en.md) | Ordinary DSH plugins, Desktop services, compatibility, and lifecycle |
| [Community Fabric Draft](../dsh-community-fabric/README.md) | Community interoperability drafts spanning manifest/capability foundations, Runtime/Presentation, service composition, and provenance diagnostics |
| [Fabric community-feedback disposition](../dsh-community-fabric/docs/research/community-issue-23-review.md) | Which Issue #23 proposals were adopted, split into focused RFCs, deferred, or kept out of portable core |
| [Fabric framework and plugin-needs research](../dsh-community-fabric/docs/research/mature-plugin-frameworks.md) | Mature Koishi, Chrome, and VS Code patterns plus requirements observed in real DSH plugins |
| [VS Code extension-model research](../dsh-community-fabric/docs/research/vscode-extension-model.md) | Implemented declaration, Provider, UI, placement, and lifecycle patterns, with concrete constraints for the Fabric RFC |
| [Community Market design](../dsh-community-market/README.md) | The built-in market shell, extensible catalog sources, user selection, install confirmation, and safety boundary |
| [Market catalog provider contract](../dsh-community-market/docs/catalog-provider-contract.md) | Schemas, query parameters, multi-source behavior, and adapter rules |
| [Architecture](architecture.en.md) | Electron, Host, the Web carrier, profiles, and packaging |
| [Desktop service reference](../dsh-desktop-next/docs/plugin-services.md) | Stable `desktopProfiles`, `desktopPnpm`, and `desktopPermissions` contracts with TypeScript examples |
| [Package reference](../dsh-desktop-next/README.md) | Detailed build, runtime, release, and limitation notes |
| [Release preflight](../../AGENTS.md#release-preflight) | Clean-environment builds for Windows installer, macOS DMGs, and plugin market index |

Changes to packaging inputs or workflows trigger the [packaging workflow](../../.github/workflows/release.yml) for the Windows x64 installer and macOS `mac-smoke` preflight (release DMGs for arm64/x64 are built locally). The [distribution workflow](../../.github/workflows/r2-publish.yml) installs from the Yarn lockfile in a clean runner, generates the index, and verifies every package name and version against market descriptions, plugin tiers, and package manifests.

## How the README files are organized

The outer repository has two formal product READMEs plus one legacy compatibility entry:

- [`README.md`](../README.md): the Chinese product entry point.
- [`README.en.md`](../README.en.md): the English product entry point with the same product scope.
- [`README.zh.md`](../README.zh.md): a legacy Chinese-path compatibility page with no independent content.

`README.i18n.yaml` records the bilingual blob hashes for those two formal entry points; it is not a user guide. `dsh-desktop-next/README.md` and `dsh-desktop-next/README.zh.md` maintain the more technical package reference for the desktop shell. `dsh-desktop-next/docs/` contains the Desktop plugin service API contract rather than marketing copy. Upstream sync decisions live in [upstream-sync-log.md](contracts/upstream-sync-log.md), and feature specs live under repository-root `specs/`.

`deepseek-harness/` is the pinned upstream submodule. Its README and `docs/` belong to the upstream project, not to the Desktop product, and are excluded from the outer documentation inventory.

## Status convention

These pages distinguish shipped behavior, platform limits, and roadmap items. `dsh-desktop-next` composes the unmodified upstream `@deepseek-ai/dsh-web-frontend` Web interface inside native desktop chrome with capability-gated macOS transparency (the retired compatibility/extended/enhanced window-mode switcher is no longer exposed). Both the plugin marketplace ([`dsh-community-market`](../dsh-community-market/README.md)) and mobile remote control (`@agents-anywhere/dsh-bridge-next`) ship as built-in optional bundles (disabled by default per profile and toggleable in Plugins).
