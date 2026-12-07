# 修复素材工作台精选卡片选中后未添加到输入框附件区（Issue #744）

## 1. 背景与现象

在右侧「素材工作台（`AssetHubPanel`）」的「精选（`featured`）」页签点击精选卡片（如「手机与网页交互实机演示」「巨型商品撞屏与荒诞追逐」）后，卡片虽然呈现勾选态且输入框文本区写入了预设提示词，但**输入框顶部附件区（`AttachmentTray`）没有任何选中卡片的缩略图条目**，也未向会话附着模板 ID、预览封面/视频与预设说明上下文。

## 2. 根因分析

1. **主根因：`adaptCardToAttachmentPayload()` 对 `featured` 返回 `null`**：
   - [`plugins/plugins/omnimux/src/client/workbench/asset-hub-data.js`](plugins/plugins/omnimux/src/client/workbench/asset-hub-data.js) 将 `featured` 视为纯文本卡片并返回 `null`，导致 [`AssetHubPanel.jsx`](plugins/plugins/omnimux-assets/src/asset-hub/AssetHubPanel.jsx) 仅派发文本事件 `LIBRARY_STAGE_PROMPT_EVENT`，从未调用 `attachmentStore.addAttachment()`，输入框顶部 `AttachmentTray` 无任何缩略图显示，`attachedContextText` 也没有模板元信息。
2. **双向撤销、高亮与技能胶囊同步缺口**：
   - `AssetHubPanel.jsx` 此前仅把 `featured` 的选中态绑定到文本匹配而非真实的 `AttachmentStore` 成员关系，添加附件时未广播 `omnimux:attachments:reveal`，再点击已选附件型卡片也不会移除附件并撤回提示词；切换到 `Skills` 时未同步点亮/关闭底部「技能」胶囊（`requestSkillAttach` / `publishActiveSkill`）。
3. **同类兄弟路径**：
   - [`plugins/plugins/omnimux/src/client/composer-add/controller.js`](plugins/plugins/omnimux/src/client/composer-add/controller.js) 的 `pickCard()` 同样将 `featured` 当作 `promptOnly: true`；[`ExploreTemplatesSection.jsx`](plugins/plugins/omnimux-inspiration/src/explore/templates/ExploreTemplatesSection.jsx) 曾为非应用模板单独维护了一份重复映射。

## 3. 设计方案

1. **统一 `adaptCardToAttachmentPayload()` 映射**：
   - 保持 `skills` 严格返回 `null`；对 `featured`（含 `FEATURED_APPS_LIST` 应用卡与创意模板卡）返回标准 `AttachmentPayload`（`sourcePlugin: 'omnimux'`、`kind: 'inspiration'`、`extension: 'TPL'`、`relativePath: materials/templates/<id>.tpl`、`previewUrl` 封面图、`duration` 视频角标，及完整 `metadata.agentContext`）。
2. **统一 `AssetHubPanel` 附件型与技能型双通道行为**：
   - 附件型（`featured` / `assets` / `inspiration` / `products` / `trending`）以 `AttachmentStore` 为选中态真源，加入时派发 `omnimux:attachments:reveal` 与追加提示词；再点卡片或点击托盘内 `×` 均可实时取消卡片勾选态，并遵循 8 项容量上限拦截。
   - 技能型（`skills`）不进入物理附件托盘，写入/撤销提示词时经 `library-stage-model.js` 公开导出同步 `requestSkillAttach` / `publishActiveSkill`。
3. **收敛兄弟入口**：`controller.js` `pickCard('featured')` 改为走 `confirmDirect(..., adaptCardToAttachmentPayload)`；`ExploreTemplatesSection.jsx` 收敛复用同一适配器。

## 回归验证

### 精选卡片附件载荷契约与加号选择器路径

- 输入范围：`fast-check`（seed `744`，50 组随机生成的应用卡/创意模板卡与 `skills` 卡），以及真实 `createComposerAddController.pickCard()` 在精选与技能分支下的集成调用。
- 性质：任意 `featured` 卡片经 `adaptCardToAttachmentPayload()` 必返回合法 `omnimux` / `inspiration` / `TPL` 附件载荷、写入 `AttachmentStore` 后 `isMediaAttachment` 恒为 `true`，且 `pickCard('featured')` 必增加 1 项附件并回调 `onPrompt`；`skills` 卡片保持返回 `null` 与 `{ added: 0, promptOnly: true }`。
- 属性用例：`plugins/plugins/omnimux/src/client/workbench/featured-attachment.test.js`
- 撤回后失败：撤回 `asset-hub-data.js`、`controller.js` 与 `AssetHubPanel.jsx` 核心修复后执行 `node --test plugins/plugins/omnimux/src/client/workbench/featured-attachment.test.js`，2 项全部失败（pass 0, fail 2）：`adaptCardToAttachmentPayload` 在首个随机反例（`isTemplate: false, slug: "0一"`）处返回 `null` 触发 `featured 卡片必须产出 AttachmentPayload` 失败；`pickCard` 用例断言 `store.getSnapshot('sess-pick').length === 1` 失败（`0 !== 1`）。
- 恢复后通过：恢复核心修复后同一命令 2 项全部通过（pass 2, fail 0, exit 0）。

### 精选、Skills 与资产库接入真实 AttachmentTray 的端到端链路

- 输入范围：真实 esbuild 打包的 `AssetHubPanel`、`AttachmentTray`（含 `dsh-ui-kit`）、`AttachmentSubmitBridge` 与 `SessionGuide`，覆盖 `FEATURED_APPS_LIST[0..1]` 精选应用卡、创意模板卡、`Skills` 与 `资产库` 兄弟路径、8 项附件上限拦截、空白会话与 `occurrences`/`claimed` 写保护。
- 性质：点击「精选」卡片必在真实 `[data-composer-card]` 内渲染 `.omx-att-card--media` 封面缩略图卡片并派发 `omnimux:attachments:reveal`、写入提示词、支持点托盘 `×` 与再点卡片双向取消同步；`Skills` 激活 `__omnimuxActiveSkill` 且不产生托盘附件；超出 8 项上限显式报错 `附件数量已达上限` 且不写入草稿或虚标勾选。
- 属性用例：`plugins/plugins/omnimux-assets/src/asset-hub/featured-card-click.e2e.test.js`
- 撤回后失败：撤回 `asset-hub-data.js`、`controller.js` 与 `AssetHubPanel.jsx` 核心修复后运行 `node --test plugins/plugins/omnimux-assets/src/asset-hub/featured-card-click.e2e.test.js plugins/plugins/omnimux-assets/src/asset-hub/asset-hub.test.js`，`featured-card-click.e2e.test.js` 3 项端到端全部失败（`revealEvents.length` / 附件数量断言 `0 !== 1`），`asset-hub.test.js` 中 `T09`（`Cannot read properties of null (reading 'sourcePlugin')`）与 `T10`（`0 !== 1`）失败。
- 恢复后通过：恢复核心修复后同一命令中 `featured-card-click.e2e.test.js` 3 项与 `asset-hub.test.js` 12 项（共 15 项）全部通过（pass 15, fail 0, exit 0）。
