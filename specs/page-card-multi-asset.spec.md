# 规格：创作页列表卡片单、双、三视图优化与椭圆裁切修复

关联工单：#1506

## 背景与目标

当前 `plugins/plugins/omnimux-workflow/` 的创作页列表卡片（`ProjectPagesTab`）存在两个直接影响视觉识别与扫描效率的问题：

1. **封面被裁成大椭圆**：卡片封面按钮使用 `dsh-ui-kit` `<Button variant="ghost">`，因内部仅单个子元素而默认命中 `Button.module.css` 的 `.ghost:not(.composite):not(.squircle)` 胶囊样式（`border-radius: 9999px; corner-shape: round`），导致图片与占位图标均被裁切成大椭圆。
2. **多素材画布仅显示单张封面**：后端 `coverSummary.ts` 与 `ProjectCoverService.ts` 每个创作页仅摘要 1 个封面，无法直观区分画布中已有的 1 张、2 张或 3 张及以上可视化素材。

本任务目标：

- 修复 `.omnimux-page-open` 胶囊裁切，统一卡片骨架为 `20px` 外圆角、`10px` 托盘内距、`10px` 媒体块同心圆角（`superellipse(1.5)`）与底部标题日期分隔线。
- 向后兼容扩展创作页封面摘要 `items?: CoverMediaItem[]`（最多 3 项唯一可视媒体 `image`/`video`），缓存结构升至 `schemaVersion: 2`。
- `ProjectPagesTab` 使用专属 `PageCardCover` 按有效可视素材数自适应呈现单素材、双视图、三视图，以及空画布虚线方框、文档、音频暗房波形、加载骨架与不可用降级态。
- 保持顶层项目文件夹卡片（`ProjectFolderCard`）外观与行为完全不变。

## 接口与行为契约

### 1. 封面摘要数据结构（`src/projects/coverSummary.ts`）

- 新增导出常量 `MAX_COVER_ITEMS = 3` 与类型 `CoverVisualKind = 'image' | 'video'`、`CoverMediaItem`：
  - `kind: CoverVisualKind`
  - `nodeId?: string`
  - `mediaUrl?: string`
  - `thumbnailUrl?: string`
  - `sourceRevision?: string`
  - `unavailable?: boolean`
- `CoverSummary` 增加可选字段 `items?: CoverMediaItem[]`。
- `summarizeCover(nodes, order)` 规则：
  - 主 `cover` 选取优先沿用稳定 `order` 下的首个有效媒体，并修正了旧逻辑遇到前置离线 `realPath` 节点即提前终止的行为：现在仅记录 `firstUnavailable` 并继续扫描后续有效媒体（因此前置离线节点后若仍有有效音频/图片/视频，将返回后续有效媒体而非直接降级为 `unavailable`；仅当全画布无任何有效媒体时返回 `firstUnavailable`）。此变化同步改善了含失效前置节点的 `ProjectFolderCard` 表现。
  - 额外按稳定 `order` 收集最多 `3` 项唯一且浏览器可访问的可视媒体（仅 `image` / `video`；跳过 `audio`、`text`、空提示词及无 URL 的离线路径）。
  - 支持单个节点包含多个同类型 `mediaAssets`（如批量生图节点）；视频多资产仅对 `assetIndex === 0` 复用节点级 `thumbnailUrl`/`outputThumbnailUrl`/`coverUrl`，其余资产仅取自身 `asset.thumbnail`，避免封面重复。
  - 按 `mediaUrl || thumbnailUrl` 去重；仅当 `visualItems.length > 0` 时挂载 `items` 字段，避免改变空画布、文档、纯音频及纯不可用场景既有 `deepEqual` 契约。
- `projectCover(covers)` 保持选取逻辑不变，确保顶层文件夹卡兼容。

### 2. 封面缓存与版本校验（`src/projects/ProjectCoverService.ts`）

- `cover-summary.json` 升级至 `schemaVersion: 2`，`cover.items` 经 Zod 严格校验（上限 3 项，所有 URL 经 `coverUrl()` 白名单过滤）。
- 读取到旧版 `schemaVersion: 1` 缓存时，仅当其 `order` 为纯字符串数组（长度 `<= 100000`）时提取旧 `order` 供重建沿用稳定顺序，并强制重算写出 v2；损坏缓存依然整条丢弃。
- 同步与异步两个服务均在单次富化中缓存 URL revision 读取结果，避免同一 URL 在主 `cover` 与 `cover.items[0]` 之间重复调用 `mediaRevision`。

### 3. 前端渲染与样式（`ProjectCover.jsx`、`ProjectPagesTab.jsx`、`styles.js`、`folderStyles.js`）

