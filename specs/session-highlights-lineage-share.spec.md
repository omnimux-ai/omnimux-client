# 会话级 Highlights 画廊、Prompt/输入图血缘抽屉、定位到对话与只读分享页契约 (Issue #575)

## 背景与目标

当前 OmniMux 右侧「图像生成」工作台（`omnimux-viewer` 挂载的 `MediaViewerTab` + `omnimux` 共享媒体 Store）支持单图大画布预览与左侧窄缩略图切换，但在消费与复盘长会话产出时仍存在三项核心断点：

1. **缺少会话级 Highlights 画廊总览**：难以在一个视图内按模态筛选查看本会话已产出的角色三视图、场景首帧、口播视频与空镜 B-roll，且无从画廊一键回看或筛选的入口。
2. **缺少 Prompt 与输入参考血缘追溯及反向定位**：多轮对话中生成的图片/视频在右侧看图时看不到当时使用的模型、参数、完整 Prompt 与输入参考图，也无法从右侧素材一键滚动并高亮定位回左侧原对话轮次（`View in chat`）。
3. **缺少只读分享快照导出与去重 OG 元信息规范**：向外部协作者展示单条创意会话成果时，尚无前端脱敏导出只读 HTML 的能力，也未沉淀服务端云端分享页与去重 OG 卡片接口契约。

## 假设

假设我们在不破坏现有默认「画布」单图工作台交互、缩放与打点能力，且严格遵守 `verify-plugin-boundaries` 跨包边界红线与 DSH 宿主 Token 规范的前提下，在 `omnimux` 与 `omnimux-viewer` 中补齐以下能力：

1. `omnimux` 对话尾卡增强器与 `MediaViewerStore` 持久化并传透生成轮次（`turn`）、来源与稳定关联属性（`data-omx-media-turn`、`data-omx-media-ids`、`data-omx-media-id`），且脱敏剥离 `data:` 内联字节不撑爆 `localStorage`；
2. `omnimux-viewer` 顶部新增「画布 / 画廊」分段切换与右侧「生成详情」抽屉开关，支持在「画廊」模式使用 `16:10` `object-fit: contain` 展台完整呈现横竖比素材、按「全部 / 图片 / 视频」筛选，并在实底不透明的「生成详情」抽屉展示真实提取的 Prompt、参数、输入参考图、复用提示词、复制提示词及「定位到对话」（调用宿主 `ensureConversationVisible()` 滚动并高亮对应对话轮次，成功时无冗余 Toast）；
3. 客户端新增「导出分享页」工具链，对正文、路径与凭据执行脱敏拦截，仅允许公开 `https://` 资产入快照，生成去重 `og:*` / `twitter:*` 元信息与独立只读 HTML，同时明确划分客户端已实现能力与 `omnimux-gateway` 规划中云端托管端点。

则用户在长创作会话中无需离开当前工作台，即可总览全部 Highlights、追溯并复用任意素材的 Prompt 与参考图血缘、一键定位原对话上下文，并在零凭据泄露前提下导出只读分享页（或对接后续云端分享服务）。

## 证伪方式

以下任一条件成立即推翻上述假设，必须停下修复并重新验证：

1. **跨插件边界或构建门禁失败**：新增模块引入未登记的跨包私有路径导入导致 `verify-plugin-boundaries.mjs` 报错，或触发 `verify-dsw-tokens.mjs` 未定义 Token、裸色字面量、中点分隔符 `·` 及 `guard-no-transparent-popover.mjs` 浮层透底失败（如使用 `--dsw-alias-bg-elevated` 或 `backdrop-filter`）。
2. **既有单图画布退化**：默认「画布」视图、`MediaViewerTab` 工具栏图标按钮（`在默认看图软件中打开`、`下载原图`）、缩放复位、`ConfirmModal` 清空评论确认或任一既有 `omnimux-viewer` 单元测试出现回归。
3. **竖版裁切、假造血缘或定位失败**：9:16 竖版资产在画廊卡片内发生裁切；缺失历史事件数据时伪造默认 Prompt 或输入参考；点击「定位到对话」未能唤醒会话列或滚动高亮对应消息，或成功定位后误弹多余提示条；导出的分享 HTML 仍包含敏感令牌、本机 `/Users/` 路径、`file://` URL 或重复 `og:image`。

## 设计方案与模块分工

### 1. 数据流与跨插件边界收口

