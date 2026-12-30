# 规格：对话内勾选提议卡片选项缩略图展示

## 背景与目标

Batch 6 已落地对话内三类勾选提议卡片（候选商品批量入库、套拍配置、社媒发布账号连接），但选项行目前仅展示纯文本标题与徽章，用户在面对同名或相似商品、多套素材状态以及多个社媒账号时缺乏直观视觉锚点。本变更（Batch 6b）在零改动只读底座 `app/deepseek-harness/`、零新增第三方依赖（零 `pnpm-lock.yaml` 变更）、零新增 Agent tools 的前提下，为共享组件与三张卡片补齐安全、令牌纯净且可自动兜底的选项缩略图：

1. **共享组件 `ChecklistActionCardBody`（`dsh-ui-kit`）**：在 `ChecklistActionCardItem` 上新增可选 `thumbnail` 与 `thumbnailShape`（`'square' | 'circle'`），在复选框与内容区之间提供 48x48px 圆角方形或 40x40px 圆形缩略图槽位，保持现有运行时导出集合完全不变。
2. **候选商品批量入库卡片（`omnimux_product_import_plan`）**：支持安全 `thumbnailUrl`、`coverMediaId`（已存在商品走预览路由，新建候选走草稿媒体预览路由）及 `media` 中的安全预览 URL，对缺少显式缩略图的 `existingProductId` 通过一次可中止的 `GET /omnimux/products/state` 自动补全封面；缺失或加载失败时回退为线性 SVG 商品占位图，结算回执保留 24x24px 缩略图。
3. **剪辑套拍配置卡片（`omnimux_recipe_batch_plan`）**：支持顶层可选 `recipeThumbnailUrl` 及商品项可选 `thumbnailUrl`、`coverMediaId`，并在客户端对缺图商品通过一次可中止的 `GET /omnimux/products/state` 自动补全封面（按 `id`、`handle`、`name` 依次匹配）；`mediaCount === 0` 时展示虚线空素材占位，加载失败回退中性占位图，结算回执保留 24x24px 缩略图。
4. **社媒发布账号连接卡片（`omnimux_social_connect_plan`）**：Host 快照与 Client 校验均保留经过白名单校验的 `avatar_url`，已连接且有头像账号展示 40x40px 圆形头像叠加右下角 18x18px 官方平台矢量角标（复用 `dsh-ui-kit/social-platforms` 的 `getPlatformIconSpec`），无头像、头像失效或未连接平台回退为圆形官方平台图标，结算回执保留 24x24px 圆形头像或平台图标。

## 接口与行为契约

1. **安全 URL 白名单不变量**：严禁将原始本地文件路径（`file://`、绝对磁盘路径）、`javascript:`、`data:`、`http://`、协议相对 `//` 或含 `..` 路径穿越的字符串放入 schema 或 `<img>` 标签。
   - 商品与套拍缩略图仅允许 `https://`（合法 URL，长度不超过 2048，无空白或控制字符）或同源受管预览路径 `/omnimux/...`、`/omnimux-workflow/...`（长度不超过 1024，无空白、控制字符、`//` 与 `..` 片段）。
   - 社媒账号头像保持更严格白名单：仅允许 `https://` 或精确匹配的同源 `/omnimux/accounts/<encodedId>/avatar`。
2. **零新增依赖与零底座修改**：仅复用已有 `GET /omnimux/products/state`、`GET /omnimux/accounts/<id>/avatar` 与 `dsh-ui-kit/social-platforms`，不新增 HTTP 路由或 npm 依赖，不改动 `app/deepseek-harness/`，不改动 `dsh-ui-kit` 运行时导出符号列表。
3. **无阻塞自动补全与错误可观测**：封面自动补全仅在客户端存在缺图项且 `fetch` 可用时执行一次，组件卸载时通过 `AbortController` 取消；失败时通过 `console.debug` 记录原因并保持占位图标，不出现无限 loading 或静默空 `catch`。
4. **视觉与门禁规范**：`dsh-ui-kit` 与三张卡片新增样式全部消费 `--dsw-alias-*` Token，禁止裸色 Hex/rgb/rgba；平台官方品牌色仅从已豁免的 `dsh-ui-kit/social-platforms` 通过 CSS 自定义属性注入；禁止原生 `<button>` / `<select>`、禁止字符图标、禁止中点符号。

## 假设

1. 已登录桌面或浏览器会话中 `GET /omnimux/products/state` 可直接返回 `{ products: [{ id, handle, name, cover_media_id, thumbnails }] }`。
2. 宿主和浏览器渲染环境已正确支持 CSS 自定义属性承载纯色与 `radial-gradient`（Instagram 平台图标背景）。

