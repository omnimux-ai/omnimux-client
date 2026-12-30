# Spec: Icon-Only Track Type Header and Always-Visible Compact Track Controls (#1518)

## 问题与目标

用户反馈（Issue #1518）：视频剪辑器时间轴左侧轨道头存在两项体验问题：
1. 轨道左侧开头元素显示轨道编号文本胶囊（`V4`、`A1`、`V3` 等）与历史语义不一致，希望仅显示干净的轨道类型图标（视频、音频、文字、图片、图形）。
2. 当窗口或嵌入面板变窄（`pane.clientWidth < 960px` 进入 `.editor-compact`）时，原有实现将整个 `.workspace-track-controls` 隐藏并折叠进 `...` 下拉菜单，且简洁模式下锁定按钮（文本 `L`）被标记为仅专业模式可见，导致锁定、显隐、声音开关无法直接点击，图标尺寸也偏大。

本改动在保持独立剪辑工坊与工作流画布剪辑器同源、且对上游 OpenReel 最小接缝的前提下：
1. 轨道开头第一个元素统一改为无底框、透明背景的语义类型图标（`SquarePlay` / `Music` / `Type` / `Image` / `Shapes`），由 `resolveTrackDisplayKind(project, track)` 根据角色、类型与片段内容解析，保留可点击的轨道目标切换、右键重命名输入框与完整可访问名称。
2. 移除窄屏 `.workspace-track-controls` 的隐藏折叠与 `MoreHorizontal` 下拉按钮，将锁定升级为 `Lock` / `LockOpen` 图标并取消 `data-clip-pro-only` 隐藏，使锁定、显隐、声音与删除四个核心操作在宽屏简易、窄屏紧凑及专业模式下始终可见可点。
3. 收紧轨道列宽与圆形图标按钮尺寸：紧凑态 `132px`（按钮 `22×22`，图标 `13px`）、桌面简易 `144px`（按钮 `22×22`，图标 `14px`）、桌面专业 `180px`（按钮 `18×18`，图标 `12px`）；在简易和紧凑态下用定宽占位块对齐非视觉轨与无音轨行，保持列对齐整齐。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：ux-paradigm
- 决策边界：仅重构 `omnimux-clip` 时间轴左侧轨道头组件、列宽计算、作用域样式与配套测试，不修改轨道数据模型、音频混音引擎或宿主共享组件库。验收标准为宽屏简易 `144px`、紧凑 `132px`（含 `390px` 与 `760px`）、宽屏专业 `180px` 双主题下均仅显示类型图标且核心开关可见可点击、无裁切与重叠。

### 对标 1：本仓轨道头现状（`omnimux-clip`）

- 来源：`omnimux-ai/omnimux-client` 仓库 `plugins/plugins/omnimux-clip/src/client/openreel/web/components/editor/timeline/TrackHeader.tsx` 与 `theme/track-header.css`
- 固定版本：`f21bafd10ab7703f942be247eb6c9e4355e54514`
- 证据引用：`plugins/plugins/omnimux-clip/src/client/openreel/web/components/editor/timeline/TrackHeader.tsx:251-405`、`plugins/plugins/omnimux-clip/src/client/openreel/web/components/editor/Timeline.tsx:163`、`plugins/plugins/omnimux-clip/src/client/theme/apple-hig.css:697-714`
- 证据等级：source-read
- 借鉴点：沿用已落地的双主题 DSW 语义 Token、`Eye` / `EyeOff`、`Volume2` / `VolumeX`、`Trash2` 不透明确认气泡以及 `headerWidth` 单一真源驱动标尺、标记带、轨道列与播放头偏移的做法。
- 不采用及原因：不沿用现状中 `compact` 下将控制按钮整组折叠进 `MoreHorizontal` 下拉菜单、在简洁模式隐藏文字 `L` 锁定开关，以及在 `apple-hig.css` 为 `.workspace-track-badge` 叠加底色编号胶囊的做法，因为这三者直接违背用户对「仅显示类型图标」与「窄屏常用开关常驻可点」的需求。

### 对标 2：OmniMux 设计系统（`DESIGN.md`）

