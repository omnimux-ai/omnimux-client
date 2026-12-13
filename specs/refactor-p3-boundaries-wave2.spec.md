# Refactor Spec: Phase 3 Batch 3.1b — `window.__omnimuxWorkbench` 全屏接缝与 6 组零耦合共享叶模块抽入 `@omnimux/client-shared`

Part of #875

## 1. 背景与目标

1. 扩展 `window.__omnimuxWorkbench` 公开接缝（`isRightSidebarFullscreen`、`enterRightSidebarFullscreen`、`exitRightSidebarFullscreen`）并更新 `plugins/docs/contracts/client-window-seams.md`，解除 `omnimux-assets/src/asset-hub/AssetHubPanel.jsx` 对 `omnimux/src/client/workbench/{host-fullscreen,host-adapter}.js` 的私有导入，同时补齐对应单元契约测试 `workbench-fullscreen-seam.test.js`。
2. 将 6 组零反向耦合的共享客户端叶模块下沉至私有工作区包 `@omnimux/client-shared`（`plugins/packages/client-shared`），同步升级 `plugins/scripts/live-stage-contracts.mjs` 识别 `@omnimux/client-shared/*` 本仓构建期源码子路径，消除 `omnimux-assets`（18 → 3）与 `omnimux-inspiration`（48 → 35）合计 28 处跨插件私有导入：
   - `asset-hub-tabs`：Primary/Sub Tabs、Tab Icons 与 Catalog；
   - `asset-hub-store`：跨束资产中心导航状态单例（`__omnimuxAssetHubNavStore`，并由该模块权威声明 `ASSET_HUB_TAB_ID`）；
   - `skill-event` & `library-prompt`：Active Skill 跨插件事件契约与库提示词辅助（含 `promptForCard`）；
   - `focus-editor` & `attachments-store`：编辑器聚焦辅助与跨束会话附件状态单例（`__omnimuxAttachments`，含 `normalizeAttachmentPreviewUrl`）；
   - `picker-cards`：`Product` / `Asset` / `Inspiration` 卡片组件与缩略图解析纯函数（`resolveThumbnails`），同时将 `ProductPickerCard.jsx` 中 3 处未定义主题别名收敛为宿主标准 Token（`--dsw-alias-border-inverted`、`--dsw-alias-bg-mask-1`），使 `dsw-token-baseline.json` 由 390 降至 387（`@omnimux/client-shared` 与 `dsh-ui-kit` 均为 0）；
   - `split-modal-dialog`：分栏弹窗原语（直接复用 `dsh-ui-kit/picker-primitives` 的 `ModalCloseButton`）。
3. 完整迁移所有真实调用方、测试与 QA 脚本，删除 `omnimux` 侧 17 个已被替代的旧模块及重复测试副本，同步将 `plugins/scripts/plugin-boundaries-baseline.json` 从 67 处收紧至 39 处（剩余项归入下一波次 Batch 3.1c 治理）。

## 2. 验证与门禁计划

- `@omnimux/client-shared` 严格 `tsc --noEmit` 类型检查与 37 条单元/跨束单例测试全绿；
- `omnimux`、`omnimux-assets`（含 `asset-hub/*.e2e.test.js`）、`omnimux-inspiration`、`omnimux-market`、`omnimux-viewer`（`typecheck` + `test`）、`attach-to-conversation-reveal.e2e.test.mjs`、`test-env-bootstrap*` 与 `release-check.test.mjs` 全绿；
- `build:all`（15/15）、`bundle-lock.mjs`、`workspace-check.mjs --check`、`verify-plugin-boundaries.mjs`（39/39）、`verify-dsw-tokens.mjs`（387/387）、`verify-no-cycles.mjs`（0 循环）、`guard-no-transparent-popover.mjs`、`scan-ui-gates.mjs`、`verify-host-kit-bundles.mjs`、`verify-plugin-load.mjs`（15/15）、`verify-package-files.mjs`（15/15）、`verify-license-consistency.mjs`（15/15）、`verify-product-baseline.mjs`、`verify-dsh-declaration-range.mjs`、`verify-stage-contracts.mjs`、`verify-public-boundaries.mjs`、`verify-test-standard-declarations.mjs`（0 违规）、`auto-qa-gate.mjs --diff`、`release-check.mjs --allow-published` 与 `gitleaks` 全绿。

## 旧标准变更

