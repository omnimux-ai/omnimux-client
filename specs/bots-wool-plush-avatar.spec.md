# 蓬松毛绒版 Bot IP 形象与状态动效（#1619）

## 背景与目标

将 `plugins/plugins/omnimux-bots` 的 Bot 头像体系升级为蓬松毛绒材质 IP 与状态微动效方案：

- 保持 OmniMux 自有波浪底卷尖幽灵轮廓，收束为 4 种核心体态（经典、团子、方糖、猫耳），并兼容映射旧体态（`cloud` → `chubby`、`flame` → `classic`、`octo` → `classic`、`horn` → `cat`）。
- 引入 4 份 320×320 羽化边缘中性灰度毛绒透明底图，通过全局单一 `<svg id="omx-wool-defs">` 中的 5 阶 sRGB `<feComponentTransfer>` 滤镜与 CSS 变量实现 19 种预设色在亮暗双主题下的即时动态染色，无需为切换主题重渲染 React 组件树。
- 移除过细的配饰、换装与眼神页签及渲染分支，创建/编辑弹窗和选择器收束为「4 种核心体态 + 19 种颜色 + 随机」。存量 `g1:<variant>.<accessory>.<outfit>.<eye>` 编解码与 Agent 工具参数契约保持向后兼容。
- 为全尺寸 Bot 头像增加基于运行状态的眼神表情与轻量微动效（空闲、运行中、待确认、已完成、失败、已停止），并在首次启动等待卡（`FirstRunBootCard`）接入观看进度与失败重试状态。

## 假设

在 30px 侧边栏瓦片、悬停卡、详情页与首次启动等待卡中，用 4 份高辨识度蓬松毛绒灰度底图配合 19 色 5 阶 sRGB 染色、立体纽扣眼神及克制的状态微动效替代平涂矢量与细碎配饰后，既能显著提升 Bot 成员的材质质感与角色区分度，又能保持亮暗双主题对比度、紧凑尺寸锐度、存量存档兼容性及零额外渲染开销。

## 证伪方式

出现以下任一现象即判定方案失效并需修正或回退：

- 亮暗主题下任意预设颜色的 `.av-body` / `.av-eye` 对比度低于 3.5，或深色主题下中性色（墨黑、炭灰、石墨灰）毛绒底图不可辨识。
- 深色或浅色棋盘/侧边栏背景下，毛绒头顶或轮廓边缘出现明显白边、硬切接缝或裁切。
- 页面上缺失 `#omx-wool-defs` 单例节点或出现重复节点，或 `avatar-art.jsx` 出现未在 `styles.css` 定义的 `av-*` 类名。
- 存量 `g1:` 编码解析、Agent 工具 schema 校验或任意 `omnimux-bots` 单测 / E2E / 仓库门禁失败。
- 窄侧边栏（220px）、选择器浮层或首次启动等待卡出现横向溢出、裁切或图片加载失败。

## 开源对标与方案决策

- **决策级别**: L2-Light
- **决策类型**: ux-paradigm
- **证据等级**: source-read
- **对标项目**: `usezoes/zoes`（固定提交 `3eaf4d63a8eda1b37003396919d6cc713cd34382`）
- **参考锚点**: `https://github.com/usezoes/zoes/blob/3eaf4d63a8eda1b37003396919d6cc713cd34382/ui/src/mascot.rs`、`https://github.com/usezoes/zoes/blob/3eaf4d63a8eda1b37003396919d6cc713cd34382/pocket/src/mascot.rs`
- **边界说明**: 仅复用单张中性灰度毛绒纹理配合 5 阶 sRGB `<feComponentTransfer>` 多色染色、立体纽扣眼与状态微动效管线，不复用对方天线轮廓及手撕和纸纸边资产，不改变 `g1:` 存档协议与 `omnimux_bot_create` / `omnimux_bot_update` 工具契约。

### 备选方案与权衡

