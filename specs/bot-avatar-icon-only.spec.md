# Bot 头像去背景与尺寸优化（#805）

优化 `omnimux-bots` Bot 头像渲染与尺寸规范，移除外层带底色的圆角背景框、清理透明画布上的描边杂边，并将固定 `10 2 100 100` 留白画布替换为按真实几何轮廓与启用配饰/换装动态收紧的正方形 `viewBox`，同步收紧各场景头像尺寸。

## 1. 现状问题与目标

1. **背景框冗余**：`.omx-avatar` 与 `.omx-bot-avatar` 使用 `16%` 主题色混底背景及圆角裁剪，导致侧栏与面板内呈现方框包着图标的厚重观感。
2. **画布留白过大与杂边**：固定 `AVATAR_VIEWBOX = '10 2 100 100'` 实际有效主体仅占约 74% 且视觉略微偏下；`Line` 与 `halo` 在透明背景上仍绘制 `--omx-avatar-ink`（白色/深黑）底层粗描边，出现刺眼的贴纸白边/黑边。
3. **尺寸与占位偏大**：侧栏 Bot 行 `22px`（配 `gap: 7px`）、检查面板头 `28px` / 设置预览 `48px`、选择器预览 `72px` / 网格 `34px`（`44px` 格子）、群聊/抽屉/提及 `18px`、工具卡片 `22/20px`，压缩了名称与副标题空间。

## 2. 方案设计与关键决策

| 决策项 | 设计方案 | 取舍与依据 |
|---|---|---|
| 去除背景容器 | `.omx-avatar` 与 `.omx-bot-avatar` 使用 `background: transparent`，移除 `border-radius` 与 `overflow: hidden`；移除 `.omx-avatar-preview` 的 `border-radius` | 保留 `.omx-avatar`、`omx-avatar-preview` 类名及 `data-*` 属性，兼顾无背景纯图标与既有选择器契约；保留深色主题黑色系提亮与 `18%` 主前景极细轮廓，确保 19 色在亮暗底均可辨 |
| 透明表面描边收敛 | `Line`（天线/嫩芽/耳机横梁）与 `halo` 移除 `av-ink-line` 底层粗描边，仅保留主题色主线；`headphones` 耳罩增加 `av-outlined`；`.av-outlined` 改为 `18% label-primary / 0.8px`；`glasses` 位于主体内部保留 `av-ink-line` | 消除天线、嫩芽、光环悬空于透明背景时的白边/黑边杂边，同时保留主体内部细节对比度与全量 `av-*` 样式类名覆盖 |
| 内容感知紧密画布 | 在 `avatar-shapes.js` 为 8 种形态登记精确 `bounds`，导出 `AVATAR_VIEWBOX_PAD = 2` 与 `computeAvatarViewBox(shape, accessory, outfit)`；`BotAvatar` 使用经过紧凑 LOD 过滤后的实际 `accessory` 与 `outfit` 计算中心对齐正方形 `viewBox` 并设置 `style={{ width: size, height: size }}` | 不改 `avatar.js` 存储编码（`g1:...`）及种子派生规则，不产生数据迁移或破坏工具契约；正方形居中取框使侧栏所有 Bot 图标列绝对对齐且主体填充率提升至约 93%–95% |
| 紧凑尺寸阶梯与 LOD | `AVATAR_COMPACT_MAX` 由 `24` 调整为 `20`；新尺寸阶梯为 `14 / 16 / 18 / 24 / 28 / 40 / 52`：侧栏 Bot 行 `18px`（`.omx-bot-session` `gap: 6px`），群聊成员条/消息头/抽屉列表/提及补全 `16px`，群聊事件行 `14px`，工具卡 `createBot 18px / delegate 16px`，检查面板头 `24px`、设置预览 `40px`，选择器预览 `52px`、格子图标 `28px`（格子 `40px`） | 侧栏与紧凑列表（`<= 20px`）继续隐藏换装与细碎配饰保持锐利；检查面板头 `24px` 配合紧密画布可清晰呈现完整细节并比原 `28px` 更省纵向空间 |

## 假设

1. 将 `.omx-avatar` 改为透明背景后，依托暗色主题提亮规则与 `.av-body` / `.av-outlined` 的 `18% label-primary` 极细描边，全部 19 种内置色彩在亮/暗两种主题背景上均保持足够可辨度，不会丢失边缘。
2. 使用按实际启用配饰与换装边界计算的居中正方形 `computeAvatarViewBox`，全部 8 × 8 × 5 组合均不会在任一边被裁切，且无配饰裸体形态（`none` / `none`）的画布边长均严格小于原 `100`（`< 92`）。
3. 侧栏头像由 `22px` 收紧至 `18px` 且网格由 `24px` 阈值调至 `20px` 后，所有既有选择器、交互逻辑与工具卡片测试契约保持完整。

## 证伪方式

1. 运行 `corepack pnpm --filter omnimux-bots test`（含 `avatar.test.js`、`avatar-art.test.js`、`BotToolViews.test.js`、`bot-team-ui.e2e.test.js`、`group-chat-ui.e2e.test.js`）与 `node ui-demo/bot-avatar-silhouette/build.mjs --check`，任一失败即证伪。
2. 通过 `avatar-art.test.js` 对 8 种形态 `bounds` 与 `path` 数值极值比对、全量组合 `viewBox` 无 `NaN`/无裁切正方形断言、CSS 透明背景与无外轮廓白边断言检验算法与渲染正确性。
3. 在真实 Chromium（`1440×900` 亮/暗主题及 `390×844` 窄屏）中检查重建后的 `ui-demo/bot-avatar-silhouette-demo.html`，核验计算样式 `backgroundColor === rgba(0, 0, 0, 0)`、`borderRadius === 0px`、`svg.getBoundingClientRect()` 精确命中 `16 / 18 / 24 / 28 / 40 / 52`、天线/光环零 `av-ink-line` 杂边且 390px 无横向溢出。

## 旧标准变更

- `plugins/plugins/omnimux-bots/src/client/avatar-art.test.js` :: `every variant, accessory, outfit, and eye renders at full size without throwing`
  - 原断言：`assert.match(html, /<svg[^>]*viewBox="10 2 100 100"/)`，锁定旧的固定留白 `10 2 100 100` 画布。
  - 变更理由：本次优化的核心是将固定留白画布改为按形态与启用配饰/换装动态收紧的 `computeAvatarViewBox(shape, accessory, outfit)`，消除四周无效边距并增大图标实际视觉占比。
  - 新期望证据：断言 `<svg>` 的 `viewBox` 严格等于 `computeAvatarViewBox(AVATAR_SHAPES[variant], accessory, outfit)`、为有限正正方形、包含所有预期渲染元素且无 `NaN`/`undefined`，并且所有无配饰无换装形态（`accessory: 'none', outfit: 'none'`）的 `viewBox` 边长均 `< 92`。
