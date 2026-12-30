# Single-slot file preview tab with explicit pin

Tracking issue: #1578

## 假设

- 用户在对话中连续点击工作区文件、图片、视频链接或通过宿主打开文档时，右侧栏默认只维护一个可替换的「预览槽」标签（斜体标题提示），避免多个临时预览标签堆积占用渲染资源与标签栏空间。
- 当用户明确表示要保留某份预览（点击头部「固定标签」、右键菜单「固定此标签」、双击标签条、打开编辑或产生编辑/保存、或将标签拖为浮窗）时，该标签自动固定且不再被后续单开预览替换；新打开的预览继续使用新的单预览槽。
- 首次挂载/恢复会话时既有的多个文档标签以及批量同时打开（一次新增 > 1 个标签）不会被自动关闭，防止误关用户历史上下文。

## 证伪方式

- 在单测与端到端测试中验证：未固定时连续打开文件 A → 文件 B 会复用/替换 A（单槽保持 1 个预览标签）；固定 A 后打开 B 保留 A 并以 B 作为新预览槽，再打开 C 保留 A 并替换 B。
- 验证工作区相对链接点击优先走宿主原生 `sidebarRight.openResource(address, { replaceTab })`，在已固定或浮窗状态下不传 `replaceTab`。
- 验证 `localStorage` 按会话持久化固定集合，关闭标签后自动清理，多会话间严格隔离；验证 `omnimux-viewer` 头部按钮、右键菜单（仅限 `kind === 'text'` 且调用 `dismiss()`）、编辑器打开与修改/保存自动固定、以及浮窗自动固定。
- 验证亮/暗双主题、窄屏 360px 和打开态右键菜单无截断且全部样式只消费 `--dsw-alias-*` 语义 Token。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：ux-paradigm
- 决策边界：在 `plugins/plugins/omnimux` 与 `plugins/plugins/omnimux-viewer` 协作实现右侧栏文档预览单槽复用与显式固定契约，不改动只读子模块 `app/deepseek-harness/`，且兼容所有既有 `text` 文档预览与编辑器渲染器。

### 对标 1：VS Code Preview Editor Mode

- 来源：`microsoft/vscode` 官方文档（`workbench.editor.enablePreview`）
- 固定版本：核查日期 2026-12-30（VS Code 现行稳定版规范）
- 证据引用：单击打开进入斜体标题的单一 preview slot，再次单击其他文件原地替换；双击标签页、右键 Keep Open 或发生编辑时自动转为 pinned tab，不再被后续预览覆盖。
- 证据等级：official-doc
- 许可证核验：仅参考公开交互范式，未复制代码或资产
- 借鉴点：使用斜体标签标题作为轻量化预览槽视觉暗示，同时提供「固定标签」显式操作与「编辑/双击自动固定」无感升级。
- 不采用及原因：不新增复杂的全局设置开关面板，保持默认单槽且一键可固定，避免额外认知负担。
- 反面样本或已知限制：若对已恢复的多个历史标签或批量打开执行替换会误关用户工作现场，因此首帧种子阶段与 `added.length > 1` 必须豁免关闭。

### 对标 2：DSH `ui-sidebar-right` `openResource(..., { replaceTab })` 与扩展槽位

- 来源：仓内只读上游子模块 `app/deepseek-harness/packages/client/ui-sidebar-right`
- 固定版本：`app/deepseek-harness` 当前 `PROVENANCE.json` 固定提交
- 证据引用：`service.ts:166-176`（`openResource(address, { replaceTab })` 原子替换并关闭旧标签）、`TabMenuContent.tsx:10-18`（`sidebar.right.tab.menu.item` 接收 `{ tab, dismiss }`）、`TextPreview.tsx:271`（`sidebar.right.tab.document.actions`）。
- 证据等级：source-read
- 许可证核验：仓内已固定依赖上游包，未复制代码或资产
- 借鉴点：相对链接点击直接走宿主 `replaceTab` 原地替换，其余打开路径由 `openTabs` 差异对账补齐，避免侵入上游实现。
- 不采用及原因：不直接修改上游 `ui-sidebar-right` 源码或强改文档标签 `keepMounted` 语义。
- 反面样本或已知限制：`sidebar.right.tab.document.actions` 不直接下发 `tabId`，需通过 DOM 祖先 `[data-dockkit-content]` / `[data-sidebar-right-tab]` 解析并回退到当前活跃文档标签。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（强制把文档标签注册改为 `single: true`） | 改动最少，无须管理固定状态 | 无法对比两份文件、无法把参考文件固定或拖成浮窗常驻 | 用户打开文件 A 编辑后再点开参考文件 B 会直接丢失并关闭 A | 放弃 |
| 方案 B（默认单预览槽 + 显式固定 + 编辑/双击/浮窗自动固定） | 日常浏览保持单页轻量，需要对比或编辑时无缝固定保留，与 VS Code 交互直觉一致 | 需协调 `omnimux` 工作台槽位管理器与 `omnimux-viewer` 头部/菜单/编辑器入口 | 会话恢复多标签与批量打开场景须豁免自动关闭；浮窗与关闭标签须及时更新固定集合避免内存残余 | 采用 |

### 证伪条件与最小验证

- 推翻条件：未固定预览槽出现误关历史恢复标签、误关已固定/浮窗标签、或在编辑过程中被后续点击替换。
- 最小实验：先通过 `preview-slot.test.js`、`workspace-link-intercept.test.js` 和 `omnimux-viewer` 固定/菜单/编辑自动固定单测，再完成亮/暗双主题、360px 窄屏与右键菜单浏览器实看校验及 `preview-slot.e2e.test.js` 全链路断言。
- 原创与许可证声明：本规格与全部改动为原创实现，未复制第三方代码或视觉资产。
