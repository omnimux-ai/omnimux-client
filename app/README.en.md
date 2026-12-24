<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../docs/readme/omnimux-wordmark-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="../docs/readme/omnimux-wordmark-light.svg">
    <img src="../docs/readme/omnimux-wordmark-light.svg" width="240" alt="OmniMux">
  </picture>
</p>

<h1 align="center">OmniMux Desktop (Desktop Subtree)</h1>

<p align="center">
  <strong>Your Local AI Content Commerce Team — Keep your product selling points and visual assets consistent across every video.</strong>
</p>

<p align="center">
  For the main project overview, see the <a href="../README.md"><strong>OmniMux README</strong></a> · <a href="../docs/README.zh-CN.md"><strong>简体中文</strong></a><br>
  This page documents the <code>app/</code> desktop shell subtree (<a href="README.md">中文</a> · English)
</p>

<h3 align="center"><a href="https://dl.omnimux.ai">One-click download, ready to use out of the box.</a></h3>

<p align="center"><sub>An independent open-source desktop project, not affiliated with, authorized by, or endorsed by DeepSeek.<br>No DeepSeek employee or official upstream DeepSeek Harness team member currently participates in this repository; upstream contributors shown by GitHub come from upstream commit history.</sub></p>

<p align="center">
  <a href="https://omnimux.ai"><img src="https://img.shields.io/badge/website-omnimux.ai-4D6BFE?style=flat" alt="Website"></a>
  <a href="https://github.com/omnimux-ai/omnimux-client/releases/latest"><img src="https://img.shields.io/github/v/release/omnimux-ai/omnimux-client?style=flat&amp;label=release&amp;color=4D6BFE" alt="Latest release"></a>
  <a href="https://github.com/omnimux-ai/omnimux-client"><img src="https://img.shields.io/github/stars/omnimux-ai/omnimux-client?style=flat&amp;label=%E2%98%85&amp;color=08C" alt="GitHub stars"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT%20%2F%20AGPL--3.0-2EA44F?style=flat" alt="MIT / AGPL-3.0 License"></a>
  <a href="https://discord.gg/uNPBDz3WNC"><img src="https://img.shields.io/badge/Discord-5865F2?style=flat&amp;logo=discord&amp;logoColor=white" alt="Join Discord"></a>
  <img src="https://img.shields.io/badge/macOS%20%7C%20Windows-4493F8?style=flat-square" alt="Supported platforms: macOS and Windows">
</p>

