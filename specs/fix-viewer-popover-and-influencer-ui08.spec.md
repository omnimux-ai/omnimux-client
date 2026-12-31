# 修复内嵌媒体查看器提示词预览弹窗透底与虚拟角色工坊 UI08 页头告警（#1736）

- **关联工单**：#1736
- **服务目标**：G3（跨插件桌面界面设计系统统一、浮层不透底且双语文案无缺陷）
- **改动范围**：
  - `plugins/plugins/omnimux-viewer/src/media-viewer/prompt-library-styles.js`
  - `plugins/plugins/omnimux-influencer/src/client/styles.js`
  - `plugins/plugins/omnimux-influencer/src/client/InfluencerStage.jsx`
  - `plugins/plugins/omnimux-viewer/src/media-viewer/prompt-library-modal-opacity.e2e.test.js`（新增，注册至 `plugins/plugins/omnimux-viewer/scripts/run-tests.mjs`）
  - `plugins/plugins/omnimux-influencer/src/client/embed-stage.test.js`（强化）
  - `GOALS.md`

## 假设

1. 在 `omnimux-viewer` 中，`@` 联想浮层已随 `#1730` 修复，目前 `guard-no-transparent-popover` 仅剩 1 处阻断违规：提示词库预览弹窗 `.omx-pl-modal-dialog`（`prompt-library-styles.js:374`）裸用了 `--dsw-specific-menu`。在非 macOS 宿主环境（无 `html[data-platform="darwin"]` 覆写）下该变量退化为 `0.64`/`0.7` 半透明底色，导致 L2 模态弹窗背景透底。将其改为 `var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base))` 后，亮/暗主题均严格不透明。
2. 在 `omnimux-influencer` 中，`InfluencerStage.jsx:396` 渲染的 `.omx-stage-sticky.omnimux-influencer-stage-header` 始终是空节点（原样式含 `:empty { display: none; }`），仅用于满足一级页滚动契约检查 `verify-stage-scroll-contract.mjs` 对 `.omx-stage-sticky` 的引用要求；该私有类名触发了全仓最后 2 处 `UI08` 告警。删除这两条私有规则并在 JSX 上用 `hidden: true` 隐藏空占位节点（不改标准 `.omx-stage-sticky` 与 `.omx-stage-scroll` 声明、不硬塞 `PageHeader` 挤压云端 `WebContentsView`），即可在零视觉退化且满足滚动契约的前提下将 `UI08` 告警清零。

## 证伪方式

1. **静态门禁证伪**：在修改后运行 `corepack pnpm --dir plugins run guard:popover`、`corepack pnpm --dir plugins run test:ui`、`corepack pnpm --dir plugins run verify:dsw-tokens` 与 `corepack pnpm --dir plugins run verify:stage-scroll`，任一出现违规、阻断或 `UI08` 告警即证伪。
2. **真实 Chromium 视觉与计算样式证伪**：在注入非 darwin 半透明 `--dsw-specific-menu`（暗色 `0.64`、亮色 `0.7`）的真实 Chromium 中挂载 `PromptPreviewModal` 与 `InfluencerStage`，覆盖暗色 `1280x800`、亮色 `1280x800` 与窄屏 `390x844`：
   - 若 `.omx-pl-modal-dialog` 的计算 `backgroundColor` alpha 不等于 `1`、`backdropFilter` 不等于 `none` 或存在横向溢出，则证伪。
   - 若 `InfluencerStage` 的 `.omx-stage-sticky` 占位高度不为 `0`、仍带 `.omnimux-influencer-stage-header` 或存在横向溢出，则证伪。
3. **双向回归证伪**：分别撤回两处核心修复后重跑对应新增/强化测试，必须因真实业务断言失败而非语法/导入错误；恢复后同一命令必须全绿。

## 开源对标与方案决策

L1 豁免：本次属既有设计系统硬门禁（`DESIGN.md` §4.2 L2 浮层不透底、§8.2 页头规范、`P1` 与 `P2`）与已登记目标 `G3` 的单点缺陷清理，无新增外部依赖、无架构重构或公共接口变更，免外部开源对标调研。

## 回归验证

### 提示词库分栏预览弹窗非 darwin 透底

- 输入范围：提示词库 `PromptPreviewModal` 在非 darwin 宿主令牌（`html` 无 `data-platform="darwin"`，暗色 `--dsw-specific-menu: rgba(48, 49, 54, 0.64)`，亮色 `--dsw-specific-menu: rgba(252, 253, 254, 0.7)`）下以暗色 `1280x800`、亮色 `1280x800` 与窄屏 `390x844` 渲染。
- 性质：`.omx-pl-modal-dialog` 规则不裸用 `--dsw-specific-menu` 或 `--dsw-menu-surface-fill`，计算后 `backgroundColor` alpha 严格等于 `1`（暗色 `rgb(44, 44, 46)`，亮色 `rgb(245, 247, 250)`），`backdropFilter` 等于 `none`，且无横向溢出。
- 属性用例：`plugins/plugins/omnimux-viewer/src/media-viewer/prompt-library-modal-opacity.e2e.test.js`
- 撤回后失败：仅撤回 `prompt-library-styles.js:374` 至 `var(--dsw-specific-menu, var(--dsw-alias-bg-layer-2))` 并运行 `node --test plugins/plugins/omnimux-viewer/src/media-viewer/prompt-library-modal-opacity.e2e.test.js`，退出码 1，`0/2` 通过：静态断言失败（`.omx-pl-modal-dialog 严禁裸用 --dsw-specific-menu`），Chromium E2E 断言失败（`dark-1280x800: 背景必须完全不透明，实际 rgba(48, 49, 54, 0.64)`）。
- 恢复后通过：恢复修复并重跑同一命令，退出码 0，`2/2` 通过（用例已注册至 `plugins/plugins/omnimux-viewer/scripts/run-tests.mjs` 的 `requiredBrowserRegressions`）；全仓兄弟路径扫描 `guard-no-transparent-popover.mjs`（2713 个源文件）返回 0 阻断。

### 虚拟角色工坊空占位私有页头触发 UI08 告警

- 输入范围：`omnimux-influencer` 客户端样式表 `src/client/styles.js`、舞台组件 `src/client/InfluencerStage.jsx` 及渲染出的 `.omx-stage-sticky` 锚点节点（浏览器降级态，覆盖暗色 `1280x800`、亮色 `1280x800` 与窄屏 `390x844`）。
- 性质：样式与组件零 `UI08` 告警、不包含 `.omnimux-influencer-stage-header`，渲染出的 `.omx-stage-sticky` 节点保持 `hidden === true`、零子节点且占位高度为 0，同时通过 `verify-stage-scroll-contract.mjs` 一级页滚动契约检查。
- 属性用例：`plugins/plugins/omnimux-influencer/src/client/embed-stage.test.js`
- 撤回后失败：仅撤回 `src/client/styles.js` 与 `src/client/InfluencerStage.jsx` 中的页头清理并运行 `corepack pnpm --filter omnimux-influencer test`，退出码 1，`9/10` 通过，`renders browser fallback without middle dots when running outside Electron and preserves canonical styles` 断言失败（`must not define private stage header class`）。
- 恢复后通过：恢复修复并重跑同一命令，退出码 0，`10/10` 通过；`scan-ui-gates.mjs` 扫描 749 个视图源文件返回 0 阻断、0 告警，`verify-stage-scroll-contract.mjs` 7/7 合规。
