# 图像生成页默认加载云端提示词库规格

## 假设

1. 公共云端提示词库 `https://omnimux.ai/inspiration-catalog/manifest.json` 及其分页 JSON（如 `gpt-image-2.5/page-0001.json`、`seedance-2.5/page-0001.json`）无需账号登录即可通过 HTTPS 读取，且包含图像与视频生成的标题、描述、提示词、模型标识、画幅比例、风格标签、题材标签与封面/视频地址。
2. 由执行中枢新增只读代理前缀 `/omnimux/prompt-catalog` 统一拉取并缓存云端静态目录后，前端页面无需直连第三方域即可稳定读取数据、隔离异常响应，并在无登录态或断网时明确展示可恢复错误态而不影响底部输入框手动提交。
3. 空白会话默认进入新增的「灵感」页签浏览提示词库，选中后只填入底部输入框并尝试同步图像/视频模式及可用模型（不自动发送扣费）；提交任务后自动切换至「画布」页签呈现生成结果，并保留「灵感」入口随时切回。
4. 在窄屏布局（容器宽度 `< 520px`）下，将原本竖排在输入框左侧的「图像 / 视频」切换胶囊调整为横排置顶在输入卡左上方，释放横向宽度后模型、参数摘要与发送按钮可在 390px 视口完整同行展示。

## 证伪方式

1. 若 `GET /omnimux/prompt-catalog/manifest` 经真实执行中枢代理拉取线上目录失败、超时或被非同源拦截失效，或未鉴权请求未返回 `401`/`403`、`connection` 缺失未返回 `503`，则证明中转契约未成立。
2. 若在空白会话打开「图像生成」页时未默认展示提示词库（`[data-omx-prompt-library="true"]`），或已有作品会话被错误抢占画布视图，或提交任务后未自动切至「画布」，则证明状态流转假设不成立。
3. 若点击提示词卡片未能打开分栏预览弹窗、点击「使用此提示词」或悬停「填入输入框」未填入提示词/未同步模式或可用模型、或者自动触发了提交请求，则证明选词联动假设不成立。
4. 若在真实浏览器窄屏（390px）下模式胶囊未落在输入卡上方（`railRect.bottom > rootRect.top`）、出现横向溢出、或滚到底部时卡片与「加载更多」被悬浮输入框遮挡，则证明布局假设不成立。
5. 若上游目录不可用或返回 503 时界面陷入无限 loading 或抛出未捕获错误阻断手动输入，则证明降级假设不成立。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：ux-paradigm
- 决策边界：在 `omnimux` 执行中枢与 `omnimux-viewer` 图像生成面板内接入公开云端提示词库，并优化窄屏输入栏切换器布局；不新增依赖、不改变既有工具契约或私有媒体鉴权边界。

### 对标 1：OmniMux 线上提示词库与仓内既有中转/画廊实现

- 来源：https://omnimux.ai/inspiration 与仓内 `plugins/plugins/omnimux/src/apps/fetch.js`、`plugins/plugins/omnimux-viewer/src/media-viewer/SessionHighlightsGallery.jsx`
- 固定版本：基准提交 `dfee0db00`（线上静态目录核查日期 `2026-12-30`）
- 证据引用：`plugins/plugins/omnimux/src/apps/fetch.js`（同源 HTTPS 跳转校验、超时与流式字节上限）、`plugins/plugins/omnimux-viewer/src/media-viewer/SessionHighlightsGallery.jsx`（工具栏分段标签、画廊筛选与断图回退）
- 证据等级：source-read
- 借鉴点：沿用线上提示词库 `manifest.json` + 分区 `page-XXXX.json` 分页与最短列瀑布流排布，以及执行中枢同源 HTTPS 限流抓取和 SWR 缓存模式；前端继续复用 `dsh-ui-kit` 的 `Tabs`、`DropdownSelect`、`SearchField`、`Button`、`CopyButton`、`EmptyState`。
- 不采用及原因：不让浏览器直连云端目录 JSON（避免跨源限制及散落出站 HTTP 逻辑），也不在封面图上叠加暗色渐变标题和角标（遵守项目 `DESIGN.md` v3.0 与无角标卡片准则）；不纳入仅用于网页代码实时演示的 `claude-opus-5.5` 分区，因为其条目不对应图像或视频生成能力。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：前端直连 `/inspiration-catalog/` 并仅在空画布态内嵌列表） | 改动文件更少，无需在执行中枢新增代理路由 | 违反执行中枢统一出站边界；浏览器受跨源策略或桌面协议限制易失败；已有作品后无法再切回挑选提示词 | 桌面 `dsh-app://` 协议或断网场景下无统一超时/字节上限/缓存保护；用户生成首图后失去挑词入口 | 放弃 |
| 方案 B（推荐方案：执行中枢 `/omnimux/prompt-catalog` 只读代理 + 新增「灵感」页签 + 空白默认进入与窄屏置顶切换栏） | 统一安全边界、SWR 缓存与冷失败可恢复错误态；保留「画布/画廊」心智并支持随时切回挑词；窄屏释放横向宽度完整显示模型与参数 | 需新增 1 组执行中枢路由并同步更新 2 处断言「空白态必为占位画布」的既有测试 | 上游外部图床（如部分分区 CDN）返回 503 时依赖封面断图占位回退，不能保证每条第三方图床均永久可达 | 采用 |

### 证伪条件与最小验证

- 推翻条件：执行中枢代理无法通过本地同源校验或实测线上目录在桌面端被拦截导致冷加载失败，或 `MediaViewerTab` 保活输入框后在画布与灵感间切换丢失草稿/参考槽。
- 最小实验：先通过执行中枢单测验证同源/鉴权/跳转锁/字节上限/缓存去重，再在隔离浏览器中以真实代理加载线上提示词库并核验深浅双主题、预览弹窗、联动填入、提交切回画布与 390px 窄屏几何。
- 原创与许可证声明：本改动为原创实现，未复制第三方源码或视觉资产；图标与组件均来自仓内 `dsh-ui-kit` 与既有 SVG。

## 旧标准变更

- `plugins/plugins/omnimux-viewer/src/media-viewer/media-viewer-session-binding.e2e.test.js` :: `renders only the active session media items in single and thumbnail rail views`
  - 变更原因：经产品确认，空白会话进入「图像生成」页时不再默认停留在 `.omx-mv-empty-state` 占位画布，而是默认展示云端提示词库（`data-omx-prompt-library="true"`）；会话 A / B 的隔离断言保持不变，空会话 C 改为验证默认渲染提示词库且不泄露其他会话媒体。
- `app/dsh-desktop-next/e2e/golden/core-preview-stages.spec.ts` :: `opens core preview stages from the signed-in desktop and reads their local Host state`
  - 变更原因：同上，空会话进入图像生成页首屏可见 `[data-omx-prompt-library="true"]`；用例同步补充切回「画布」页签确认 `.omx-mv-empty-state` 占位仍正常可用，其余模型目录、输入框模式切换与提示词输入断言全部保留。
- `plugins/plugins/omnimux/src/auth/http-routes.test.js` :: `apply mounts auth routes when webServer arrives through inject`
  - 变更原因：执行中枢新增只读提示词库代理路由前缀 `prefix:/omnimux/prompt-catalog`（紧随 `prefix:/omnimux/inspiration` 注册），原数组精确断言新增该条已注册路由以匹配新路由表，其余鉴权与路由顺序断言全部保留。