- **`plugins/plugins/omnimux`（最小必要透传）**：
  - `media-viewer-store.js`：保留可选 `turn`、`messageId`、`source`、`canonicalKey`、`filename`、`lineage` 字段；`withoutInlineRequest()` 同步清理 `lineage.references` 中的内联 `data:` 负载。
  - `assistantMessageMediaEnhancer.ts`：`addMedia()` 时携带 `turn`、`source: 'chat'`、`canonicalKey`、`filename`，并在 `.omx-chat-media-tail` 与缩略卡片上写入 `data-omx-media-turn`、`data-omx-media-ids`、`data-omx-media-id`。
  - `media-viewer/styles.js`：仅追加 `.omx-chat-locate-highlight` 定位脉冲高亮规则（尊重 `prefers-reduced-motion`），不修改既有规则。
- **`plugins/plugins/omnimux-viewer`（全部新增 UI 与纯逻辑收口于本包）**：
  - 严守 `plugin-boundaries-baseline.json` 单向棘轮：新增文件零新增跨包私有导入，通过 `MediaViewerTab.jsx` props 透传 `store`、`sessions` 与提示词回填载荷，并在 `MediaViewerComposer.jsx` 增加受控 `externalPrefill` / `onExternalPrefillConsumed` 消费「复用提示词」（不自动发送）。
  - `session-lineage.js`：订阅 `sessions.binding(sessionId).eventSource` 解析真实 `tool/call` / `tool/result` 记录，与条目自有 `request`/`prompt`/`lineage` 归并出标准化血缘视图；缺失字段诚实展示空态文案。
  - `view-in-chat.js`：调用 `window.__omnimuxWorkbench?.ensureConversationVisible?.()` 后按精准媒体 ID -> 轮次尾卡 -> 可见对话轮次 -> 媒体 URL 的优先级查找左侧对话消息并滚动高亮，仅在未找到时返回失败供轻提示。
  - `SessionHighlightsGallery.jsx`、`MediaLineageDrawer.jsx`、`highlights-styles.js`：消费 `dsh-ui-kit`（`Tabs`、`Button`、`EmptyState`）与宿主真实 `--dsw-alias-*` Token，适配亮暗主题与宽窄右栏布局。

### 2. 只读分享导出与云端分享契约边界

- **当前已实现（本仓客户端 `share-snapshot.js`）**：
  - `deduplicateHighlightAssets()` 按 `canonicalKey` / 文件名 / 规范化 URL 对已完成资产去重，剔除生成中与失败占位。
  - `buildSessionShareSnapshot()` 输出结构化 `SessionShareSnapshotV1`：对文本执行凭据（Bearer / `sk-` / `npm_`）与本机绝对路径脱敏，资产链接仅放行公开 `https://` URL（拦截 `localhost`、`127.0.0.1`、内网 IP、`file://`、`data:`、`blob:`）。
  - `buildShareOgMeta()` 与 `renderReadonlyShareHtml()` 选举唯一标准 `og:image`（同 URL 去重），全部插值严格 HTML 转义并附 CSP 元标签，导出离线可读静态 HTML。
- **规划中（云端 `omnimux-gateway`，明确记入 [session-share-og-contract.md](../plugins/docs/contracts/session-share-og-contract.md)）**：
  - `POST /v1/shares`、`GET /share/:shareId`（SSR + OG 渲染）与 `DELETE /v1/shares/:shareId`（撤销分享）归属服务端网关仓库，本仓客户端不伪造在线短链上传。

## 验收标准

1. **演示先行（HTML Demo）**：完成交互式 HTML 演示，在 `ego-browser` 独立任务空间覆盖改前/改后、亮/暗主题、宽/窄右栏、画廊筛选、血缘抽屉、定位到对话与分享页 OG 预览，关闭前完成空间自查与释放。
2. **单元测试与真实浏览器 E2E**：
   - `session-highlights-lineage.test.js`、`assistantMessageMediaEnhancer.test.ts` 与 `media-viewer-store.test.js` 全部通过（含真实 `tool/call` 解析、缺失退化、定位优先级、脱敏与 OG 去重、XSS 转义、Token 与零中点检查）。
   - `session-highlights-lineage.e2e.test.js` 在真实 Chromium 下打包真实组件验证画布/画廊切换、9:16 竖版 `object-fit: contain` 不裁切、亮暗双主题与窄宽布局、`生成详情` 实底背景与 `Escape` 关闭、`定位到对话` 无多余成功 Toast、`复用提示词` 回填、分享 HTML 下载，测试临时目录写系统 `tmpdir` 并在结束后清理。
3. **全仓门禁**：`build:all`、`bundle-lock`、`workspace-check`、`omnimux-viewer` (`check` / `typecheck` / `test` / `test:e2e`)、`omnimux` (`test`)、`verify-dsw-tokens`、`guard-no-transparent-popover`、`verify-plugin-boundaries`、`verify-plugin-load`、`verify-publish-source`、`doc-lint`、`auto-qa-gate` 与 `verify-anti-slop` 全部通过。