- `plugins/plugins/omnimux/src/client/shared/asset-hub-tabs/shared-tabs.test.js` :: `T01: 六大主库一级 Tab 白名单严格锁定（顺序与字段 100% 对齐 Spec 5.1）`
- `plugins/plugins/omnimux/src/client/shared/asset-hub-tabs/shared-tabs.test.js` :: `T02: 六大主库二级细分分类首项严格且唯一为「全部」，绝无任何叠词（Spec 5.2）`
- `plugins/plugins/omnimux/src/client/shared/asset-hub-tabs/shared-tabs.test.js` :: `T03: 辅助函数与 I18N 字典完整性校验`
- `plugins/plugins/omnimux/src/client/shared/asset-hub-tabs/shared-tabs.test.js` :: `T04: resolveCloudCategory 将二级分类正确映射为云端真实枚举`
- `plugins/plugins/omnimux/src/client/attachments/store.test.ts` :: `*`
- `plugins/plugins/omnimux/src/client/attachments/store.test.ts` :: `inferExtension: 正确提取全大写格式扩展名`
- `plugins/plugins/omnimux/src/client/attachments/store.test.ts` :: `AttachmentStore: 基础增删与多会话隔离`
- `plugins/plugins/omnimux/src/client/attachments/store.test.ts` :: `AttachmentStore: 单会话上限约束 (MAX_ATTACHMENTS_PER_SESSION = 20)`
- `plugins/plugins/omnimux/src/client/attachments/store.test.ts` :: `AttachmentStore: Stage 无 sessionId 落入 default，claimPendingAttachments 认领到目标会话并通知`
- `plugins/plugins/omnimux/src/client/attachments/store.test.ts` :: `AttachmentStore: setActiveSessionId 自动触发 claimPendingAttachments`
- `plugins/plugins/omnimux/src/client/attachments/store.test.ts` :: `AttachmentStore: claimPendingAttachments 指纹去重，不重复迁入已有附件`
- `plugins/plugins/omnimux/src/client/attachments/store.test.ts` :: `AttachmentStore: claimPendingAttachments 遵守单会话容量上限`
- `plugins/plugins/omnimux/src/client/attachments/store.test.ts` :: `AttachmentStore: addAttachment 空 sessionId 在无活跃会话时落入 default`
- `plugins/plugins/omnimux/src/client/attachments/store.test.ts` :: `AttachmentStore: addAttachment 运行时门禁拦截 [object Object] 与自动自愈商品对象`
- `plugins/plugins/omnimux/src/client/attachments/store.globalEvents.test.ts` :: `*`
- `plugins/plugins/omnimux/src/client/attachments/store.globalEvents.test.ts` :: `installGlobalEvents 幂等：重复安装只保留一套监听`
- `plugins/plugins/omnimux/src/client/attachments/store.globalEvents.test.ts` :: `重复安装后同一事件只入桶一次`
- `plugins/plugins/omnimux/src/client/attachments/store.globalEvents.test.ts` :: `先安装方撤销后仍可重新安装并在新桶内生效`
- `plugins/plugins/omnimux/src/client/composer-add/skill-event.test.ts` :: `publishActiveSkill：写入持久值并广播技能变更`
- `plugins/plugins/omnimux/src/client/composer-add/skill-event.test.ts` :: `publishActiveSkill：传 null 表示移除技能，订阅方收到 null`
- `plugins/plugins/omnimux/src/client/composer-add/skill-event.test.ts` :: `publishActiveSkill：取分类时 category 优先，其次取 categories 首项`
- `plugins/plugins/omnimux/src/client/composer-add/skill-event.test.ts` :: `subscribeSkillChanged：返回的取消函数能摘掉监听`
- `plugins/plugins/omnimux/src/client/composer-add/skill-event.test.ts` :: `无宿主环境时读写与订阅都是安全的空操作`
- `plugins/plugins/omnimux/src/client/composer-add/skill-event.test.ts` :: `resolveSkillFromEvent：不认识的载荷一律回落 null`
- `plugins/plugins/omnimux/src/client/composer-add/skill-event.test.ts` :: `dispatchSkillChanged：广播失败不影响已写入的激活态`
- `plugins/plugins/omnimux/src/client/composer-add/skill-event.test.ts` :: `publishActiveSkill：origin 透传到 detail 与持久值`
- `plugins/plugins/omnimux/src/client/composer-add/skill-event.test.ts` :: `ActiveSkillIdentity：custom/shortcut origin 原样保留`
- `plugins/plugins/omnimux/src/client/components/product-picker/ProductPicker.test.js` :: `ProductPicker: 列表首位创建产品 + 链接弹窗回流契约`

原断言与变更说明：
1. `shared-tabs.test.js`（4 条）、`store.test.ts` + `store.globalEvents.test.ts`（12 条，合并为 `attachments-store.test.mjs` 并增补 `normalizeAttachmentPreviewUrl` 与跨束单例校验）以及 `skill-event.test.ts`（9 条）的全部测试逻辑与断言已随源码所有权等量迁入 `plugins/packages/client-shared/test/` 执行，并删除 `plugins/plugins/omnimux/` 侧重复测试副本；全部原业务语义与约束断言等价保留。
2. `store.test.ts` 与 `store.globalEvents.test.ts` 原文件为 JS AST 门禁不可解析的 TypeScript 测试基线，按门禁规范补列文件级 `:: *` 声明；`ProductPicker.test.js` 仅因 `ProductPickerCard.jsx` 迁入 `plugins/packages/client-shared/src/picker-cards/ProductPickerCard.jsx` 而更新 `readFileSync` 读取路径，对 `omx-product-pick-card--add` 类名与创建卡/链接回流契约断言保持不变。
