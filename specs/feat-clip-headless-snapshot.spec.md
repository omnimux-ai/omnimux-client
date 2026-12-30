# feat(clip): 支持无前台窗口的 clip_snapshot 无头渲染（已保存工程与影子草稿）

## 假设

1. 当用户切走标签页、收起剪辑侧栏或仅通过无头 `clip_edit` 维护已保存工程（`projectId`）或影子草稿（`draftId`）时，`clip_snapshot` 复用本插件既有隔离无头 Chromium CDP 沙箱直接驱动 OpenReel 原生 `VideoEngine`，可以在不打开前台窗口、不抢占焦点、不改写 live UI 状态的前提下，产出与可见编辑器同源的高保真合成 PNG 帧。
2. 保留可见编辑器优先路由（存在匹配可见租约或显式 `autoOpen: true` 时走实时编辑器）并对无 `projectId`、缺失可见视频素材、缺少 Chromium 可执行文件保持 fail-closed 拒止，可同时避免盲剪与静默黑帧风险。

## 证伪方式

1. 单元测试 `plugins/plugins/omnimux-clip/src/live/headlessSnapshot.test.js`：验证采样时间边界（含终端 `duration - 1/fps` 钳位）、可见素材筛选（忽略隐藏轨与纯音频）、沙箱 HTTP 字节范围与安全头/403 拒止、live 优先路由、无窗口 `projectId` 无头路由、影子草稿 `draftId` 渲染与过期版本冲突拒止、`media_missing` fail-closed 以及未传 `projectId` 时仍抛 `EDITOR_NOT_VISIBLE`。
2. 真实 Chromium 端到端测试 `plugins/plugins/omnimux-clip/src/live/live/headlessSnapshot.live.test.js`（脚本 `test:snapshot:live`）：在零可见窗口下对包含真实 MP4、PNG、纯色层、标题文字与字幕的工程以及追加标题的影子草稿执行真实 `clip_snapshot`，核验输出 PNG 尺寸、非空白像素分布、草稿帧与基线帧差异，并人工目视审看成品帧。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture
- 决策边界：为 `clip_snapshot` 增加无前台窗口渲染路径，同时覆盖已保存 `projectId` 与影子草稿 `draftId`，复用本仓隔离回环 HTTP 沙箱 + 出站代理阻断 + OpenReel 原生 `VideoEngine` 保证视觉一致性与安全边界，不破坏既有实时编辑器路由、`autoOpen` 语义和 `budget-baseline.json` 工具定义预算。

### 对标 1：Augani/openreel-video

- 来源：Augani/openreel-video
- 固定版本：ed150e8900a6b75713d4fd57418ea132e1a0a888
- 证据引用：https://github.com/Augani/openreel-video/blob/ed150e8900a6b75713d4fd57418ea132e1a0a888/apps/desktop/src/main/mcp/editor-window.ts 和 https://github.com/Augani/openreel-video/blob/ed150e8900a6b75713d4fd57418ea132e1a0a888/apps/desktop/src/main/mcp/renderer-bridge.ts
- 证据等级：source-read
- 许可证核验：MIT，仅借鉴无可见窗口按需渲染与不抢前台焦点理念，未复制上游代码。
- 借鉴点：剪辑器未在前台打开时仍能响应抽帧与检视请求，避免迫使 Agent 退回盲剪。
- 不采用及原因：不采用创建隐藏 Electron `BrowserWindow` 承载主编辑器 IPC 的方式，因为 Host 侧独立无头 Chromium 沙箱同时支持无 Electron 壳环境/CI 验收、隔离外部网络，且天然可渲染影子草稿而不触碰实时 UI Store。
- 反面样本或已知限制：隐藏渲染窗需要长期驻留桌面进程内存并耦合窗口生命周期；独立无头 Chromium 则存在冷启动耗时，需要在单次调用内复用同一页完成最多 6 帧采样并及时回收子进程。

### 对标 2：robbietilton/Editroom

- 来源：robbietilton/Editroom
- 固定版本：34eefa77b8a76a6d012d4a7f98cae8efae62f0bd
- 证据引用：https://github.com/robbietilton/Editroom/blob/34eefa77b8a76a6d012d4a7f98cae8efae62f0bd/Editroom/MCP/MCPTools.swift 和 https://github.com/robbietilton/Editroom/blob/34eefa77b8a76a6d012d4a7f98cae8efae62f0bd/Editroom/Magic/MCPDraft.swift
- 证据等级：source-read
- 许可证核验：MIT，仅借鉴直接从草稿状态渲染合成帧的工具契约，未复制 Swift/AppKit 源码。
- 借鉴点：`get_frame` 支持直接对暂存草稿取帧验证，让 Agent 在提交撤销步前确认字幕遮挡、构图和切点。
- 不采用及原因：不依赖 macOS 原生 AppKit/Metal 合成器，保持跨平台 Web/Node/OpenReel 单一渲染语义。
- 反面样本或已知限制：仅支持单机原生窗口且无法独立运行在跨平台 Host/CI 环境。

