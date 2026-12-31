# 清理虚拟角色工坊空占位私有页头 UI08 告警（#1736）

- **关联工单**：#1736
- **服务目标**：G3（跨插件桌面界面设计系统统一、浮层不透底且双语文案无缺陷）
- **去重说明**：工单 `#1736` 原本包含的 `omnimux-viewer` 提示词库预览弹窗 `.omx-pl-modal-dialog` 透底修复已由 `#1738`（提交 `f7851aa8d`，规格 `specs/fix-g3-transparent-popover.spec.md` 与单测 `plugins/plugins/omnimux-viewer/src/media-viewer/prompt-library-styles.test.js`）合入 `main`。本 PR 已合并最新 `origin/main` 并去重，仅保留尚未合入的 `omnimux-influencer` 2 处 `UI08` 告警清理与 `GOALS.md` 基线更新。
- **改动范围**：
  - `plugins/plugins/omnimux-influencer/src/client/styles.js`
  - `plugins/plugins/omnimux-influencer/src/client/InfluencerStage.jsx`
  - `plugins/plugins/omnimux-influencer/src/client/embed-stage.test.js`（强化）
  - `GOALS.md`
  - `docs/evidence/fix-viewer-popover-influencer-ui08-qa.json`

## 假设

在 `omnimux-influencer` 中，`InfluencerStage.jsx:396` 渲染的 `.omx-stage-sticky.omnimux-influencer-stage-header` 始终是空节点（原样式含 `:empty { display: none; }`），仅用于满足一级页滚动契约检查 `verify-stage-scroll-contract.mjs` 对 `.omx-stage-sticky` 的引用要求；该私有类名触发了全仓最后 2 处 `UI08` 告警。删除这两条私有规则并在 JSX 上用 `hidden: true` 隐藏空占位节点（不改标准 `.omx-stage-sticky` 与 `.omx-stage-scroll` 声明、不硬塞 `PageHeader` 挤压云端 `WebContentsView`），即可在零视觉退化且满足滚动契约的前提下将 `UI08` 告警清零。

## 证伪方式

1. **静态门禁证伪**：修改后运行 `corepack pnpm --dir plugins run test:ui`、`corepack pnpm --dir plugins run guard:popover`、`corepack pnpm --dir plugins run verify:dsw-tokens` 与 `corepack pnpm --dir plugins run verify:stage-scroll`，任一出现违规、阻断或 `UI08` 告警即证伪。
2. **真实浏览器视觉与计算样式证伪**：在真实 Chromium 中挂载 `InfluencerStage`，覆盖暗色 `1280x800`、亮色 `1280x800` 与窄屏 `390x844`。若 `.omx-stage-sticky` 占位高度不为 `0`、仍带 `.omnimux-influencer-stage-header` 或存在横向溢出，则证伪。
3. **双向回归证伪**：撤回 `styles.js` 与 `InfluencerStage.jsx` 的清理后重跑 `corepack pnpm --filter omnimux-influencer test`，必须因真实断言失败而非语法/导入错误；恢复后同一命令必须全绿。

## 开源对标与方案决策

L1 豁免：本次属既有设计系统硬门禁（`DESIGN.md` §8.2 页头规范、`P1` 与 `P2`）与已登记目标 `G3` 的单点告警清理，无新增外部依赖、无架构重构或公共接口变更，免外部开源对标调研。

## 回归验证

### 虚拟角色工坊空占位私有页头触发 UI08 告警

- 输入范围：`omnimux-influencer` 客户端样式表 `src/client/styles.js`、舞台组件 `src/client/InfluencerStage.jsx` 及渲染出的 `.omx-stage-sticky` 锚点节点（浏览器降级态，覆盖暗色 `1280x800`、亮色 `1280x800` 与窄屏 `390x844`）。
- 性质：样式与组件零 `UI08` 告警、不包含 `.omnimux-influencer-stage-header`，渲染出的 `.omx-stage-sticky` 节点保持 `hidden === true`、零子节点且占位高度为 0，同时通过 `verify-stage-scroll-contract.mjs` 一级页滚动契约检查。
- 属性用例：`plugins/plugins/omnimux-influencer/src/client/embed-stage.test.js`
- 撤回后失败：仅撤回 `src/client/styles.js` 与 `src/client/InfluencerStage.jsx` 中的页头清理并运行 `corepack pnpm --filter omnimux-influencer test`，退出码 1，`9/10` 通过，`renders browser fallback without middle dots when running outside Electron and preserves canonical styles` 断言失败（`must not define private stage header class`）。
- 恢复后通过：恢复修复并重跑同一命令，退出码 0，`10/10` 通过；合并 `origin/main`（`e30d6d0df`）后 `scan-ui-gates.mjs` 扫描 749 个视图源文件返回 0 阻断、0 告警，`guard-no-transparent-popover.mjs` 扫描 2714 个源文件返回 0 阻断，`verify-stage-scroll-contract.mjs` 7/7 合规。
