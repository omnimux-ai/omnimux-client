# OmniMux Desktop 文档

[English documentation](README.en.md)

这里是 OmniMux Desktop（「属于你的内容电商团队」桌面端）的产品与插件开发文档入口。根目录的 [`README.md`](../README.md) 适合第一次了解项目；本目录解释项目为什么存在、如何使用，以及如何基于 DeepSeek Harness 与 Cordis 插件体系为 Desktop 编写和扩展插件。想参与贡献？见[参与贡献](../CONTRIBUTING.md)。

## 按目标阅读

普通用户从[用户指南](user-guide.md)开始即可，不需要阅读开发者文档。

### 用户文档

| 文档 | 你会得到什么 |
| --- | --- |
| [用户指南](user-guide.md) | 安装、profile、模式、终端、插件命令和更新 |
| [常见问题](faq.md) | 支持平台、内置环境、官方边界、数据、插件和更新的直接回答 |
| [隐私政策](../PRIVACY.zh.md) | 官方更新、下载、本地数据、第三方服务与用户选择 |
| [为什么做 Desktop](why-desktop.md) | Desktop 与官方 Harness 的边界，以及为什么坚持插件化 |

### 开发者与维护者文档

| 文档 | 你会得到什么 |
| --- | --- |
| [插件生态倡议书](plugin-ecosystem.md) | 开放、可组合、可持续的插件生态愿景与三条原则 |
| [插件开发](plugin-development.md) | 普通 DSH 插件、Desktop 服务、兼容模式和生命周期 |
| [Community Fabric Draft](../dsh-community-fabric/README.zh.md) | 从 Manifest/Capability 基础，到 Runtime/Presentation、service composition 和溯源诊断的社区互操作提案 |
| [Fabric 社区意见处置记录](../dsh-community-fabric/docs/research/community-issue-23-review.zh.md) | Issue #23 中哪些建议已采纳、拆成独立 RFC、延期或不进入可移植核心 |
| [Fabric 框架与插件需求调研](../dsh-community-fabric/docs/research/mature-plugin-frameworks.zh.md) | Koishi、Chrome、VS Code 的成熟模式，以及真实 DSH 插件的功能需求 |
| [VS Code 扩展模型调研](../dsh-community-fabric/docs/research/vscode-extension-model.zh.md) | VS Code 已实现的声明、Provider、UI、运行位置和生命周期模式，以及它们对 Fabric RFC 的具体约束 |
| [Community Market 设计](../dsh-community-market/README.zh.md) | 已内置的插件市场壳、可扩展目录来源、用户选择、安装确认和安全边界 |
| [Market 目录提供方合同](../dsh-community-market/docs/catalog-provider-contract.zh.md) | 面向外部目录与适配器的 Schema、query 参数、多来源规范 |
| [架构说明](architecture.md) | Electron、Host、Web carrier、profile 和打包之间的关系 |
| [Desktop service 参考](../dsh-desktop-next/docs/plugin-services.zh.md) | `desktopProfiles`、`desktopPnpm` 与 `desktopPermissions` 的稳定 contract 和 TypeScript 示例 |
| [包级参考](../dsh-desktop-next/README.zh.md) | 完整的构建、运行、发布和已知限制 |
| [发布链路预演](../../AGENTS.md#release-preflight) | 独立环境构建 Windows 安装器、macOS DMG 和市场索引 |

打包输入或工作流变动会启动 [打包检查](../../.github/workflows/release.yml)，分别构建 Windows x64 安装器和两种架构的未签名 macOS DMG。[分发检查](../../.github/workflows/r2-publish.yml) 在自己的干净 Runner 中按 Yarn 锁文件安装、生成索引，再根据市场描述、插件档位和包清单核对每个包名和版本。索引预演允许尚未发布的 npm 版本。正式分发仍检查 npm 上的版本是否可安装。

## README 文件怎么分工

目前外层仓库有两份正式的产品 README，另保留一个旧链接兼容入口：

- [`README.md`](../README.md)：中文产品入口。
- [`README.en.md`](../README.en.md)：英文产品入口，与中文 README 保持同一产品范围。
- [`README.zh.md`](../README.zh.md)：旧中文路径的兼容页，不维护独立内容。

`README.i18n.yaml` 只记录这两个正式入口的双语 hash，不是用户指南。`dsh-desktop-next/README.md` 和 `dsh-desktop-next/README.zh.md` 是桌面壳随源码维护的包级参考；它们比根 README 更技术化。`dsh-desktop-next/docs/` 保存 Desktop 插件服务 API 合同，不是营销页。上游同步记录见 [upstream-sync-log.md](contracts/upstream-sync-log.md)，功能规格位于仓库根目录 `specs/`。

`deepseek-harness/` 是固定版本的官方上游子模块。它自己的 README 和 `docs/` 属于上游项目，不能当作 Desktop 文档，也不在本仓库的产品文档统计中。

## 状态约定

文档会明确区分已实现能力、平台限制和 roadmap。`dsh-desktop-next` 在原生桌面壳上运行未经改动的上游 `@deepseek-ai/dsh-web-frontend` Web 界面，并通过系统能力提供 macOS 透明材质等原生增强（不再提供旧版兼容/扩展/增强三种窗口模式切换）。插件市场 [`dsh-community-market`](../dsh-community-market/README.zh.md) 与手机远程控制（`@agents-anywhere/dsh-bridge-next`）均已作为内置可选组件随包分发（新 Profile 默认关闭，可在插件页手动启用）。
