# 资产库「公共」素材卡片支持收藏到本地与定位跳转

- **所属包**：`plugins/plugins/omnimux-assets`
- **关联目标**：将「公共」页签素材卡片现有的下载型「保存到本地」交互升级为完整的「收藏到本地」闭环体验（星标状态、持久同步、可点击「查看」顶部提示条及本地分类滚动高亮定位），并修复公共目录中超长/含斜杠命名入库阻塞。

## 问题与现状

1. 公共页签卡片（`CloudAssetCard`）与放大预览弹窗（`AssetPreviewModal`）当前按钮文案为「保存到本地」、卡片图标为下载箭头（`IconDownloadOutline16`），已保存状态仅存于单次前端挂载内存，切出或刷新页面即丢失。
2. `POST /omnimux/assets/cloud/save` 落盘后仅弹出一条位于 `.omx-stage-sticky` 内部且 `pointer-events: none` 的静态 `<p>` 文案，背景使用了宿主未定义的 `--dsw-alias-bg-elevated`，2.4 秒即自动消失，未展示落地本地分类名，也不支持点击跳转定位。
3. 公共目录 `cloud-catalog/index.json`（6,375 条）中有 93 条名称超过 40 字、137 条名称包含 `/` 字符，调用 `cloud.saveToLocal` 时会因 `library.js` 的 `normalizeName` 校验报错（HTTP 400 `name-invalid`）。
4. `http-routes.js` 的 `cloudSaveRoute` 在首次落盘后未触发 `onAssetChanged('create', asset)` 事件广播，且单行流 `.omnimux-assets-cloud-row-cards` 缺少 `:focus-within` 键盘可达规则。

## 确认范围与设计边界

1. **分类映射**：沿用现有本地 6 分类体系（`character`→角色、`scene`→场景、`prop`→道具、`style`→风格包，`material` 与 `audio`→自定义），不修改画布、`omnimux` 选择器或 Agent 工具枚举。
2. **卡片动作簇**：升级公共卡片右上角左侧按钮为「收藏到本地」（`StarIcon` 空心/实心双态），保持「收藏到本地 + 加入对话」双按钮布局；已收藏或保存中状态常驻可见，与本地库 `source === 'cloud:<id>'` 记录双向持久同步；509 条官方纯试听音色（`purpose === 'official-voice-preview'`）维持禁收藏与 `403 voice-preview-only` 守卫。
3. **点击「查看」落点**：关闭预览弹窗并隐藏 Toast，切至「本地 → 对应分类」、清空搜索词并退出旧钻取目录，立即渲染该素材（网格或列表视图），滚动至视口居中并施加 2.4 秒高亮轮廓。
4. **顶部可点击 Toast**：固定浮层（`z-index: 100005`）消费宿主白名单 Token `--dsw-alias-bg-layer-2`，展示本地目标分类名、可点击「查看」按钮与关闭按钮，4.5 秒自动消失且悬停/聚焦暂停倒计时；失败分支不泄露后端诊断细节。

## 假设

1. 在 `cloud-catalog.js` 未传自定义名称时复用 `sanitizePromotedAssetName` 并在同名碰撞时按 `NAME_MAX` 截断主干，可使公共目录中所有超长或含斜杠名称正常落盘入库而不破坏 `source: 'cloud:<id>'` 去重语义。
2. 将 `feed.assets` 的 `cloud:` 来源索引与 `createCloudSaveFlight().syncSaved()` 对齐并暴露 `upsertAsset`，可同时实现页面重开后星标持久回显、本地删除后自动恢复可收藏，以及点击「查看」时零延迟定位本地卡片与列表行。
3. 将顶部提示条升级为独立交互式 Toast 并仅使用 `dsw-token-allowlist.json` 白名单 Token（禁用未定义变量与毛玻璃透明底），可在亮/暗双主题、窄屏及预览弹窗打开态下稳定可见可点并通过所有仓内门禁。

## 证伪方式

