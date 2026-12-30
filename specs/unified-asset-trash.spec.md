# 创作页悬停删除与 OmniMux 统一本地垃圾箱

- **Issue**: #1600
- **Scope**:
  - 在画布左上角 `CanvasPageHeader` 创作页列表中支持鼠标悬停显示删除图标，弹窗确认后移入统一本地垃圾箱；删除当前页自动切到剩余第一页，项目仅剩最后 1 页时禁用删除（服务端同步拒绝 `cannot-delete-last-page`）。
  - 在中枢插件 `omnimux` 新增统一本地垃圾箱服务 `assetTrash`（存储于 `$DSH_HOME/omnimux/trash/`，含异步原子落盘索引、保留周期设置、受管文件暂存目录与跨插件还原器注册机制），支持默认 30 天自动清理、用户可在垃圾箱顶栏设置 `7 / 14 / 30 / 90` 天或 `永不自动清理`（`0`），支持启动与定时清理。
  - 在 `资产库 -> 本地` 末尾新增「垃圾箱」分类，支持按来源筛选、还原、单条彻底删除（弹窗确认）和一键清空（弹窗确认）。
  - 统一接入六类核心创作资产的默认删除进垃圾箱：创作页、本地资产、产品、本地灵感、项目与已发布 AI 应用（不含账号、设备与系统设置）。严禁修改、移动或删除受管存储目录之外的用户原始文件。
- **Out of Scope**: 不涵盖账号、设备、代理、系统设置或任务日志删除；不改变云端公共素材库内容；不引入跨插件私有源码直接导入；不改动用户原始桌面文件。

## 假设

1. 统一回收站由中枢插件 `omnimux` 提供 `assetTrash` seam，各垂直插件通过 `registerRestorer(kind, { restore, onPurge })` 注册本域还原与清理回调，避免垂直插件间产生私有源码依赖或循环引用。
2. 垃圾箱元数据与受管副本暂存于 `$DSH_HOME/omnimux/trash/`，所有索引与设置读写通过序列化异步写盘（临时文件加原子重命名）完成，避免宿主主线程同步文件 I/O 阻塞。
3. 暂存外部目录或文件前必须同时校验词法路径与 `realpath` 包含在调用方声明的受管根目录 `trustedRoot` 内，防止越界拷贝或软链逃逸。
4. 还原操作遵循 fail-closed 语义：如果对应域还原器缺失或还原失败，垃圾箱条目与暂存文件必须原地保留并返回可读错误，不得提前移除记录。
5. 删除当前创作页时，先在宿主将当前会话重绑定到剩余第一页，并清理其他会话对被删页的绑定使其自然回落项目默认页；只剩 1 个创作页时从 UI 到宿主和 Agent 工具统一禁止删除。

## 证伪方式

1. 若删除创作页、本地资产、产品、灵感、项目或已发布 AI 应用后未进入「资产库 -> 本地 -> 垃圾箱」，或用户原始桌面文件被删除，即证伪统一回收站设计。
2. 若在项目仅剩 1 页时 UI 仍可点击删除或服务端/工具未返回 `cannot-delete-last-page`，或删除当前页后画布停留在失效页未自动切换，即证伪创作页删除守卫。
3. 若修改自动清理周期后未重算既有条目的 `expiresAt`、未持久化到 `settings.json` 或启动/定时清理未能清除已过期条目，即证伪自动清理机制。
4. 若还原失败（如所属项目已不存在或还原器未注册）时垃圾箱条目仍被移除，或还原后受管媒体文件丢失，即证伪事务安全性。
5. 若跨插件调用出现私有源码导入、`verify:plugin-boundaries` 失败、或 `trash` 写路由缺少同源写守卫（`assertLocalWrite`），即证伪边界与安全设计。

## 验收清单

- [x] 交互式 HTML 演示 `ui-demo/unified-asset-trash-demo.html` 完成亮暗双主题与窄屏浏览器自检。
- [x] 中枢 `assetTrash` 服务与 HTTP 路由（列表、设置、新增、还原、单条彻底删除、清空、预览）完成异步原子落盘、路径包含校验、同源写守卫与单测覆盖。
- [x] `CanvasPageHeader` 支持悬停删除与弹窗确认，仅剩 1 页时禁用删除，删除当前页自动切到剩余第一页；`ProjectLibraryPage` 与 `workflow_page delete` 对齐同一语义并同步更新工具契约清单。
- [x] 本地资产、产品、本地灵感、项目与已发布 AI 应用删除默认进入统一垃圾箱，并支持完整还原与失败保留。
- [x] `资产库 -> 本地 -> 垃圾箱` 支持来源筛选、保留周期设置（7/14/30/90 天与永不自动清理）、还原、单条彻底删除、一键清空与实时事件刷新。
- [x] 相关单测、契约门禁、边界检查、Token 守卫、浮层防透底、`verify:decision-research`、`prepush:check` 及真实隔离浏览器端到端验收全部通过。

