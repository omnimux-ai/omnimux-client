# 本地 Agent 引导页主操作按钮归位与顺序修复（Issue #560）

## 问题与根因

在首次启动引导的「本地 Agent」页面（`NativeRuntimeSetup` 复用 `AgentPanel`）中，选中未连接但支持账号订阅的 Agent（如 `Codex CLI`，状态为 `可复用本机登录`）后，存在两处叠加缺陷：

1. **底部主按钮消失**：`RuntimeModeSection.jsx` 中的 `showContinueFooter` 仅在「未选中 / 非订阅型 CLI / 已连接订阅 / 无可用授权入口的已装 CLI」时显示卡片底部栏 `.omx-agent-footer`；选中 `Codex CLI` 或 `Claude Code` 后 `showContinueFooter` 为 `false`，右下角原本的「继续」按钮突然消失。
2. **操作与表单顺序倒置且文案像前置登录**：页面把真正的完成提交按钮「使用本机 Codex CLI 登录」放在「模型」下拉框上方（`.omx-agent-detail-actions`），导致用户按自上而下阅读习惯选完模型 `gpt-6.2-sol` 后，视线落向卡片及页面右下角时只看到宿主导航栏的「跳过」，误以为必须点「跳过」继续而丢失全部配置。

## 假设

用户在首次启动引导的「本地 Agent」界面中，从上到下完成「选择本地 Agent 卡片 -> 选择模型」后，自然预期卡片右下角提供明确的完成提交主按钮（「复用本机登录并继续」/「浏览器登录并继续」/「继续」），而不是在卡片中部点击看似前置登录的按钮；若把唯一主按钮放在模型下拉上方并隐藏卡片底部栏，用户选完模型后只能看到页面最底部的宿主「跳过」按钮，从而误点击丢弃配置。

## 证伪方式

在受控单测与真实 Chromium DOM/几何渲染（`NativeRuntimeSetup.behavior.test.mjs` 与 `agent-onboarding-footer.e2e.test.js`，覆盖亮暗双主题与 1280px/375px 视口）中断言：`#omx-agent-model-codex` 位于 `.omx-agent-footer` 上方、`复用本机登录并继续` 位于底部栏右侧且次要授权按钮位于左侧、提交携带所选 `model`、OAuth 进行中不重复渲染底部主按钮、设置页保留原授权文案。临时将 `RuntimeModeSection.jsx` 与 `styles.js` 还原到 `origin/main` 复跑新增测试，确认因缺少 `.omx-agent-footer` 或位置倒置而真实失败；恢复改动后全绿。

## 选型与取舍

采用**方案 A（调整顺序 + 单一主提交锚点归位卡片右下角）**：

- 保持卡片内自上而下顺序：**Agent 卡片网格 -> 模型选择器 -> 提示/内联 OAuth 区域/次级维护操作 -> 卡片底部栏 `.omx-agent-footer`**。
- `.omx-agent-footer` 在除「正在进行 OAuth 授权（`.omx-oauth-box` 可见）」外的全部状态保持可见：左侧放次要授权按钮（如「使用浏览器独立登录」「设备码登录」），右侧固定放单一主按钮。
- 按是否传入 `onVerified` 区分引导页与设置页文案：
  - **引导页模式（`onVerified` 存在）**：显式传达“完成登录并进入应用”（`复用本机登录并继续` / `浏览器登录并继续` / `设备码登录并继续` / `授权码登录并继续`；已连接或纯本机 CLI 为 `继续`）。
  - **设置页模式（无 `onVerified`）**：保留原授权动词语义（`使用本机 {name} 登录` / `浏览器登录` 等），同样使用底部栏锚定布局，避免与模型选择倒置。
- 不修改上游 DSH 补丁 `DesktopOnboardingNavigation` 的 `{ busy, onBack, onSkip }` 宿主导航契约（避免每次子模块升级产生冲突），与同系引导页「使用自己的 Key」（`TextKeyPanel`）保持一致的卡片底部右下角提交模式。

## 状态矩阵与契约

| Agent 状态 | 模型选择器 | OAuth 内联区 | Footer 可见 | Footer 左侧次要操作 | Footer 右侧主按钮（引导 / 设置） |
| --- | --- | --- | --- | --- | --- |
| 未选中 | 隐藏 | 隐藏 | 是（禁用） | 无 | `继续`（`disabled`） |
| 可复用本机登录（未连接） | 已装 CLI 时显示 | 隐藏 | 是 | `[使用浏览器独立登录?, 设备码登录?]` | `复用本机登录并继续` / `使用本机 {name} 登录` |
| 需账号授权且未连接（未装/密钥串限制） | 已装 CLI 时显示 | 隐藏 | 是 | 其余 `oauthMethods` | 首个 OAuth 方法：`浏览器登录并继续` 等 / 原文案 |
| 正在 OAuth 授权中 | 按 CLI/连接态 | 显示 `.omx-oauth-box` | 否 | 无 | 隐藏，避免与内联 `打开授权页` 重复主按钮 |
| 已连接订阅 / 仅本机 CLI | 显示 | 隐藏 | 是 | 无 | `继续` |