1. **后端命名回归与路由双向证伪**：在 `src/cloud-catalog.test.js` 与 `src/http-routes.test.js` 中对超 40 字及含 `/` 的公共素材与 `POST /omnimux/assets/cloud/save` 事件广播做回归断言；临时撤销 `sanitizePromotedAssetName` 调用后新增用例必须红（报 `name-invalid`），恢复后全绿。
2. **客户端行为与 E2E 闭环验证**：运行 `corepack pnpm --dir plugins run build:all` 与 `corepack pnpm --filter omnimux-assets test`（含新增真实 `esbuild` + JSDOM 组件端到端行为测试），覆盖初始回显、收藏入库、悬停暂停 Toast、点击「查看」切分类并滚动高亮（网格与列表视图）、预览弹窗联动、失败重试及本地删除复原。
3. **静检门禁与真实浏览器实测**：通过 `verify:stages`、`verify-anti-slop`、`guard-no-transparent-popover`、`verify-dsw-tokens` 与 `workspace-check --check`；并在工作树真实浏览器运行态核验亮/暗双主题与 720px/1280px 视口全交互路径。

## 旧标准变更

以下既有测试因「保存到本地」升级为「收藏到本地」星标图标、持久状态同步与顶部可点击 Toast 而同步调整断言目标，未降低覆盖标准：

- `plugins/plugins/omnimux-assets/src/client/AssetPreviewModal.test.js` :: `offers 保存到本地 next to 加入对话 when the caller can save`
  - 原断言匹配旧图标 `CheckIcon`/`PlusIcon` 与旧测试标题，现已更名为 `offers 收藏到本地 next to 加入对话 when the caller can save` 并改为断言 `leadingIcon={<StarIcon size={14} filled={saved} />}`。
- `plugins/plugins/omnimux-assets/src/client/AssetPreviewModal.test.js` :: `localizes the save action in zh and en`
  - 原断言匹配旧文案「保存到本地 / 已保存 / Save to Library / Saved to Library」，现更新为对齐 UI 新文案「收藏到本地 / 已收藏 / Save to Local / Saved」。
- `plugins/plugins/omnimux-assets/src/client/CloudAssetsView.test.js` :: `renders the save plate left of the bubble and nothing else in that corner`
  - 原断言匹配下载图标 `IconDownloadOutline16`，现改为断言 `<StarIcon size={16} filled={saved} />` 与 `aria-pressed={saved ? 'true' : 'false'}`，保留双按钮顺序与上限约束。
- `plugins/plugins/omnimux-assets/src/client/CloudAssetsView.test.js` :: `adds the save control to the card without moving the request out of the controller`
  - 原断言匹配 `IconDownloadOutline16`，现改为匹配 `<StarIcon size={16} filled={saved} />`，其余网络与状态隔离负向断言全部保留。
- `plugins/plugins/omnimux-assets/src/client/CloudAssetsView.test.js` :: `keeps the retired save keys dead and the card save keys live`
  - 原断言匹配旧文案「保存到本地 / 已保存 / Save to Library / Saved to Library」，现更新为对齐新文案「收藏到本地 / 已收藏 / Save to Local / Saved」，退役 key 禁活断言保持不变。
- `plugins/plugins/omnimux-assets/src/client/CloudAssetsView.test.js` :: `points the shared save notice at a cloud-scoped key`
  - 原断言匹配单串 `setNotice` 与旧 `{name}` 模板，现改为验证 `{name}` + `{category}` 提示模板、`cloud.save.view` 文案及 `setToast` 通用错误出口，保持内部错误不进 DOM 的负向守卫。
- `plugins/plugins/omnimux-assets/src/client/CloudAssetsView.test.js` :: `swaps the glyph and the label when the row is saved`
  - 原断言检查 `CheckIcon`/`IconDownloadOutline16` 与 `dsh-ui-kit` 导入，现改查 `<StarIcon size={16} filled={saved} />`、`aria-pressed` 与 `./icons.jsx` 的 `StarIcon` 导入。
- `plugins/plugins/omnimux-assets/src/client/cloud-local-bridge.test.js` :: `keeps one save controller on the stage, shared by the modal and the cards`
  - 原正则仅匹配 `useCloudSave({ t })` 及直接 `.has(...)`，现同步允许阶段向控制器注入 `localAssets: feed.assets`、同步标记及可选链安全读取，保证单控制器不变量与真实持久化同步。
- `plugins/plugins/omnimux-assets/src/client/use-cloud-save.test.js` :: `reports every failure on the single sealed notice line and never marks the row saved`
  - 原正则检查 `setNotice(t('error.saveFailed'))`，现改为检查结构化 `setToast({ id: nextToastId(), kind: 'error', text: t('error.saveFailed'), asset: null })`，保留不泄露 `result.error` / `errText` 的负向约束。