- `ProjectCover` 对外契约保持不变，继续服务 `ProjectFolderCard`。
- 新增 `PageCardCover`：
  - `cover === undefined` → `data-cover-layout="loading"`，显示几何占位骨架。
  - `items`（若无则兼容回退单 `cover`）过滤掉 `unavailable` 与非可视/无 URL 项后取前 3 项：
    - 1 项 → `single`（单栏满幅圆角图）
    - 2 项 → `double`（双栏等宽圆角图，`gap: 8px`）
    - 3 项 → `triple`（三栏等宽圆角图，`gap: 8px`）
  - 0 项可视媒体且 `cover.kind === 'audio'` 且可用 → `audio`（内嵌圆角暗房波形块）。
  - 其余（`empty`、`document`、`unavailable`）→ 居中留白平面与线性图标（`empty` 使用虚线圆角方框图标，无多余底框与叠字）。
- `PageCardCover` 内部使用 phrasing 元素 `<span>`，满足 `UI12a`（`<Button>` 内禁嵌 `<div>`）。
- `.omnimux-page-card` 使用 `--dsw-alias-card-fill` / `--dsw-alias-border-l2` / `--dsw-radius-xl`（`20px`）并保持 `overflow: visible`，确保三点操作菜单展开时不被裁切；仅 `.omnimux-page-card-cover` 与 `.omnimux-page-cover-tile` 做圆角裁切。
- `.omnimux-page-open` 传 `shape="default" staticScale` 并在 `folderStyles.js` 以 `.omnimux-page-card button.omnimux-page-open` 显式重置圆角与底色，消除椭圆裁切。
- 全部色值、圆角、阴影、动效均消费宿主 allowlist `--dsw-*` 与 `--omnimux-*` Token，遵守 `prefers-reduced-motion` 与亮/暗双主题对比度标准。

## 验收标准

- [ ] 0、1、2、3、4+ 素材及批量 `mediaAssets` 节点输出正确 `data-cover-layout` 与 `.omnimux-page-cover-tile` 数量（最多 3 项）。
- [ ] 3 项可视素材中 1 项不可用时降级为双视图（`double`），全部不可用时退回 `unavailable` 占位态。
- [ ] `.omnimux-page-open` 不再命中胶囊椭圆样式（计算 `border-radius` 非 `9999px`），`<button>` 内不含 `<div>`。
- [ ] 三点操作菜单展开不被卡片容器裁切，键盘 `Escape` 与重命名/删除回调正常。
- [ ] 顶层 `ProjectFolderCard` 视觉与既有测试完全保持不变。
- [ ] `cover-summary.json` v1 自动迁移重建为 v2 并保留稳定节点顺序，同 URL revision 仅读取 1 次。
- [ ] 亮/暗双主题与 `390px` 窄屏下无横向溢出、无内缘白黑边、无中点分隔符。
- [ ] 相关构建、单测、端到端测试与静态设计门禁全部通过。

## 假设

假设 `coverSummary.ts` 的稳定节点顺序 `order` 与既有 `coverThumbnail.js` 并发缩略图池（图片并发 4、视频并发 2）能直接支撑每张创作页卡片按需解码 1 至 3 枚缩略图；同时假设在 `dsh-ui-kit` `<Button>` 上传入 `shape="default"` 并配合 `.omnimux-page-card button.omnimux-page-open` 高权重选择器，无需改动 `dsh-ui-kit` 即可彻底消除单子元素按钮的胶囊圆角裁切。

## 证伪方式

若出现以下任一可观测结果即证伪上述假设：1) 实渲染计算样式中 `.omnimux-page-open` 的 `border-radius` 仍为 `9999px` 或 `corner-shape` 仍为 `round` 导致椭圆裁切；2) v1 缓存升级为 v2 后丢失既有节点 `order` 或同一 URL 在富化时触发超过 1 次 `mediaRevision`；3) `ProjectCoverService` 或 `coverSummary` 变更导致 `projectListRead.test.mjs`、`ProjectFolderCard.test.mjs` 或既有 `assert.deepEqual` 用例失败；4) 390px 窄屏或双主题实渲染出现横向溢出、媒体内缘白边黑边或菜单被裁切。验证命令：`corepack pnpm --dir plugins --filter omnimux-workflow test`、`corepack pnpm --dir plugins run verify:dsw-tokens`、`corepack pnpm --dir plugins run test:ui` 及真实 Chromium 截图检查。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：ux-paradigm
- 决策边界：仅在 `plugins/plugins/omnimux-workflow/` 模块内重构创作页列表卡片的 1/2/3 素材多视图预览、空态视觉与椭圆裁切修复，不改动顶层项目文件夹卡及跨插件公共契约。

### 对标 1：本仓 `DESIGN.md` 与 `omnimux-workflow` 既有封面管线