- 来源：`omnimux-ai/omnimux-client` 仓库 `DESIGN.md`
- 固定版本：`v3.0.0`（提交 `55acb8eee`）
- 证据引用：`DESIGN.md:361-376`、`DESIGN.md:455-465`
- 证据等级：source-read
- 借鉴点：圆形动作图标统一配 `border-radius: 9999px` 与 `corner-shape: round`，按压采用 `scale(0.96)` 与 `prefers-reduced-motion` 降级，触屏粗指针下用 `::after` 扩展热区而不撑破轨道行布局，状态反馈依靠图标与语义浅底切换。
- 不采用及原因：不直接为紧凑轨道头每个 `22px` 图标强制套用 `44px` 可见盒宽，因为 `5 × 44px = 220px` 在 `390px` 视口下会挤占一半以上的时间轴泳道。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅把 `V1/A1` 换图标、保留 `compact` 下拉折叠） | 改动行数最少，不动 `headerWidth` | 窄屏仍隐藏锁定、显隐和声音开关，无法满足用户核心诉求 | 在 `< 960px` 分栏或窄窗口中仍需多点一次下拉菜单才能静音或锁定 | 放弃 |
| 方案 B（推荐方案：纯类型图标 + 核心开关全模式常驻 + 三档收紧列宽 `132/144/180px`） | 首元素语义直观且不与静音喇叭混淆，常用开关在宽窄双模式立即可点，列宽更省空间 | 需同步更新 `apple-hig.css` 覆盖规则、触屏粗指针热区规则与 `TimelineRangeActions` 宽度核对 | 若 `132px` 下 `入点/出点` 时间码换行或 `390px` 时间轴过挤，需微调时间码字距或内边距 | 采用 |

### 证伪条件与最小验证

- 推翻条件：① `TimelineRangeActions`（`入点` / `出点` 时间码）在 `132px` 或 `144px` 下换行或水平溢出；② 窄屏 `390px` / `760px` 下五个图标出现重叠、裁切或被粗指针 `44px` 规则撑爆；③ `apple-hig.css` 覆盖导致类型图标仍渲染旧版胶囊底框；④ 既有 `omnimux-clip` 测试出现非预期的功能回归。
- 最小实验：先在仓外渲染交互 HTML 原型截图检查 `132px` / `144px` / `180px` 与亮暗双主题对齐效果，再以构建后的真实 `lib/client.studio.js` 样式表运行无头 Chromium `runStyleDomProbe` E2E 校验与截图目视核验。
- 原创与许可证声明：全部改动为本仓原创实现与既有 Lucide 图标组合，未复制任何第三方代码或视觉资产。

## 假设

将 `TrackHeader.tsx` 的 `.workspace-track-badge` 改为由 `resolveTrackDisplayKind` 驱动的透明类型图标（`SquarePlay` / `Music` / `Type` / `Image` / `Shapes`）、移除 `compact` 下的 `hidden={compact}` 与 `MoreHorizontal` 折叠、将锁定控件改为常驻 `Lock` / `LockOpen` 图标按钮、同步调整 `Timeline.tsx` 的 `headerWidth`（紧凑 `132px`、桌面简易 `144px`、桌面专业 `180px`），并消除 `apple-hig.css` 对旧版胶囊样式的覆写后：宽屏简易、窄屏紧凑与专业模式下所有轨道都能清晰区分类型，锁定、显隐、声音与删除四个开关始终可见可点击，且无裁切、无重叠、无双主题对比度问题与粗指针撑破风险。

## 证伪方式

1. 在 `track-header-controls.test.js` 中对 `resolveTrackDisplayKind`（覆盖 `video`、`audio`、`dialogue/music` 角色、`text`、`captions` 角色、标准轨纯文本/纯图片/纯图形及混合轨）和源码/CSS AST 契约（无 `MoreHorizontal` 折叠、无 `L` 文本锁定、无 `data-clip-pro-only` 锁定、无 `hidden={compact}`、三档 `headerWidth` 与中文词条）执行单测。
2. 暂存本改动中的生产文件后重跑 `node --test plugins/plugins/omnimux-clip/src/client/track-header-controls.test.js`，预期新增断言失败；恢复并重新构建 `lib/client.studio.js` 后，运行 `track-header-controls.e2e.test.js` 与 `apple-hig-clip.e2e.test.js` 的真实无头 Chromium 探测，校验 `144px` / `132px` / `180px` 亮暗双主题、`390px` / `760px` / `1440px` 视口下全部按钮可见、零重叠、列对齐且 `入点/出点` 时间码无溢出。

## 旧标准变更

