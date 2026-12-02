# 修复本地 Agent / 本机 CLI 面板加载占位与扫描过渡状态

关联工单：[#553](https://github.com/omnimux-ai/omnimux-client/issues/553)

## 背景与根因

1. `plugins/plugins/omnimux/src/client/RuntimeModeSection.jsx` 中的 `AgentPanel` 以 `agents = []` 初始化，未区分「初始扫描进行中」「扫描失败」「确认为零结果」三种完全不同的语义状态。
2. 在引导页「本地 Agent」（`NativeRuntimeSetup.jsx`，`showEmptyState={true}`）挂载后、`GET /omnimux/agents` 扫描本机 CLI 尚未返回前，`showEmptyState && agents.length === 0` 会立即成立，页面直接在没有任何几何占位的情况下闪现「未发现已安装的助手程序」，随后卡片返回时再发生约 `168px` 的垂直高度跳变。
3. 点击「重新扫描」后，扫描按钮既没有禁用也没有切到 `locales.js` 中已定义但长期闲置的 `runtime.scanning`（「扫描中…」），也缺少代际并发保护。
4. 首次 `/omnimux/agents` 返回 HTTP 错误或异常载荷时，`refreshAgents()` 仅安静忽略错误，让 `agents` 保持空数组，把扫描故障伪装成「未发现已安装的助手程序」。

## 方案与状态矩阵

1. 在 `plugins/plugins/omnimux/src/client/agent-live-view.js` 导出常量 `AGENT_SKELETON_COUNT = 4` 与纯状态推导函数 `resolveAgentPanelViewState({ scanPhase, scanning, agentCount, showEmptyState })`，按唯一互斥状态分发界面渲染：
   - `loading`：仅当尚无已载入卡片且首轮扫描尚未完成时进入。渲染与真实 2×2 卡片网格等高的 4 张 `.omx-agent-skeleton-card` 骨架屏（禁用点击、`role="status"`、`aria-busy="true"`、`aria-label="扫描中…"`），使用合成层 `transform: translateX(...)` 微光扫过并在 `prefers-reduced-motion: reduce` 下折叠为低频呼吸提示；不渲染空态提示。
   - `rescanning`：已有卡片时点击「重新扫描」，保留既有 `.omx-agent-card` 原地不卸载，网格容器附加 `.is-scanning` 轻度柔化且扫描按钮进入 `loading` 禁用态并显示「扫描中…」，同时通过自增请求序号 `scanSeqRef` 丢弃乱序旧响应。
   - `ready`：扫描成功且返回卡片时，禁用骨架屏，网格附带轻量入场动画 `.is-loaded` 呈现真实卡片；点击继续或扫描完成后恢复空闲态。
   - `empty`：仅当首轮扫描明确成功返回且 `agents.length === 0`、且 `showEmptyState === true` 时才显示「未发现已安装的助手程序」。
   - `error`：当 `agents.length === 0` 且扫描请求失败时，退出骨架屏，显示可恢复错误条 `.omx-agent-scan-error`（`role="alert"` + 失败说明 +「重试」按钮），不得展示虚假空态。
2. 后台窗口聚焦静默刷新（`autoRefresh`）：当已有卡片数据时以 `silent: true` 悄悄更新，不闪烁骨架屏也不禁用正在操作的用户按钮。
3. 设置页「本机 CLI」（`showInstallSummary={true}`）：初始扫描阶段头部状态胶囊显示「扫描中…」，不再隐去或显示无意义零值；扫描完成后切换为「已安装 X / 已知 Y」。
4. Token 与规范约束：所有新样式仅消费宿主已声明的 `--dsw-alias-*` 与 `--omnimux-motion-*` 变量，零裸色字面量，零 `transition: all`，零中点分隔符。

## 用户操作旅程

1. 用户首次进入「运行方式」后点击「本地 Agent」，进入「本机 CLI」配置面板：
   - `/omnimux/agents` 尚未返回前：立刻看到与目标网格高度一致的 4 张骨架占位卡片、标题微光过渡动画与「扫描中…」禁用按钮；不出现「未发现已安装的助手程序」。
   - `/omnimux/agents` 返回 4 个助手行：骨架消失，4 张助手卡平滑落位，几乎零垂直跳变。
   - `/omnimux/agents` 返回 0 个助手行：骨架退出后再呈现空态提示。
   - `/omnimux/agents` 首次扫描返回 HTTP 500：骨架退出，出现错误提示与重试按钮；点击重试并在随后恢复响应时直接切换为真实助手卡片。
2. 用户在已有卡片视图下点击「重新扫描」：卡片列表保持稳定，按钮切至「扫描中…」并禁用防重入，旧请求后发先至/后发后至时不被覆盖，新响应到达后恢复交互。

## 验收标准与双向证伪

- **AC-1（几何占位与防空态误报）**：首次扫描挂起期间，`[data-agent-scan-state="loading"]` 内存在 4 张 `.omx-agent-skeleton-card`，网格双列（1280px）/ 单列（390px）排版无横向溢出，「未发现已安装的助手程序」文案不可见；桌面端与窄屏下加载态与已载入 4 张卡片的外壳高度差 `<= 8px`。
- **AC-2（重扫与乱序防护）**：已有卡片触发手动重扫时 `.omx-agent-card` 保留且数量不归零，按钮显示「扫描中…」并禁用；后发响应优先收敛，乱序过期响应被丢弃。
- **AC-3（可恢复失败态与无障碍减弱动态）**：首次扫描失败后骨架归零且不出现空态文案，呈现 `[role="alert"][data-agent-scan-state="error"]` 并可通过点击重试恢复；`prefers-reduced-motion: reduce` 禁用扫光位移动画并保留可读过渡反馈。
- **AC-4（门禁全绿）**：`verify-dsw-tokens.mjs`、`scan-ui-gates.mjs`、`omnimux` 单测、真实 Chromium E2E（亮暗双主题 + 宽窄双视口）与跨插件构建全绿。
- **双向证伪**：移除 `RuntimeModeSection.jsx` 中的骨架与 `scanPhase` 分支（恢复为初始空数组直接判断 `agents.length === 0`）后，`NativeRuntimeSetup.behavior.test.mjs` 与 `agent-scan-loading.e2e.test.js` 均精确断言失败（报缺少 `.omx-agent-skeleton-card`、误现空态提示及壳高度差超限）；恢复修复后全部通过。