## 旧标准变更

- `plugins/plugins/omnimux/src/host/apply.test.js` :: `disables all gated capabilities when gate.enabled is false`
  - 原断言：精确匹配 `ctx.provide` 列表（不含 `assetTrash`）。
  - 变更原因：中枢插件新增统一本地垃圾箱服务 `assetTrash` seam 供各垂直插件注册还原器。
  - 新期望证据：新增 `assetTrash` 后 `store.test.js`、`http-routes.test.js` 与 `apply.test.js` 全部 seam 断言通过。
- `plugins/plugins/omnimux/src/host/apply.test.js` :: `fine-grained disables media, text models, and official tools via gate`
  - 原断言：精确匹配 `ctx.provide` 列表（不含 `assetTrash`）。
  - 变更原因：同上，统一垃圾箱不属于模型/媒体能力门控，默认提供。
  - 新期望证据：`apply.test.js` 该用例 seam 列表与实现一致。
- `plugins/plugins/omnimux/src/host/apply.test.js` :: `registers all 56 tools and every provided seam by default`
  - 原断言：精确匹配默认 `ctx.provide` 列表（不含 `assetTrash`）。
  - 变更原因：同上，默认注册 `assetTrash` seam。
  - 新期望证据：`plugins.registry.json` 与 `registry:verify` 全部 15 个插件一致。
- `plugins/plugins/omnimux/src/host/apply.test.js` :: `registers media, text, identity, attachments, and catalog seams in a stable order`
  - 原断言：精确匹配稳定注册顺序的 `ctx.provide` 列表（不含 `assetTrash`）。
  - 变更原因：同上，在稳定顺序中追加 `assetTrash`。
  - 新期望证据：`apply.test.js` 该用例与 `host/apply.js` 注册顺序一致。
- `plugins/plugins/omnimux/src/auth/http-routes.test.js` :: `apply mounts auth routes when webServer arrives through inject`
  - 原断言：精确匹配中枢 `webServer.register` 挂载的路由清单（不含 `prefix:/omnimux/trash`）。
  - 变更原因：中枢插件新增统一本地垃圾箱 HTTP 前缀路由 `/omnimux/trash`（无尾斜杠）。
  - 新期望证据：补齐 `prefix:/omnimux/trash` 后 `auth/http-routes.test.js`（12/12）与 `trash/http-routes.test.js` 全部通过。