- 来源：`omnimux-ai/omnimux-client`（`DESIGN.md`、`plugins/plugins/omnimux-workflow/src/projects/coverSummary.ts`、`plugins/plugins/omnimux-workflow/src/client/projects/ProjectCover.jsx`）
- 固定版本：`c4f1f916d19b39679ffbc838abb87f87d49c51a1`
- 证据引用：`DESIGN.md` §6.2（同心圆角 `outer = inner + padding` 与 `superellipse(1.5)` / `round` 双轨规则）、`plugins/packages/dsh-ui-kit/src/button/Button.module.css` `.ghost:not(.composite):not(.squircle)`、`plugins/plugins/omnimux-workflow/src/client/projects/coverThumbnail.js`（图片/视频并发池与 LRU 对象 URL 缓存）
- 证据等级：source-read
- 借鉴点：复用既有缩略图解码池、LRU ObjectURL 缓存、稳定节点顺序与 `--dsw-alias-card-fill` / `--dsw-alias-bg-module-platform` 表面层次，仅在 `coverSummary` 向后兼容扩展可选 `items` 数组，并用 `20px = 10px + 10px` 同心圆角统一单、双、三视图。
- 不采用及原因：不采用直接在 `dsh-ui-kit` 移除 `.ghost` 默认胶囊规则的做法，以免影响全仓其他按钮样式；不采用前端逐个拉取全量画布节点 JSON 来拼封面，以免放大列表页网络与解析开销；也不在封面图上叠加数量角标或渐变暗遮罩，遵守 `DESIGN.md` 无叠层贴纸原则。
- 反面样本或已知限制：当前 `ProjectCover.jsx` 将封面直接包在单子元素 `<Button variant="ghost">` 中导致 `9999px` 胶囊裁切，且 `coverSummary.ts` 仅保存首项媒体无法体现多素材画布内容。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅修复按钮胶囊圆角，保持单封面） | 改动面最小，无需升级缓存结构 | 无法呈现双视图与三视图预览，多素材创作页信息密度与识别度无提升 | 画布含 2 至 3 个核心素材时仍只露 1 张图，不符合对比图 2 与图 3 目标 | 放弃 |
| 方案 B（推荐方案：向后兼容扩展 `items` 至最多 3 项 + v2 缓存 + `PageCardCover` 单/双/三视图 + 修复按钮圆角） | 一次性根除椭圆裁切，准确呈现 1/2/3 视图与简洁空态，且保持 `ProjectFolderCard` 与旧调用方兼容 | 需升级 `cover-summary.json` 至 v2（一次性自动重建）并补齐单元与端到端回归测试 | 极端情况下 3 张均为慢视频首帧提取时依赖现有并发池（2）限流，若全部失效则降级为 `unavailable` 占位 | 采用 |

### 证伪条件与最小验证

- 推翻条件：实测出现椭圆裁切残留、多素材缓存重建丢失稳定顺序、列表接口 revision 读取翻倍，或既有 `ProjectFolderCard`/操作菜单契约回退。
- 最小实验：先在独立可交互 HTML 演示中用 Chromium 核验亮/暗双主题、`1440x900` 与 `390x844` 下单/双/三视图与空态比例及分隔线效果，再落地产品代码并执行单测、E2E 与实渲染验证。
- 原创与许可证声明：全部实现为本仓原创代码，未复制第三方代码或视觉资产。

## 回归验证

### 创作页卡片空值封面、不可用音频图标、子项全不可用回退与焦点环权重

- 输入范围：创作页卡片 `cover` 传入 `null`、`{ kind: 'audio', unavailable: true }`、`{ kind: 'image', items: [{ unavailable: true }] }`、`{ kind: 'audio', items: [image, video] }`，以及真实 `Button.module.css` 存在 `.button:focus-visible` 的样式表环境。
- 性质：`cover: null` 安全渲染 `empty` 虚线框而不抛异常；音频不可用显示独立波形图标而非文档图标；子项全部不可用且顶层缺 `unavailable` 时降级为 `unavailable`；焦点环选择器 `.omnimux-page-card button.omnimux-page-open:focus-visible` 权重高于 `Button.module.css` 并维持 `outline-offset: -2px`；减弱动效 `transform: none` 与基础规则位于同一 `styles.js` 样式表。
- 属性用例：`plugins/plugins/omnimux-workflow/tests/pageCard-multi-asset-layout.e2e.test.mjs`
- 撤回后失败：在本地将 `ProjectCover.jsx`、`folderStyles.js` 与 `styles.js` 临时回退至 `4f10f71dc` 后运行 `node --import ./plugins/plugins/omnimux-workflow/test-setup.mjs --test plugins/plugins/omnimux-workflow/tests/pageCard-multi-asset-layout.e2e.test.mjs`，用例因 `TypeError: Cannot read properties of null (reading 'kind')` 失败（1 pass / 1 fail，EXIT=1）。
- 恢复后通过：恢复修复文件后运行同一命令全部通过（2 pass / 0 fail，退出码 0）。