### 新增纯函数归属

- 在 `plugins/plugins/omnimux/src/client/agent-live-view.js` 导出 `resolveAgentFooterPlan({ selected, selectedOAuth })`，统一决定 Footer 可见性、主操作类型（`import` / `oauth` / `continue`）与次要 OAuth 列表，UI 不再散落重复条件判断。

## 验收条款

1. **视觉与几何**：在深色 / 浅色双主题及桌面（1280px）/ 窄屏（375px）视口下，选中 `Codex CLI`（`可复用本机登录`）时：
   - `#omx-agent-model-codex` 位于 `.omx-agent-footer` 上方（`modelRect.bottom <= footerRect.top`）；
   - `.omx-agent-footer` 右侧仅有一个 `primary` 主按钮 `复用本机登录并继续`，左侧为次要授权按钮，窄屏自动换行且零横向溢出（`scrollWidth <= clientWidth`）；
   - 选中未安装 CLI 的 `Claude Code`（`账号授权`）时不渲染空的 `.omx-agent-model-section`，`.omx-agent-footer` 右侧显示 `浏览器登录并继续`。
2. **交互与请求载荷**：选择 `gpt-6.2-sol` 后点击 `复用本机登录并继续`，发送 `POST /omnimux/agents/import-auth` 且请求体包含 `{ id: 'codex', model: 'gpt-6.2-sol' }`，随后发送 `PUT /omnimux/runtime/mode` 完成引导；点击宿主「跳过」仍只本地关闭弹窗且不写配置。
3. **OAuth 与设置页兼容**：发起 OAuth 后 `.omx-agent-footer` 隐藏，点击「取消」后恢复；不传 `onVerified` 的设置页场景保留原有授权按钮文案并位于模型下拉框下方。
4. **双向证伪与回归测试**：新增单元测试、`NativeRuntimeSetup.behavior.test.mjs` 行为测试与 `agent-onboarding-footer.e2e.test.js` Chrome 几何 E2E；回退核心修复代码时新增行为与 E2E 用例真实失败，恢复后全绿。

## 旧标准变更

- `plugins/plugins/omnimux/src/client/NativeRuntimeSetup.behavior.test.mjs` :: `Route 1: allows selecting uninstalled Codex and drives browser OAuth + manual code submit`
  - 原断言：选中未安装 CLI 的 Codex 后通过 `byText(document, '浏览器登录')` 触发 OAuth。
  - 变更理由：Issue #560 将引导页主操作按钮归位卡片右下角并采用显式完成文案（`浏览器登录并继续`），原 `浏览器登录` 按钮文案保留给设置页模式并由独立回归用例验证。
  - 新期望与证据：校验未安装 CLI 的订阅助手不渲染空 `.omx-agent-model-section`，`.omx-agent-footer` 右侧渲染主按钮 `浏览器登录并继续`、左侧渲染次要按钮 `设备码登录`，点击后发起 `/omnimux/agents/oauth/start`，OAuth 进行中隐藏底部栏并在点击「取消」后恢复，最终提交 `/omnimux/agents/oauth/submit`（31/31 相关测试通过）。

- `plugins/plugins/omnimux/src/client/NativeRuntimeSetup.behavior.test.mjs` :: `Route 2: imports local signed-in Codex CLI credentials and completes onboarding`
  - 原断言：通过模型上方按钮 `byText(document, '使用本机 Codex 登录')` 触发本机 CLI 凭据复用。
  - 变更理由：Issue #560 修复模型下拉框与主提交按钮顺序倒置问题，并将引导页主按钮归位至 `.omx-agent-footer` 右侧（文案明确为 `复用本机登录并继续`；原 `使用本机 {name} 登录` 保留给设置页模式并由独立用例守护）。
  - 新期望与证据：校验 `#omx-agent-model-codex` 严格位于 `.omx-agent-footer` 之前、移除旧顶部 `.omx-agent-detail-actions`、次要登录按钮置于 `.omx-agent-footer-secondary`、主按钮 `[data-agent-footer-primary="import"]` 显示 `复用本机登录并继续`，选择 `gpt-6.2-sol` 后发送携带 `{ id: 'codex', model: 'gpt-6.2-sol' }` 的 `POST /omnimux/agents/import-auth` 与 `PUT /omnimux/runtime/mode`（31/31 相关测试通过）。