### 对标 3：nexu-io/openmotion

- 来源：nexu-io/openmotion
- 固定版本：7390abc9237e80bf1846d5975f00a532c5c5466c
- 证据引用：https://github.com/nexu-io/openmotion/blob/7390abc9237e80bf1846d5975f00a532c5c5466c/scripts/verify-export.ts
- 证据等级：source-read
- 许可证核验：Apache-2.0，仅借鉴无头画面核验与实时 UI 解耦原则，未复制代码或模板资产。
- 借鉴点：将合成渲染与画面验收从前台编辑器剥离，作为独立可验证工具输出。
- 不采用及原因：不改用纯 FFmpeg 自建第二套合成管线，因为 FFmpeg 难以与 OpenReel 原生字幕动效、调色 Look、图形变换、遮罩与转场保持 1:1 像素一致，容易产生「预览像、导出不像」漂移。
- 反面样本或已知限制：独立合成器维护成本高且易与主编辑器视觉规则失步；因此本仓直接复用 `VideoEngine` 构建无头浏览器包 `lib/openreel-headless-snapshot.js`。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动） | 零新构建产物 | 切走标签页或纯无头编辑时 `clip_snapshot` 必报 `EDITOR_NOT_VISIBLE` / `EDITOR_OFFLINE`，Agent 退回盲剪或外部脚本 | 任意未前台展示工程的视觉复核均失败 | 放弃 |
| 方案 B（隐藏 Electron BrowserWindow） | 复用桌面壳渲染器 | 强绑定桌面壳，无法在纯 Node/CI 独立运行，且易与实时 Store/草稿状态耦合 | 无桌面壳或并行多草稿预览时受阻 | 放弃 |
| 方案 C（纯 FFmpeg 复刻多轨合成） | 无 Chrome 依赖、冷启动快 | 缺失 OpenReel 字幕样式、调色、变换、图形与转场一致性，维护双份渲染逻辑 | 含花字/字幕/Look/动画的工程抽帧结果与真实成片不一致 | 放弃 |
| 方案 D（隔离无头 Chromium + 原生 `VideoEngine` 沙箱包） | 与实时编辑器 1:1 同源渲染；不抢焦点；同时支持已保存 `projectId` 与影子草稿 `draftId`；复用既有 `sandboxServer` 出站阻断与 CDP 框架 | 依赖本机 Chrome/Chromium 可执行文件，冷启动耗时高于内存直读 | 本机无 Chrome 时显式返回 `snapshot-chrome-missing` 提示安装或改用 `autoOpen=true` | 采用 |

### 证伪条件与最小验证

- 推翻条件：若 `VideoEngine` 在无头 Chromium 沙箱内无法打包或无法正确解码 MP4/PNG/文字/字幕（产出空白帧），或出站拦截代理允许了非 token URL，或工具定义预算突破 `budget-baseline.json`（`1.1x`），即推翻并回退重设计。
- 最小实验：先构建 `lib/openreel-headless-snapshot.js`，再用 `test:snapshot:live` 在零可见窗口下验证真实 MP4 + PNG + 标题 + 字幕与影子草稿的 PNG 合成输出，并目视审看渲染帧，随后跑全量单测与门禁。
- 原创与许可证声明：本变更全部为原创实现，复用本仓已有的 OpenReel `VideoEngine` 与 `motion/sandboxServer` 隔离机制，未复制第三方代码、模板或视觉资产。

## 旧标准变更

- `plugins/plugins/omnimux-clip/src/live/headlessEdit.test.js` :: `supports opt-in autoOpen on clip_snapshot and clip_export while keeping fail-closed defaults`
  - 原断言：未传 `autoOpen: true` 时调用 `clip_snapshot({ projectId: 'snap-proj', times: [0] })` 期望抛出 `EDITOR_NOT_VISIBLE`。
  - 变更理由：本 PR 的核心契约变更就是支持在无可见编辑窗口时对已保存 `projectId` 执行无头 `clip_snapshot` 渲染，不再报 `EDITOR_NOT_VISIBLE`；未传 `projectId` 时以及 `clip_export` 未传 `autoOpen: true` 时仍保持 `EDITOR_NOT_VISIBLE` fail-closed 拒止。
  - 新期望证据：该用例保留对 `clip_snapshot({ times: [0] })` 与 `clip_export({ projectId: 'snap-proj', confirm: true })` 的 `EDITOR_NOT_VISIBLE` 断言，并在 `plugins/plugins/omnimux-clip/src/live/headlessSnapshot.test.js` 与 `plugins/plugins/omnimux-clip/src/live/live/headlessSnapshot.live.test.js` 验证带 `projectId` 与 `draftId` 的无头渲染及 live 优先路由。