**OmniMux Desktop** is a native desktop workbench for content commerce sellers and creators (supporting macOS arm64 / x64 and Windows x64), built on the open-source [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness), [DSH Desktop](https://github.com/anywhere-labs/deepseek-harness-desktop), and the [Cordis](https://github.com/cordiverse/cordis) plugin architecture. It runs a pinned upstream version unchanged, while OmniMux Desktop provides the window, tray, terminal, updates, and work profiles—composing content commerce workflows with upstream Agent capabilities in a single local runtime.

### Core Content Commerce Workflow

Hand your products and creative direction to desktop Agents and run the full **Benchmark → Deconstruct → Produce → Publish → Review** closed loop in one local workspace:

- **Product & Asset Hub**: Built-in product catalog, AI persona library, and multi-angle asset library that keep your core selling points and brand visuals consistent across every video.
- **Viral Benchmarking & Breakdown**: Deconstruct high-converting ads, shoppable videos, and product review scripts into reusable 3-second hooks, storyboard pacing, and selling-point copy.
- **Infinite Canvas & Timeline Video Editing**: Combine an infinite multimodal Canvas workflow with timeline video editing to generate scripts, voiceovers, visuals, storyboard clips, and finished videos in one place.
- **Multi-Platform Scheduling & Analytics**: Built-in scheduling and publishing center for TikTok, Instagram, Facebook, and YouTube to track performance and feed insights back into your next production cycle.

### OmniMux open-source ecosystem

| Repository | Role |
| --- | --- |
| [`omnimux-ai/omnimux-client`](https://github.com/omnimux-ai/omnimux-client) | **Desktop app and product plugins in one repository (this repo)**: `app/` desktop shell and `plugins/` product plugins are developed and released together |
| [`omnimux-ai/omnimux-gateway`](https://github.com/omnimux-ai/omnimux-gateway) | **Server repository** (Go, AGPL-3.0): official unified model API and account services |

<a id="run"></a>

## Download and install

Current release installers support Windows x64 and macOS arm64 / x64 (Apple Silicon and Intel are packaged separately). Visit the official website at [https://omnimux.ai](https://omnimux.ai) or download directly from the sole official distribution CDN at `https://dl.omnimux.ai` — no Node.js or command-line setup is needed.

| Platform | Official Download (`dl.omnimux.ai`) | Installation |
| --- | --- | --- |
| macOS arm64 (Apple Silicon) | [Download `OmniMux-arm64.dmg`](https://dl.omnimux.ai/releases/latest/OmniMux-arm64.dmg) | Open the DMG and drag OmniMux into Applications |
| macOS x64 (Intel) | [Download `OmniMux-x64.dmg`](https://dl.omnimux.ai/releases/latest/OmniMux-x64.dmg) | Open the DMG and drag OmniMux into Applications |
| Windows x64 | [Download `OmniMux-Setup.exe`](https://dl.omnimux.ai/releases/latest/OmniMux-Setup.exe) | Run the NSIS installer and follow its prompts |

See the [user guide](docs/user-guide.en.md) and [FAQ](docs/faq.en.md) for plugin commands, platform details, and troubleshooting.

Together with every plugin author, we want to build an open, composable, and sustainable DSH plugin ecosystem where plugins grow alongside each other. Read the [DSH plugin ecosystem manifesto](docs/plugin-ecosystem.en.md).

## Documentation

Ordinary users can start with the [user guide](docs/user-guide.en.md); the developer documentation is only needed when extending or maintaining the application.

### User documentation

| Goal | Entry point |
| --- | --- |
| Install and use the application | [User guide](docs/user-guide.en.md) |
| Check platforms, prerequisites, and product boundaries | [FAQ](docs/faq.en.md) |
| Understand data processing and privacy choices | [Privacy Policy](PRIVACY.md) |
| Understand why the project exists | [Why Desktop](docs/why-desktop.en.md) |
| See the full documentation and README map | [Documentation index](docs/README.en.md) |

### Developer and maintainer documentation

| Goal | Entry point |
| --- | --- |
| Read the plugin ecosystem manifesto | [Plugin ecosystem manifesto](docs/plugin-ecosystem.en.md) |
| Build ordinary or Desktop plugins | [Plugin development](docs/plugin-development.en.md) |
| Join the unified plugin-contract discussion | [DSH Community Fabric Draft](dsh-community-fabric/README.md) |
| See the research behind the unified plugin framework | [Framework and real-plugin research](dsh-community-fabric/docs/research/mature-plugin-frameworks.md) |
| Read the plugin market product and safety design | [DSH Community Market](dsh-community-market/README.md) |
| See what Desktop plugins can use | [Desktop plugin API](dsh-desktop-next/docs/plugin-services.md) |
| Understand how the desktop works | [Architecture](docs/architecture.en.md) |
| Read package-level build and release details | [`dsh-desktop-next/README.md`](dsh-desktop-next/README.md) |

## Features

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>Content Commerce Desktop Workbench</h3>
      <p>Bring the upstream DeepSeek Harness local Web UI and the OmniMux content commerce suite to a native desktop application. The app starts and manages the local Harness service, integrates the product catalog, AI persona asset library, infinite canvas, timeline video editor, and multi-platform publishing center, and requires no Node.js installation or command-line setup.</p>
    </td>
    <td width="50%" valign="top">
      <h3><a href="https://www.agents-anywhere.com">Mobile Remote Control</a> <img src="https://img.shields.io/badge/BUILT_IN-2EA44F?style=flat-square" alt="Built in"></h3>
      <p>Connect to Desktop from iOS and Android to start tasks, monitor Agent video production and workflow progress, and send follow-ups from your phone. Built in since 2.0.9.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3><a href="dsh-community-market/README.md">Plugin Marketplace</a> <img src="https://img.shields.io/badge/BUILT_IN-2EA44F?style=flat-square" alt="Built in"></h3>
      <p>DSH Community Market is complete and built in, with plugin discovery, details, installation, and management. The market openly connects to a wide range of plugin data sources: anyone can provide, integrate, and use a source that follows the public schemas, while existing APIs can join as cooperating sources through a reviewed adapter.</p>
    </td>
    <td width="50%" valign="top">
      <h3>Co-build the Plugin Ecosystem</h3>
      <p>The DSH plugin ecosystem is built by the community. Upstream plugins, OmniMux content commerce plugins, Desktop plugins, and other community plugins follow shared conventions and can work together through the same composition mechanism. Join us — read the <a href="docs/plugin-ecosystem.en.md">DSH plugin ecosystem manifesto</a>.</p>
    </td>
  </tr>
</table>

### First-run setup, browser access, and LAN exposure

On a normal first launch, the main window offers OmniMux sign-in when no model source is configured. You can also connect a local agent, use your own API key, or skip for this launch. Reopen the six-page desktop setup from **Settings → Desktop settings → General → Setup wizard**. Completing or skipping those pages leads to the same main-window flow. See [Desktop onboarding](dsh-desktop-next/README.md#usage).

The Web service listens on the local loopback interface by default. When **Open in browser** is enabled, Desktop hands the page to the system default browser after the Web service is actually ready; this preference does not change the listener exposure. **Desktop settings** shows the actual local URL below the control. LAN access is a separate opt-in setting and exposes the currently available LAN URLs when enabled.

> **Danger:** LAN exposure has no authentication. Anyone on the same local network can open DSH and directly operate your computer. Enable it only on a fully trusted network and with great care.

The automatic updater's Ed25519-signed Manifest v2 check sends the installed version and channel in `X-OmniMux-Version` and `X-OmniMux-Channel`, and a locally generated, persistently stored random UUID in `X-OmniMux-Installation-Id`; the value is not derived from hardware information. Package download requests and their download redirects do not receive these headers.

## Plugin Ecosystem

Plugins are extensions that add capabilities to DSH — models, tools, interfaces, and content commerce workflows can all be plugins, combined like building blocks.

OmniMux Desktop does not modify upstream DeepSeek Harness source, and it is not a fixed, hardcoded shell. A pinned upstream DeepSeek Harness version runs unchanged; the desktop shell itself — the window, tray, terminal, updates, and work profiles — along with the OmniMux content commerce suite integrates as DSH plugins through the Cordis plugin mechanism provided by DeepSeek Harness. From the core agent to the desktop shell, the whole product follows the same "everything is a plugin" rule: plugins compatible with the pinned upstream version can be used, while desktop capabilities are composed, replaced, and evolved in the same way.

We want the plugin ecosystem to work like a phone app store: every plugin is built against the same set of rules, so plugins can be installed together and work together without interfering with each other.

### For developers

Unlike many other projects, this project itself is a DSH [plugin](docs/plugin-development.en.md): the desktop shell uses the same plugin composition mechanism as third-party plugins. Desktop plugin capabilities are now available. We provide Desktop services so plugin developers can integrate their plugins with desktop capabilities: for example, reading the active work profile (`desktopProfiles.current`), installing, updating, and removing plugins in the active profile (`desktopPnpm`), or querying and requesting OS permissions (`desktopPermissions`). See the [Desktop plugin API](dsh-desktop-next/docs/plugin-services.md) for complete usage details. See [Why Desktop](docs/why-desktop.en.md) and [Plugin development](docs/plugin-development.en.md) for the reasoning and the third-party boundary.

## Relationship to DeepSeek Harness and DSH Desktop

OmniMux Desktop is an independent open-source desktop project built on [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness), [DSH Desktop](https://github.com/anywhere-labs/deepseek-harness-desktop), and the [Cordis](https://github.com/cordiverse/cordis) plugin model, designed to give content commerce sellers and creators an all-in-one desktop workbench — **Your Content Commerce Team**.

This repository is independently maintained by the community and the OmniMux team. No DeepSeek employee or member of the official upstream DeepSeek Harness team currently participates in its development, maintenance, or governance. Contributors from the upstream project may appear on GitHub's Contributors page because this repository inherited and later synchronized upstream commit history when it was forked. Such attribution reflects commit provenance only and does not imply involvement in this repository or any affiliation, partnership, authorization, or endorsement.

The upstream DeepSeek Harness project provides the core agent capabilities, plugin system, and Web UI. Upstream DSH Desktop and OmniMux Desktop primarily provide:

- Native desktop application packaging and preset OmniMux content commerce workspace composition
- Starting, stopping, and recovering the local service
- Desktop window and system tray integration
- macOS arm64 / x64 and Windows x64 installer builds and distribution via `dl.omnimux.ai`
- An interface tailored for desktop and content commerce production workflows

If you prefer to run DeepSeek Harness from the command line or contribute to its core functionality, refer to the upstream repository first.

## Special Thanks

Special thanks to the [original DeepSeek Harness repository](https://github.com/deepseek-ai/deepseek-harness) and the DeepSeek AI team. OmniMux Desktop is built from a pinned upstream checkout, and its core agents, models, tools, sessions, Web UI, and plugin ecosystem come from that project.

Special thanks to [Anywhere Labs](https://github.com/anywhere-labs) and the [DSH Desktop](https://github.com/anywhere-labs/deepseek-harness-desktop) team for their foundational engineering work on the open-source desktop shell, plugin marketplace (DSH Community Market), and mobile remote control (Agents Anywhere).

We also thank [Cordis](https://github.com/cordiverse/cordis) for the plugin foundation that makes this composition possible. OmniMux Desktop would not exist without these open-source projects.

We are also grateful to the [Koishi.js](https://koishi.chat/) project and community for their long-standing work on plugin practices, tooling, and shared knowledge, and to everyone who contributes discussions, testing, feedback, and plugins.

Also, and you.

<a id="run-from-source"></a>

## Development

Desktop source lives in `app/dsh-desktop-next/`. The `app/` workspace uses Yarn 4, the repository root uses pnpm (for `plugins/`), and the pinned `app/deepseek-harness/` submodule keeps its own pnpm workspace. Initialize the submodule from the repository root (and run `corepack pnpm --dir plugins run build:all` if rebuilding plugins), then enter `app/`:

```sh
git submodule update --init --recursive
cd app
corepack yarn install --immutable
corepack yarn dev
```

Use `corepack yarn check` for the headless gate. The [architecture](docs/architecture.en.md) and package [`README`](dsh-desktop-next/README.md) describe the full build, test, and release boundaries. See [CONTRIBUTING.en.md](CONTRIBUTING.en.md) for how to contribute.

### macOS microphone permission

`dsh-desktop-next` signs the main application and the Electron Helpers directly with
`deepseek-harness/apps/desktop/scripts/macos-entitlements.plist` from the pinned upstream checkout. After a submodule update, packaging picks up the matching entitlements automatically, so no local copy is maintained; initialize the submodule before packaging. The macOS configuration keeps its own product-specific microphone usage description.

Voice input triggers system consent through the upstream recording flow. The voice plugin no longer has a separate permission button or separate microphone permission request bridge/interceptor.

## Community and Links

- Official Website: [https://omnimux.ai](https://omnimux.ai)
- Official Download CDN: [https://dl.omnimux.ai](https://dl.omnimux.ai)
- GitHub Repositories: [omnimux-ai/omnimux-client](https://github.com/omnimux-ai/omnimux-client) · [omnimux-ai/omnimux-gateway](https://github.com/omnimux-ai/omnimux-gateway)
- Discord Community: [Join the OmniMux Discord](https://discord.gg/uNPBDz3WNC)

### Related Links (DeepSeek Harness Ecosystem)

Ecosystem projects and developer tools around DeepSeek Harness.

| Project | About | Link |
| --- | --- | --- |
| DSH Desktop | Open-source desktop client for Windows and macOS built on DeepSeek Harness (the upstream desktop foundation of this project). | [GitHub](https://github.com/anywhere-labs/deepseek-harness-desktop) |
| dshfind | The learning & sharing community for DeepSeek Harness (DSH). | [GitHub](https://github.com/hikariming/dshfind) · [Website](https://dshfind.com) |
| DSH 1024Store | Community plugin directory for the DeepSeek Harness (DSH) ecosystem, open-sourcing an online marketplace, a collection pipeline, and a public query API. | [GitHub](https://github.com/imsai-sh/awesome-deepseek-harness-plugins) |
| Awesome DSH Plugin | Curated list of DeepSeek Harness (DSH) plugins. | [GitHub](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) |
| dsh-market | Visual plugin market for DeepSeek Harness, with browsing, search, and one-click installation. | [GitHub](https://github.com/dsh-market/dsh-market) |
| ModLens | Adds OCR, layout, and semantic vision capabilities to DeepSeek Harness and text-only coding agents. | [GitHub](https://github.com/liustack/modlens) · [Website](https://liustack.dev) |
| DeepSeek Harness Orange Book | Community field manual for DeepSeek Harness. | [GitHub](https://github.com/alchaincyf/deepseek-harness-orange-book) |
| dsh-web-ui | DeepSeek Harness Web UI plugins and themes. | [GitHub](https://github.com/zhu1090093659/dsh-web-ui) · [Gallery](https://gallery.dsh-market.com) |
| dsh-TUI | Full-screen interactive terminal interface for DeepSeek Harness. | [GitHub](https://github.com/ccch1mneyyy/dsh-TUI) |
| dsh-tianshu-tui | Minimalist interactive terminal UI plugin for the DSH web client with a self-developed ANSI rendering core. | [GitHub](https://github.com/huiliyi37/dsh-tianshu-tui) |
| dsh-context | DSH context insight panel: Context dashboard + `/context` command + Context browser. | [GitHub](https://github.com/bowenliang123/dsh-context) · [NPM](https://www.npmjs.com/package/dsh-context) |
| Agents-Anywhere | Remote-control your desktop coding agent from your phone. | [GitHub](https://github.com/anywhere-labs/Agents-Anywhere) |
| deepseek-harness-remote | Remote control and multi-device collaboration plugin for DeepSeek Harness based on P2P and APIProxy. | [GitHub](https://github.com/liguobao/deepseek-harness-remote) |
| DSH-better-sidebar | Sidebar workbench for DeepSeek Harness with files, terminal, Git, and subagents. | [GitHub](https://github.com/omdsh-dev/DSH-better-sidebar) |
| Awesome DeepSeek Harness | Curated list of DeepSeek Harness plugins, tools, and infrastructure. | [GitHub](https://github.com/0xsline/awesome-deepseek-harness) · [Website](https://deepseekdocs.com/) |

## License

Code inherited from upstream DSH Desktop / DeepSeek Harness retains its [MIT License](LICENSE); OmniMux original components and product integration are licensed under AGPL-3.0.

> “DeepSeek Harness” is a registered trademark of DeepSeek AI. The name is used here solely to accurately describe compatibility, technical origin, and this project's relationship to upstream software.

> Both OmniMux Desktop and DSH Desktop are independent open-source projects and are not affiliated with, sponsored by, authorized by, or endorsed by DeepSeek.
