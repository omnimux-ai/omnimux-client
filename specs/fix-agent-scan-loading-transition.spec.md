# 修复本地 Agent / 本机 CLI 面板加载占位与扫描过渡状态

关联工单：[#553](https://github.com/omnimux-ai/omnimux-client/issues/553)

## 假设

1. `AgentPanel` 原本只保存 `agents = []`，把「首次 `/omnimux/agents` 扫描进行中」「请求失败」与「后端明确返回零个助手」三种互不兼容的状态折叠进同一个空数组，导致引导页（`showEmptyState={true}`）挂起期间立刻闪现「未发现已安装的助手程序」，点击「重新扫描」也缺乏禁用态与过渡提示。
2. 在前端用显式阶段状态机 `resolveAgentPanelViewState({ scanPhase, scanning, agentCount, showEmptyState })` 区分 `loading / error / empty / rescanning / ready / idle`，并用 4 张与真实助手卡等高（`78px` 起）的 `.omx-agent-skeleton-card` 骨架网格占住版面、用自增序号 `scanSeqRef` 与 `scanningRef` 协调并发刷新，就能在不改变 `/omnimux/agents` 后端契约与既有助手卡片排版的前提下消除虚假空态闪现、大幅收敛高度跳变（桌面端 `<= 12px`）、并提供可恢复的重试路径。

## 方案与状态矩阵

1. 在 `plugins/plugins/omnimux/src/client/agent-live-view.js` 导出常量 `AGENT_SKELETON_COUNT = 4` 与纯状态推导函数 `resolveAgentPanelViewState({ scanPhase, scanning, agentCount, showEmptyState })`，按唯一互斥状态分发界面渲染：
   - `loading`：仅当尚无已载入卡片且首轮扫描尚未完成时进入。渲染 4 张 `.omx-agent-skeleton-card` 骨架屏（`role="status"`、`aria-busy="true"`、`aria-label="扫描中…"`），使用合成层 `transform: translateX(...)` 微光扫过并在 `prefers-reduced-motion: reduce` 下折叠为低频呼吸提示；不渲染空态提示。
   - `rescanning`：已有卡片时点击「重新扫描」，保留既有 `.omx-agent-card` 原地不卸载，网格容器附加 `.is-scanning` 轻度柔化（`prefers-reduced-motion: reduce` 下取消过渡），扫描按钮进入 `loading` 禁用态并显示「扫描中…」，同时通过自增请求序号 `scanSeqRef` 丢弃乱序旧响应。
   - `ready`：扫描成功且返回卡片时退出骨架屏，网格附带轻量入场动画 `.is-loaded` 呈现真实卡片；点击继续或扫描完成后恢复空闲态。
   - `empty`：仅当首轮扫描明确成功返回且 `agents.length === 0`、且 `showEmptyState === true` 时才显示「未发现已安装的助手程序」。
   - `error`：当 `agents.length === 0` 且扫描请求失败时，退出骨架屏，显示可恢复错误条 `.omx-agent-scan-error`（`role="alert"` + 失败说明 +「重试」按钮），不得展示虚假空态。
2. 后台窗口聚焦静默刷新（`autoRefresh`）：已有扫描进行中时直接跳过，避免后台竞态干扰 `scanning` 收敛；空闲时以 `silent: true` 悄悄更新已载入卡片，不闪烁骨架屏也不禁用控件。
3. 设置页「本机 CLI」（`showInstallSummary={true}`）：初始扫描阶段头部状态胶囊显示「扫描中…」，扫描完成后切换为「已安装 X / 已知 Y」。
4. Token 与规范约束：所有新样式仅消费宿主已声明的 `--dsw-alias-*` 与 `--omnimux-motion-*` 变量，零裸色字面量，零 `transition: all`，零中点分隔符。

## 用户操作旅程

1. 用户首次进入「运行方式」后点击「本地 Agent」，进入「本机 CLI」配置面板：
   - `/omnimux/agents` 尚未返回前：立刻看到 4 张骨架占位卡片与「扫描中…」禁用按钮；不出现「未发现已安装的助手程序」。
   - `/omnimux/agents` 返回 4 个助手行：骨架消失，4 张助手卡落位，桌面端外壳高度变化保持在 `<= 12px` 内，窄屏（`390px`）无横向溢出。
   - `/omnimux/agents` 返回 0 个助手行：骨架退出后再呈现空态提示。
   - `/omnimux/agents` 首次扫描返回 HTTP 500：骨架退出，出现错误提示与「重试」按钮；点击「重试」并在随后恢复响应时切换为真实助手卡片。
2. 用户在已有卡片视图下点击「重新扫描」：卡片列表保持稳定，按钮切至「扫描中…」并禁用防重入，并发或窗口 `focus` 静默刷新不会让 `scanning` 卡死在禁用态。

## 验收标准

- **AC-1（几何占位与防空态误报）**：首次扫描挂起期间，`[data-agent-scan-state="loading"]` 内存在 4 张 `.omx-agent-skeleton-card`，桌面双列排版（2 列）与 `390px` 窄容器均无横向溢出（`overflowPx <= 1`），「未发现已安装的助手程序」不可见；桌面端 `loading` 与 4 卡 `ready` 的外壳高度差 `<= 12px`。
- **AC-2（重扫过渡与并发竞态收敛）**：已有卡片触发手动重扫时 `.omx-agent-card` 保留且进入 `[data-agent-scan-state="rescanning"][aria-busy="true"]`，扫描按钮禁用并显示「扫描中…」；即使在重扫挂起期间触发窗口 `focus` 或旧请求乱序到达，完成后按钮仍恢复可用、内容不被过期响应覆盖。
- **AC-3（可恢复失败态与无障碍减弱动态）**：首次扫描失败后骨架归零且不出现空态文案，呈现 `[role="alert"][data-agent-scan-state="error"]` 并可通过点击「重试」恢复；编译产物包含有效的 `@media (prefers-reduced-motion: reduce)` 规则以关闭骨架扫光与 `.is-loaded` 位移动画并禁用 `.is-scanning` 过渡。
- **AC-4（门禁全绿）**：`verify-dsw-tokens.mjs`、`omnimux` 测试与真实 Chromium E2E（暗色桌面 640px 与亮色窄屏 390px）、跨插件构建及 `workspace-check` 全绿。

## 证伪方式

- 若本假设有误（例如即使不显式建模 `loading` / `error` 状态，或存在 `focus` 并发时 `scanning` 卡死，原界面也不会误报空态、跳变高度或死锁交互），则下列可观测检查会证明修复无效或多余：
  1. 暂时移除 `RuntimeModeSection.jsx` 中的 `loading` 与 `error` 渲染分支（回退到 `agents.length === 0` 直接渲染空态），运行行为测试与真实 Chromium E2E：`NativeRuntimeSetup.behavior.test.mjs` 与 `agent-scan-loading.e2e.test.js` 均精确失败（缺失 `.omx-agent-skeleton-card`、误现空态提示及 `'' !== 'loading'`）。
  2. 验证命令：`corepack pnpm --dir plugins --filter omnimux test`、`node --test plugins/plugins/omnimux/src/client/agent-scan-loading.e2e.test.js`、`node scripts/workspace-check.mjs --check`。