| 方案 | 核心做法 | 优点 | 缺点与风险 | 结论 |
| --- | --- | --- | --- | --- |
| 现状 / 基线 | 8 种平涂矢量轮廓 + 8 配饰 + 5 换装 + 6 眼神 | 体积最小、纯矢量 | 材质平淡，小尺寸下配饰细节杂乱不够直观 | 替换 |
| 软陶微哑光风 | 矢量/位图软陶高光层次 + 道具组合 | 立体度较基线提升 | 表面质感细节过细，用户评审认为不够直观 | 放弃 |
| 手撕和纸风 | 双层撕边米白纸边 + 染色桑皮纸底纹 | 工艺特征鲜明 | 双层位图叠加更重，与毛绒亲和度目标不同 | 放弃 |
| 蓬松毛绒无道具方案 | 4 种自有核心体态灰度羽化毛绒 WebP + 全局 SVG 滤镜 19 色亮暗染色 + 状态眼神动效 | 材质辨识度直观，单套底图支持 19 色双主题零重渲染切换，界面精简 | 需提交 4 份 ≤ 28KB 离线 WebP 与生成脚本，并维护对比度与边缘羽化 | 采纳 |

### 证伪条件与最小验证

- 资产与构建校验：运行 `corepack pnpm --dir plugins run build:all`，确认 `wool-assets.generated.js` 与 `src/client/assets/wool-*.webp` 逐字节同步且 `lib/client.js`、`lib/client.stage.js` 正常产出。
- 真实浏览器视觉验收：在亮暗双主题、220px 窄侧边栏、选择器浮层、6 态表情、19 色色板及首次启动等待卡中检查无破图、无接缝、无溢出且 `#omx-wool-defs` 唯一。
- 回归与门禁验证：运行 `node --test "plugins/plugins/omnimux-bots/src/**/*.test.js"` 与 `corepack pnpm prepush:check`，确认全部单测、E2E、静态 Token、媒体增量与声明检查通过。

## 旧标准变更

- `plugins/plugins/omnimux-bots/src/avatar.test.js` :: `avatarFromSeed spreads silhouettes across a realistic roster`
- `plugins/plugins/omnimux-bots/src/avatar.test.js` :: `avatarFromSeed keeps about half of the roster calm`
- `plugins/plugins/omnimux-bots/src/client/avatar-art.test.js` :: `every variant, accessory, outfit, and eye renders at full size without throwing`
- `plugins/plugins/omnimux-bots/src/client/avatar-art.test.js` :: `compact sizes drop outfits and detail accessories but keep silhouette-changing ones`
- `plugins/plugins/omnimux-bots/src/client/avatar-art.test.js` :: `two avatars on one page never share a clip-path id`
- `plugins/plugins/omnimux-bots/src/client/avatar-art.test.js` :: `avatar containers are transparent with subtle outlines and zero border-radius box`
- `plugins/plugins/omnimux-bots/src/client/avatar-art.test.js` :: `Line and halo omit av-ink-line fringes on transparent surfaces while glasses retain it`
- `plugins/plugins/omnimux-bots/src/client/avatar-art.test.js` :: `BotAvatar defaults to 18px, sets explicit wrapper sizing, and caps compact LOD at 20px`
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `create dialog previews a random avatar, lets every trait be picked, and submits a complete silhouette code`
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `edit dialog shows the derived avatar for legacy Bots, sends nothing when untouched, and saves a changed one`
- `plugins/plugins/omnimux-bots/src/host/first-run.test.js` :: `template creation applies defaults, boundary section, firstRun kickoff, and rejects unknown templateId`

## 回归验证

### 19 色双主题纽扣眼对比度与已停止态眼色保持

- 输入范围：全部 19 种预设色（`DEFAULT_BOT_COLORS`）在亮暗双主题下的 38 组毛绒面部采样亮度（约 0.619），以及 `stopped` 状态样式规则。
- 性质：全部 38 组颜色与主题组合的纽扣眼对比度始终 >= 3.5，且 `stopped` 状态不得覆盖颜色自身匹配的眼色与投影变量。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/avatar-art.test.js`
- 撤回后失败：在隔离工作树临时撤回 `styles.css` 中 `stopped` 规则与 `green` 深色眼映射后运行 `node --test --test-name-pattern="button-eye contrast" plugins/plugins/omnimux-bots/src/client/avatar-art.test.js`，退出码 1，断言报错 `AssertionError [ERR_ASSERTION]: stopped must preserve color-matched eye stroke`。
- 恢复后通过：恢复修复后运行同一命令与输入全部通过，退出码 0。
