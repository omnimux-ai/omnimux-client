# 晋级 `omnimux-video` 至 `preview` 并统一 `video_analyze` 工具指引（#547）

- **工单**：[#547](https://github.com/omnimux-ai/omnimux-client/issues/547)
- **影响范围**：`app/config/plugin-tiers.json`、`plugins/plugins/omnimux-video`、`plugins/plugins/omnimux-market`、`plugins/plugins/omnimux`、`plugins/plugins/omnimux-inspiration`

## 背景与根因

1. `omnimux-video@0.1.2` 已在 npm 发布且内置本地 `ffmpeg` 能力检测（缺少时明确给出 `ffmpeg-missing` 安装提示），但此前停留在 `beta` 档并声明 `"listedByDefault": false`，导致新建和默认 `preview` 配置无法开箱使用视频拆解与切镜抽帧工具。
2. `omnimux` 的统一引用导航（`plugins/plugins/omnimux/src/workbench/reference-navigation.js`）与 `omnimux-inspiration` 的 `inspiration_create` 工具描述仍指引已下线工具名 `video_breakdown_analyze` 及 `url` 参数，而非当前实际注册的 `video_analyze`（参数 `video`）。

## 假设

1. 将 `omnimux-video` 从 `beta` 移入 `preview`、移除 `"listedByDefault": false` 并同步 `omnimux-market` 的 1:1 内置目录，可通过分层校验、桌面发行索引预演（含在线 npm `assertPublished()` 检查）及市场端到端测试。
2. 将引用导航与灵感入库描述切换为 `video_analyze`（`video` 参数）后，Agent 首次收到 `@inspiration/` 或视频网址导入结果时能直接命中真实注册工具。

## 证伪方式

1. 在修改 `reference-navigation.js` 前先行更新 `context-injector.test.js` 与 `reference-navigation.test.js` 断言，运行 `node --test` 在修复前 2 项新增/更新用例失败；应用修复后 18/18 全绿，且 `omnimux-inspiration/src/tools.test.js` 验证 `inspiration_create` 描述命中 `video_analyze` 并排除 `video_breakdown_analyze`。
2. 发行前在 `app/` 执行 `plugin-tiers.mjs --check`、`test:release-guards`、`next-profile-upgrade.spec.ts` 及临时目录 `build-plugin-index.mjs` + `verify-plugin-index.mjs` 预演，确认 8 个已描述 `preview` 插件（含 `omnimux-video@0.1.2`）索引完整。

## 实施范围

- `app/config/plugin-tiers.json` 与 `plugins/plugins/omnimux-video/package.json`：晋级 `omnimux-video` 至 `preview`，保留 `ffmpeg-missing` 清晰提示且不打包原生 `ffmpeg`。
- `plugins/plugins/omnimux-market/src/builtin-plugins-catalog.js`、`lib/builtin-plugins-catalog.js` 与目录单测：`omnimux-video` 同步为 `preview`，`preview` 插件总数从 9 升至 10（总内置插件数仍为 16）。
- `plugins/plugins/omnimux/src/workbench/reference-navigation.js`、`plugins/plugins/omnimux-inspiration/src/index.js` 及关联测试：改用 `video_analyze` 与 `video` 参数。

## 旧标准变更

- `plugins/plugins/omnimux-market/src/client/plugins-column.e2e.test.js` :: `Chromium E2E：PluginsColumnTab 真实渲染在亮/暗双主题、宽/窄视口、四档徽标、骨架与错误重试态均合规`
  - 原断言：`assert.equal(metrics.prodIds.length, 9)`，要求正式通道展示 9 个 `preview` 插件。
  - 必须改的理由：`omnimux-video` 依据 #547 正式从 `beta` 晋级至 `preview`，正式通道可见与预装插件数量按单源配置从 9 增至 10（总数 16 不变）。
  - 新期望证据：`assert.equal(metrics.prodIds.length, 10)` 与 Chromium E2E 全量指标（对比度、徽标、窄屏布局）在 `omnimux-market test` 中实测通过。
- `plugins/plugins/omnimux-market/src/client/ux-overhaul-market.test.js` :: `M-03: PluginsColumnTab removes fake localStorage switches and uses honest 4-char categories`
  - 原断言：`assert.equal(prodCards.length, 9)`，硬编码正式通道卡片数为 9。
  - 必须改的理由：`omnimux-video` 晋级至 `preview` 后 `PREVIEW_PLUGINS_CATALOG.length` 为 10，该硬编码期望不再符合真实分层真源。
  - 新期望证据：`assert.equal(prodCards.length, PREVIEW_PLUGINS_CATALOG.length)` 与 `assert.equal(prodCards.length, 10)` 在 `omnimux-market test` 中通过。
- `plugins/plugins/omnimux/src/workbench/context-injector.test.js` :: `carries the recommended action with the material when attached context has a unified reference`
  - 原断言：`assert.match(injected, /video_breakdown_analyze/)`，验证上下文导航推荐已下线工具名。
  - 必须改的理由：统一虚拟引用导航已由 #547 切换至真实已注册工具 `video_analyze`（`video` 参数），旧工具名在运行时不存在。
  - 新期望证据：`assert.match(injected, /video_analyze/)` 在 `context-injector.test.js` 9/9 用例中通过。
- `plugins/plugins/omnimux/src/workbench/reference-navigation.test.js` :: `builds a navigation block naming the reference, the tool and the forbidden action`
  - 原断言：通过 `new RegExp(RECOMMENDED_BREAKDOWN_TOOL)` 隐式匹配 `'video_breakdown_analyze'`。
  - 必须改的理由：#547 将 `RECOMMENDED_BREAKDOWN_TOOL` 修复为 `'video_analyze'` 并将参数提示由 `url` 修正为 `video`，必须显式锁定新工具名与参数名避免回退。
  - 新期望证据：`assert.equal(RECOMMENDED_BREAKDOWN_TOOL, 'video_analyze')` 与 `assert.match(hint, /video_analyze 的 video 参数/)` 在 `reference-navigation.test.js` 8/8 用例中通过。
