# Issue #1347: 清理 omnimux-browser 扩展面板 3 份孤儿组件、TabAffinityBanner 残骸及死样式与过期文案

## 假设
- `plugins/plugins/omnimux-browser/extension/src/panel/` 下的 `UpdateCard.tsx`、`updates.ts`、`components/DomFillButton.tsx`、`components/DshInstanceSelector.tsx` 均无任何生产调用；`TabAffinityBanner` 恒返 `null`，仅保留其自动跟随 `useEffect` 即可维持原有行为。
- 对应专属 CSS（`.tab-affinity*`、`.update-*`/`.install-pill*`/`.version-pill`、`.dsh-instance-*`/`.inst-label`/`.inst-port`、`.dom-fill-*` 及已核实零引用的 `.text-size-*`/`.workspace-selector-pill*`/`.session-*`/`.hero-welcome-texts*`/`.mode-capsule-btn*`/`.draft-*`/`.thinking-dot`）与 `strings.ts` 中 `tabHandoff`/`update`/`textSize` 及零引用 `settings.*`/`app.*` 键均可安全移除。
- 保留 `background/index.ts`（`FILL_FLOAT_HOST_DOM`）、`content/fab-companion.ts`（`FILL_HOST_DOM`）、`content/dom-fill.ts`（受 `no-purple-theme.spec.ts` 与 `docs/PRD.md` 引用）、`WorkspaceSelector.tsx` 复用的 `.instance-health-dot`/`.ws-port` 等共享样式，以及 `src/text-session-model.ts`、`src/remote-host-api.ts`、`package.json` `peerDependencies` 中的 `0.1.5`/`0.2.x` 兼容垫片。

## 证伪方式
- 在 `extension/src/` 与全仓检索确认无任何生产代码引用被删组件、样式类名或词条键。
- 运行 `corepack pnpm --filter omnimux-browser test`、`corepack pnpm --dir plugins run build:all` 与 `corepack pnpm prepush:check`，全部通过且零未声明测试削弱。

## 免调研声明
本任务为既有架构审计（Issue `#1347`）锁定的 Tier 1 扩展面板死代码、死样式与过期文案清理，不修改宿主协议、扩展 storage、配对机制或 `peerDependencies`，也不改变用户可见行为，豁免外部开源对标调研。

## 旧标准变更
- `plugins/plugins/omnimux-browser/extension/tests/updates.spec.ts` :: `*`
  - 原断言：测试已废弃的 `extension/src/panel/updates.ts`（仍指向旧仓库 GitHub manifest/install 脚本 URL）。
  - 必须改的理由：`UpdateCard.tsx` 与 `updates.ts` 在生产界面零引用，本次按 `#1347` 一并移除。
  - 新期望证据：扩展其余全部宿主、面板与安全单测均通过。
- `plugins/plugins/omnimux-browser/extension/tests/float-message-and-defaults.spec.ts` :: `removes all wildcard window.parent.postMessage(..., "*") calls from panel scripts`
  - 原断言：循环检查文件列表包含已删除的 `../src/panel/components/DomFillButton.tsx`。
  - 必须改的理由：`DomFillButton.tsx` 零生产引用已移除，避免 `readFileSync` 读取不存在文件失败。
  - 新期望证据：同用例继续校验 `App.tsx`、`main.tsx`、`float-dock.ts` 均无通配 `postMessage`。
- `plugins/plugins/omnimux-browser/extension/tests/twitter-copilot-interactive.spec.ts` :: `renders clean label without emoji and triggers fill`
  - 原断言：渲染孤儿组件 `DomFillButton` 并断言 `data-label="填入页面"`。
  - 必须改的理由：`DomFillButton.tsx` 零生产引用已按 `#1347` 移除。
  - 新期望证据：同文件 `MediaSnifferBar`、`PresetChips` 与主题样式断言全部保持不变并通过。
- `plugins/plugins/omnimux-browser/extension/tests/e2e/instance-presets.e2e.spec.ts` :: `DshInstanceSelector 复用同一发现逻辑：动态列表、Dev 徽章、离线禁用`
  - 原断言：渲染孤儿组件 `DshInstanceSelector` 验证实例发现逻辑。
  - 必须改的理由：`DshInstanceSelector.tsx` 已被 `WorkspaceSelector.tsx` 取代且零生产引用，本次按 `#1347` 移除。
  - 新期望证据：同文件针对现网 `WorkspaceSelector` 的全部 E2E 用例保持不变并通过。
- `plugins/plugins/omnimux-browser/extension/tests/e2e/instance-status-sync.e2e.spec.ts` :: `DshInstanceSelector: bridgeConnected 连通时下拉行同步保持在线`
  - 原断言：渲染孤儿组件 `DshInstanceSelector` 验证连通态绿灯。
  - 必须改的理由：`DshInstanceSelector.tsx` 已被 `WorkspaceSelector.tsx` 取代且零生产引用，本次按 `#1347` 移除。
  - 新期望证据：同文件 `WorkspaceSelector: bridgeConnected 连通时下拉行自动保持在线，不显示未开放` 完整保留并通过。
- `plugins/plugins/omnimux-browser/extension/tests/pairing-guidance.spec.ts` :: `stops promising a password-free local connection in either locale`
  - 原断言：包含对 `strings.ts` 中已删除 `tokenPlaceholder` 键的正向字面量断言。
  - 必须改的理由：`settings.tokenPlaceholder` 与 `settings.tokenHelp` 在生产界面零引用，本次按 `#1347` 移除。
  - 新期望证据：同用例继续保留 `server.ts`、`background/index.ts`、`App.tsx` 及 `strings.ts` 负向免密承诺检查。
- `plugins/plugins/omnimux-browser/extension/tests/i18n.spec.ts` :: `provides localized panel and prompt copy in both languages`
  - 原断言：包含对已删除 `PANEL_COPY.en.app.overviewPage`、`PANEL_COPY.en.app.overviewPrompt` 与 `PANEL_COPY.zh.app.overviewPage` 的断言。
  - 必须改的理由：`app.overviewPage` 与 `app.overviewPrompt` 在生产界面零引用，本次按 `#1347` 移除。
  - 新期望证据：同用例其余中英文 `newSession`、`allowOnce`、`unrestrictedBrowserAccess` 断言完整保留并通过。
