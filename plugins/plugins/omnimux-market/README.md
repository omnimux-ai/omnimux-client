# omnimux-market (插件市场)

OmniMux 的 DeepSeek Harness 插件市场：一个插件、四个 tab——**技能 / 插件 / 专家 / 连接器**。基于开源的 [@cocofhu/skillhub](https://github.com/cocofhu/skillhub) v0.2.13（MIT）二次开发，fork 改名而来。

- **取代** 第三方插件 [`@cocofhu/skillhub`](https://www.npmjs.com/package/@cocofhu/skillhub)（原版请自行禁用，功能已全部包含在本插件）
- **取代** `omnimux-gallery`（已标记 DEPRECATED 待下线，其「专家 / 技能 / 连接器」能力已迁移到本插件的对应 tab）

## 功能

侧栏底部的 **插件市场** 按钮在聊天区打开独立面板，四个 tab 可切换：

| Tab | 数据来源 | 能做什么 |
| --- | --- | --- |
| 技能 | `catalog/index.json` 技能索引（378 条：`370` `skill` + `8` `suite`；本地 `catalog/skills/` 含 29 个目录，插件根目录 `skills/` 含 19 个随包技能目录，共享知识内核通过 `kernel-checksums.json` 校验，`catalog-provider.js` 绑定物理 `resourceBase` 与 `path`）与 [SkillHub](https://skillhub.cn) 公开 API | 关键词 / 分类搜索，卡片点开详情（概述、版本历史、TRACE 评测），zip 安装、指定版本、卸载 |
| 插件 | SkillHub 的 DSH 插件目录（GitHub MIT 开源插件） | 分类浏览、仓库详情；在桌面端点击插件卡片直接跳转至 DSH 内置插件详情页，同时保留 install-plan 校验 pinned commit 后的安装与重启能力 |
| 专家 | 本地静态目录 `catalog/`（106 条：专家与专家团） | 分类 / 关键词过滤；仅在用户显式需求触发或点击卡片时 **召唤**（未安装先装进 skills 目录，把 `/技能名` 手势写入当前输入框）；不主动引导切换角色预设（默认单预设 `omni-agent`） |
| 连接器 | 本地静态目录 `catalog/`（12 条） | 点卡片切换 **安装 / 卸载**；MCP 连接器写入 profile 的 `cordis.patch.yml` 托管段（见下） |

对话流内同样可用技能搜索卡片与详情抽屉；界面跟随 Harness 中英文。

### 连接器装卸需要重启 Host

连接器本质是 profile `cordis.patch.yml` 里的 MCP 客户端行，**只在 Host 启动时读取**。安装 / 卸载成功后请重启 `dsh web`（或对应 Host）才生效，面板会给出提示。

MCP 行写在 `# --- omnimux-market managed ---` 与 `# --- end omnimux-market managed ---` 注释对之间（行 id 前缀 `esc-mcp-`，与 omnimux-gallery 互认已装状态）。**请勿手编托管段**——卸载时插件只回收自己写的内容，标记对之外的用户内容一个字节都不会动。

## 环境要求

- Node.js 22+
- DeepSeek Harness Web（`dsh web`）

## 安装

```sh
dsh plugin --profile omnimux add omnimux-market
```

或随 OmniMux 仓库物化分发（维护者从 fork 主入口执行）：

```sh
cd <omnimux-client 检出目录>/app
corepack yarn omnimux:sync --isolated --wait omnimux-market
corepack yarn omnimux:restart dev --wait
```

安装后重启 Host 并强制刷新浏览器。本地开发见下文「开发」。

## 目录数据来源

`catalog/`（`index.json`、`skills/`、`preset-skills.json`、`kernel-checksums.json` 与头像）由本仓与预设货架真源 `plugins/presets/omni-agent/preset-shelf.json` 共同治理，受 [跨仓 Skill 资产分层治理契约](../../docs/contracts/cross-repo-skill-governance.md)、`plugins/scripts/generate-preset-skills.mjs --check` 与 `plugins/scripts/verify-skill-kernel-sync.mjs` 约束。历史来源背景包含已停用的 `omnimux-gallery` 同步流程。

## 配置

**设置 → 插件 → 插件配置 → 插件市场**：API 地址、安装目录（默认 `$DSH_HOME/skills`）、搜索结果上限。保存即时生效，写入用户目录的 `omnimux-market.json`，不进 git。

自更新已禁用（fork 已分叉，上游 release 会覆盖改名）：版本随 omnimux-client 仓库发布，不走 GitHub release 更新。

## 开发

```sh
cd plugins/plugins/omnimux-market
pnpm install
pnpm run build
pnpm test
```

本插件共注册 15 个 Agent 工具（SkillHub、Plaza 专家、插件与 MCP 连接器四个域），详见[工具契约清单](../../docs/contracts/plugin-agent-tools-inventory.md#38-omnimux-market插件技能专家连接器广场)。

源码 `src/`，构建产物 `lib/`（由 `prepare` 生成，不进版本库）。客户端按标准 ES 模块拆分在 `src/client/*.js`（入口 `src/client/apply.js`，跨模块共享可变态集中在 `src/client/runtime-state.js`），`npm run build` 通过 `scripts/concat-client.mjs` 调用 `esbuild` 打包成单个 ModuleLoader 文件 `lib/client.js`（宿主只认这一份）。合入前在隔离工作树完成相关自动化/静态检查、隔离浏览器验收与独立评审，通过必需 CI 与合并队列；合入后从 `main` 物化 Dev，重新加载目标 Host 或刷新指定页面并复核运行版本。详见 [插件验证规范](../../AGENTS.md#verification) 与 [本地开发与交付](../../README.md#本地开发与交付)。

## 安全

安装第三方技能 / 插件等于在本机落下可被 Agent 读取的文件或代码。连接器安装会把 MCP 客户端行写进 profile。请只安装你信任的来源。

## 许可证

[MIT](LICENSE)

基于 [@cocofhu/skillhub](https://github.com/cocofhu/skillhub) v0.2.13（MIT）二次开发，版权与修改说明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。SkillHub、DeepSeek 等名称归其各自所有者，本项目与它们没有从属或背书关系。