- `plugins/plugins/omnimux-assets/src/client/ux-overhaul-assets.test.js` :: `removes fake import button, clears selection off local tab, and fixes batch ConfirmModal copy`
  - 原断言：源码正则要求 `sourceTab === 'local' ? (<AssetsViewToggle` 与 `sourceTab === 'local' ? <AssetsSelectionBar`。
  - 变更原因：在「资产库 -> 本地 -> 垃圾箱」视图下需隐藏视图切换与多选操作栏，因此条件扩展为 `sourceTab === 'local' && feed.filterType !== TRASH_FILTER_KEY`。
  - 新期望证据：`ux-overhaul-assets.test.js`（24/24）与 `TrashView.test.js` 通过。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectLibraryPage.apps.test.mjs` :: `确认删除：移除记录、关掉对应应用标签页、列表刷新`
  - 原断言：未对 `/omnimux/trash/items` 设桩，直接移除 `localStorage`。
  - 变更原因：已发布 AI 应用删除现改为先写入统一垃圾箱、成功后再移除本地清单。
  - 新期望证据：补充桩与「垃圾箱接口失败时：保留应用卡片与清单，不伪造删除成功」回归用例，`projectLibraryPage.apps.test.mjs` 全部通过。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：为六类跨插件核心创作资产建立统一本地垃圾箱持久化契约、中枢 seam (`assetTrash`)、HTTP API、定时自动清理调度与「资产库 -> 本地 -> 垃圾箱」界面，要求零用户原文件误删、还原失败不丢数据、保留周期可配置且不破坏插件边界。

### 对标 1：FreeDesktop Trash 规范与仓内既有 `omnimux-inspiration/src/trash.js`

- 来源：本仓 `plugins/plugins/omnimux-inspiration/src/trash.js` 与 `omnimux-assets/src/library.js`（参考 FreeDesktop Trash 目录语义）
- 固定版本：18b79d5bdec4c35ee41844777630f8ca8587cdfd
- 证据引用：`plugins/plugins/omnimux-inspiration/src/trash.js`（行 10-47，调用系统回收站且失败时直接 `unlinkSync`）、`plugins/plugins/omnimux-assets/src/library.js`（行 596-604 与 843-855，仅移走受管副本且无应用内还原索引）
- 证据等级：source-read
- 许可证核验：本仓自有代码（AGPL-3.0）；FreeDesktop Trash 仅参考目录与元数据隔离思路，未复制第三方代码
- 借鉴点：受管文件与回收元数据分离存放，删除时不碰受管目录外的用户原始文件，并为每个删除条目分配唯一 ID 避免同名覆盖。
- 不采用及原因：不把各插件删除条目直接丢进操作系统 `~/.Trash` 并抹除索引。系统回收站无法按创作域筛选、无法在应用内一键还原项目创作页/AI 应用清单、也无法支持应用内统一配置自动清理周期。
- 反面样本或已知限制：旧版 `trash.js` 在非 Electron 或移动失败时直接回退到 `unlinkSync`，导致数据永久丢失且无用户可感知的恢复入口。

### 对标 2：OmniMux Hub `mediaResolver` 注册式 seam 与 `rewindCheckpoints` 暂存模式

- 来源：本仓 `plugins/plugins/omnimux/src/host/apply.js` 与 `plugins/plugins/omnimux-assets/src/index.js`
- 固定版本：18b79d5bdec4c35ee41844777630f8ca8587cdfd
- 证据引用：`plugins/plugins/omnimux/src/host/apply.js`（`ctx.provide?.('mediaResolver', ...)` 与 `rewindCheckpoints` 提供模式）、`plugins/plugins/omnimux-assets/src/index.js`（`registerProvider` 注册与 `ctx.effect` 注销）
- 证据等级：source-read
- 许可证核验：本仓自有代码（AGPL-3.0），复用既有架构范式与公开宿主接缝
- 借鉴点：中枢维护统一注册表与存储原语，各垂直插件按需通过 `ctx.inject(['assetTrash'])` 注册本域 `restore` / `onPurge` 处理器并在卸载时自动注销，保持单向依赖与边界清晰。
- 不采用及原因：不采用在 `omnimux-assets` 中硬编码导入 `omnimux-workflow` / `omnimux-products` / `omnimux-inspiration` 的存储实现，否则会直接破坏插件边界门禁并引入紧耦合。
- 反面样本或已知限制：若还原器尚未注册（如某插件未启用），中枢不能静默删除垃圾箱记录，必须返回 `restorer-unavailable` 并保留数据待插件恢复后再还原。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（各插件各自维护回收站或直接走系统 `~/.Trash`） | 单插件改动小 | 无法形成统一「资产库 -> 本地 -> 垃圾箱」视图，周期设置碎片化，创作页与 AI 应用清单无法恢复 | 灵感进系统回收站、本地资产进 `data/files` 旧备份、创作页直接硬删，用户找不到已删内容 | 放弃 |
| 方案 B（中枢 `assetTrash` 统一暂存与周期清理 + 各插件注册还原器 + 资产库本地垃圾箱视图） | 六类创作资产统一入口、统一周期清理、还原失败保留数据、严格遵循插件边界与无原文件误删 | 需在中枢、资产库、工作流、产品与灵感五个插件内协同接入 seam 与单测 | 若被删创作页所属项目已被移入垃圾箱，单独还原创作页须明确提示先还原所属项目 | 采用 |
| 方案 C（在每个业务表里只加 `deletedAt` 软删字段，不建统一暂存） | 元数据还原简单 | `omnimux-assets`、`omnimux-products`、`omnimux-workflow`、`omnimux-inspiration` 与 `localStorage` 存储异构，难以汇总统一筛选、统计与清理 | 每次查列表都要过滤软删，旧查询易漏过滤导致已删内容泄露，且难以统一管理定期磁盘清理 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：任一已接入资产类型删除后绕过垃圾箱、还原后丢失受管文件、更改保留周期不触发重算与清理、或出现跨插件私有导入与用户原文件误删。
- 最小实验：先在 `omnimux/src/trash/store.test.js` 验证暂存越界拦截、保留期重算、到期清理与还原失败保留条目，再在隔离运行态浏览器里实测「创作页悬停删除 -> 垃圾箱查看 -> 改周期 -> 还原 -> 彻底删除 / 清空」全链路。
- 原创与许可证声明：全部代码与交互均为本仓原创实现，未复制第三方代码或视觉资产。