## 证伪方式

若出现以下任一情况即证伪本设计：1) `javascript:`、`data:`、`file://`、本地绝对路径、`//evil` 或 `..` 路径通过任一 Host 或 Client 校验；2) 社媒卡片透传了非本人账户的 `/omnimux/accounts/<other>/avatar` 路径；3) 图片加载失败后页面残留破损 `<img>` 元素；4) 390px 窄屏出现横向溢出或操作按钮遮挡缩略图；5) 新增组件触发 UI01/UI02/UI03/UI04/UI10 或 SC2 静态门禁报错。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：public-contract-or-cross-pkg-api
- 决策边界：跨 `dsh-ui-kit/action-card`、`omnimux-products`、`omnimux-assets`、`omnimux-clip` 与 `omnimux` 扩展可选缩略图契约与客户端封面自动补全机制。

### 对标 1：primer/react ActionList.LeadingVisual

- 来源：primer/react
- 固定版本：main（ActionList Visuals 模式参考）
- 证据引用：https://github.com/primer/react/blob/main/packages/react/src/ActionList/Visuals.tsx
- 证据等级：source-read
- 许可证核验：MIT 许可证，仅借鉴列表行前置视觉槽位与尺寸隔离设计，未复制源码或资产
- 借鉴点：将缩略图放在独立的 `flex-shrink: 0` 前置槽位，按内容类型区分方形（媒体/商品）与圆形（账号头像），并对装饰性容器标注 `aria-hidden="true"`，避免影响读屏器读取选项标题。
- 不采用及原因：不引入 Primer 运行时依赖或完整 ActionList 子树，继续复用本仓轻量的 `ChecklistActionCardBody`。
- 反面样本或已知限制：若对圆形头像容器错误设置 `overflow: hidden`，会裁掉右下角叠加的平台角标，因此方形与圆形槽位需分别控制裁剪策略。

### 对标 2：本仓 CreativeQuestionComposer 与 social-platform-icons 实现

- 来源：omnimux-client（`plugins/plugins/omnimux/src/client/creative-question/CreativeQuestionComposer.jsx`、`plugins/packages/dsh-ui-kit/src/social-platform-icons.js`）
- 固定版本：086196d55
- 证据引用：`plugins/plugins/omnimux/src/client/creative-question/CreativeQuestionComposer.jsx`、`plugins/packages/dsh-ui-kit/src/social-platform-icons.js`
- 证据等级：source-read
- 许可证核验：本仓自有 MIT 代码
- 借鉴点：沿用安全 URL 校验与图片 `onError` 状态回退模式，并直接复用 `dsh-ui-kit/social-platforms` 的 `getPlatformIconSpec` 官方平台矢量路径与已豁免品牌色，避免重复维护品牌图标或破坏 UI03 门禁。
- 不采用及原因：本次勾选卡片空间紧凑，暂不引入放大灯箱浮层，避免增加额外交互层级。
- 反面样本或已知限制：若卡片未对缺失 `avatar_url` 的老快照回退平台图标，会出现空白圆圈；若未在 `social-connect-action-card.js` 保留 `avatar_url`，实时刷新后头像会丢失。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：不扩展组件与接口，仅保留纯文本或要求模型自己拼接 HTML） | 无需修改共享组件和校验器 | 无法展示直观缩略图；若允许 HTML/任意本地路径会引入 XSS 与文件泄露风险 | 多款外观相近商品或多个同平台账号仅靠文字难以区分 | 放弃 |
| 方案 B（推荐方案：扩展 `ChecklistActionCardItem` 可选槽位 + 严格安全 URL 校验 + 自动补全已有预览端点） | 改动局部且兼容旧提案、零新增路由与依赖、三张卡片视觉一致且安全兜底完整 | 需同步更新三套 Host/Client 校验与 E2E 测试解析器 | 老提案未带 `thumbnailUrl` 时，商品/套拍卡片通过单次 `/omnimux/products/state` 静默补全，仍无图则平滑回退占位 SVG | 采用 |

### 证伪条件与最小验证

- 推翻条件：任一不安全 URL 通过校验、图片失败后出现破损 `<img>`、圆形平台角标被裁切、390px 窄屏溢出或 UI/SC2 门禁报错。
- 最小实验：为共享组件、三套 Host 校验与头像透传、三套 Client schema 及真实 Chromium 亮/暗/390px 窄屏 E2E 补齐自动补全与 `onError` 回退测试。
- 原创与许可证声明：全部设计与实现为本仓原创内容，未复制第三方源码或资产。