- `plugins/plugins/omnimux-clip/src/client/track-header-controls.test.js` :: `track-header.css scopes every selector under .openreel-studio-root with semantic tokens only`
  - 原断言：桌面简易模式 `.clip-track-action-btn` 宽/高为 `26px`，且 `.workspace-track-header[data-renaming="true"] .workspace-track-controls:not([hidden])` 限定在 `:not(.editor-compact)`。
  - 必须改的理由：Issue #1518 要求收紧轨道头按钮尺寸并使锁定、显隐、声音与删除四个开关在宽屏简易、窄屏紧凑模式下均常驻可见且更紧凑。
  - 新期望证据：桌面简易与紧凑模式按钮统一为 `22×22px`，专业模式保持 `18×18px`，重命名隐藏规则覆盖全模式，并新增 `apple-hig.css` 透明纯图标与 `position: relative`、粗指针 `::after` 热区、DSW Token 白名单及 `prefers-reduced-motion` 校验。
- `plugins/plugins/omnimux-clip/src/client/track-header-controls.test.js` :: `TrackHeader hides permanent track name while keeping rename input, unified video/audio mute, Eye visibility, and safe delete button`
  - 原断言：`const canMute = track.type === "audio" || track.type === "video" || isAudio`。
  - 必须改的理由：标准轨上通过 `role` 或内容解析出的语义类型为 `displayKind`（如 `dialogue` / `music`），静音判定需同步识别 `displayKind === "audio" || displayKind === "video"`。
  - 新期望证据：断言升级后的 `canMute` 表达式，并新增纯图标 `track-type-badge`、无 `MoreHorizontal` / `hidden={compact}`、常驻 `Lock`/`LockOpen` 图标锁定按钮及列对齐占位校验。
- `plugins/plugins/omnimux-clip/src/client/track-header-controls.e2e.test.js` :: `E2E: built lib/client.js injects theme/track-header.css between media-gallery-card.css and simple-mode.css with track controls`
  - 原断言：构建产物 `theme/track-header.css` 中桌面简易模式 `.clip-track-action-btn` 宽度为 `26px`。
  - 必须改的理由：Issue #1518 要求收紧紧凑按钮尺寸并同步校验紧凑态与专业态按钮宽度。
  - 新期望证据：断言桌面简易 `22px`、紧凑 `22px`、专业 `18px`，并新增独立无头 Chromium 7 场景几何与对齐探测用例覆盖 `144px` / `132px` / `180px`、亮暗双主题、零重叠、列对齐、右内边距、`groupId`/`outputBus`/音频含视觉轨、`min-width: 0px`、浅色 `[data-audio-divider]` 无暗色硬编码内阴影、`position: relative` 及 `入点/出点` 两行不溢出。

## 回归验证

### 轨道标签优先级与宽屏专业模式溢出回归

- 输入范围：桌面简易 `144px`、紧凑 `132px`（含 `390px` 与 `760px`）、桌面专业 `180px` 双主题下的视频、音频、文字、图片、图形轨道，含编组图标、输出总线标签、音频含视觉项（7 按钮）及音频分隔线场景。
- 性质：`.workspace-track-label` 在桌面模式下保持 `min-width: 0`，`[data-audio-divider="true"]` 在亮暗双主题使用语义边框与内阴影而不回退到硬编码暗色值，空标签在简易与紧凑模式下不占用 flex 间隔以保留完整 `6px` 右内边距，专业模式 `180px` 容纳全部 7 个控制按钮与编组图标且零水平溢出。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/track-header-controls.test.js`
- 关联端到端用例：`plugins/plugins/omnimux-clip/src/client/track-header-controls.e2e.test.js`
- 撤回后失败：撤回 `plugins/plugins/omnimux-clip/src/client/theme/track-header.css` 与 `Timeline.tsx` 的修复至 `4184817f1` 后运行 `node --test plugins/plugins/omnimux-clip/src/client/track-header-controls.test.js`，`5 pass / 2 fail`：`.workspace-track-label` 的 `min-width` 断言报 `undefined !== '0'`，且 `Timeline.tsx` 宽度断言未能匹配 `180`。
- 恢复后通过：恢复修复后重跑同一命令，7/7 全部通过（退出码为 0）；重建 `lib/client.studio.js` 后运行 `track-header-controls.e2e.test.js`、`apple-hig-clip.e2e.test.js` 与 `compact-layout-markers.e2e.test.js` 共 4/4 通过，全量 `omnimux-clip` 测试 593/593 通过（0 失败，0 跳过）。
