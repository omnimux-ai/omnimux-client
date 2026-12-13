# 规格：内容发布页左侧账号栏与分段控件 UI 精细化打磨 (Issue #913)

## 背景与目标

当前 `omnimux-social` 内容发布工作区（「撰写内容」页签）在宿主黑白灰单色主题下存在以下视觉层级与控件一致性问题：
1. **双重刺眼纯白框线**：`omnimux` 宿主将 `--dsw-alias-brand-primary` 映射为深色模式纯白主字色，而 `dsh-ui-kit` 的 `<Button variant="ghost" aria-pressed="true">` 自带 `inset 0 0 0 1px` 内描边。`批量设置` 按钮、分段控件（`作品类型`、`封面`、`CoverCropModal` 比例预设）及左侧选中账号条目在激活态同时叠加 `border-color: var(--dsw-alias-brand-primary)` 与 ghost 内阴影，出现过亮双层白框。
2. **重复 CTA 与空态嵌套框线**：0 账号状态下，左栏顶部右上角有描边按钮 `+ 选择账号`，下方空态框内又有纯白主按钮 `选择账号`，同一张窄卡内出现两个完全同义的操作入口；同时空态区（`.omnimux-social-pub-rail-empty`）在 `card-fill` 边框容器内部再套一层深底虚线圆角框，造成「框中套框」且与右侧媒体上传虚线卡槽视觉打架。
3. **左栏头部排布与零值重复提示**：`发布账号` 标题与 `共 0 个账号` 纵向堆叠，右侧按钮顶部对齐导致垂直留白失衡；右侧上下文栏在 0 账号时仍输出 `同步作用于 0 个账号`。
4. **顶部二级页签与表单控件几何收敛**：`撰写内容 | 发布记录` 使用 `size="sm"`（28px / 12px）偏窄紧；`textarea`、`tag-box` 与 `switch-row` 圆角为 `12px`、高度与相邻 `32px` 的 `DropdownSelect` 不齐平，且底部操作栏带有多余阴影。

本任务在不改动业务数据流、接口契约与宿主单色 Token 体系的前提下，通过视觉减法与几何/态序统一提升内容发布页的整体工艺与层次感。

### 明确范围
1. **左栏 `发布账号` 头部、动作唯一性与无框空态**：
   - 标题行采用行内布局：左侧标题 `发布账号`；仅在 `selectedAccounts.length > 0` 时展示紧凑圆形计数徽章（带完整无障碍 `aria-label`）并在右上角展示 `+ 选择账号` 次级入口。
   - 0 账号时隐藏顶部右上角 `+ 选择账号` 与重复零值计数，由下方居中无框空态（22px 线性图标 + `尚未选择账号` + 简短说明 + 主色 `选择账号` 按钮）承担唯一 `[data-open-account-drawer="true"]` 行动点。
   - 保留 `批量设置` 范围切换按钮与底部分隔 hairline（`.omnimux-social-pub-rail-divider`），清除幽灵按钮 `box-shadow` 与纯白描边，改用 `--dsw-alias-interactive-bg-active` 填充 + `--dsw-alias-border-l2` 边框区分选中态（兼容亮/暗双主题）。
   - 左侧账号列表项改用透明静态底色 + hover 微高亮 + 选中 `--dsw-alias-interactive-bg-active` 与 `--dsw-alias-border-l2`，并同步修正头像右下角平台徽标抠边色以消除白底/黑底缺口违和感；「已自定义」标签去重加粗并降低视觉抢眼度。
2. **分段控件与二级页签对齐**：
   - `PublishHubTab.jsx` 的顶部二级页签 `Tabs` 切换为 `size="default"`（32px 高、13px 字号、8px/6px 同心圆角）。
   - `.omnimux-social-seg-group` 与 `.omnimux-social-crop-presets` 容器使用 `--dsw-radius-sm`（8px）与 `--dsw-alias-border-l1` 细边；其内部 `.omnimux-social-seg-btn` 强制 `box-shadow: none`（消除 `Button` ghost `[aria-pressed="true"]` 内描边），并在 Portal 弹窗 `.omnimux-social-crop-presets` 下同样生效。
3. **右侧上下文栏与表单控件几何打磨**：
   - `selectedAccounts.length === 0` 且处于批量设置时，右侧上下文栏省略 `同步作用于 0 个账号`。
   - `.omnimux-social-pub-form` 调整内边距与字段间距（`18px 20px`、`gap: 16px`）；`.omnimux-social-pub-footer` 移除多余 `box-shadow`，与外层卡片贴合。
   - `.omnimux-social-textarea`、`.omnimux-social-tag-box`、`.omnimux-social-switch-row` 统一为 `var(--dsw-radius-sm)`（8px）圆角与 hover/focus 边框过渡；`.omnimux-social-switch-row` 最小高度对齐 `32px`；`.omnimux-social-dropzone` 与 `.omnimux-social-cover-empty` 虚线边框收敛为 `1px dashed`。

### 非目标
- 不修改 `dsh-ui-kit` 共享包、DSH 宿主主题定义或 `omnimux` 主插件 CSS。
- 不修改媒体上传卡槽、视频/封面填充卡片交互（避开并行 PR #908 改动区间）。
- 不新增未请求的字段、文案变更或删改既有国际化键名（保持 `zh`/`en` 键 100% 对等）。

## 既有先例与设计对齐
- 设计 Token 真源：`app/deepseek-harness/packages/client/ui-theme/src/styles/design-platform.css`（Light 模式下 `--dsw-alias-bg-layer-1/2/3` 均为纯白，选中态需使用 `--dsw-alias-interactive-bg-active` 保障双主题可读性）。
- 共享组件规范：`plugins/packages/dsh-ui-kit/README.md`（32px 控件基准、8px 控件圆角、`Tabs`、`Button`）。
- 既有测试选择器与回归约定：`publish-split-layout.test.js`（保留 `.omnimux-social-stage .omnimux-social-pub-batch-btn`、`SearchField` 在选中账号后渲染）、`ui-simplify.test.js`（保留 `.omnimux-social-seg-btn[data-active="true"]:hover:not(:disabled):not([aria-disabled="true"])`）、`ui-audit-p0.test.js`（字号 `>= 12px`、零 `·` 中点、零裸色）。

## 验证与验收计划
1. **高保真 HTML 对比演示与浏览器检查**：编写包含改前/改后、亮/暗主题、0 账号/多账号/单号微调/搜索空态的独立 HTML 演示，通过真实 Chromium 浏览器在 `1440x900` 与 `390x844` 亮暗双主题截图并审视。
2. **构建后产物浏览器验收**：构建插件后在真实 Chromium 中渲染 `omnimux-social` 真实样式与组件，校验亮暗双主题与桌面/窄屏下 `[data-open-account-drawer="true"]` 唯一性、`getComputedStyle` 无 `box-shadow` 与非纯白选中边框、零横向溢出与对比度达标，并审视截图。
3. **单元、端到端与仓内门禁**：新增 `publish-split-layout.test.js` 与 `social-stage.e2e.test.js` 回归用例，运行 `build:all`、`omnimux-social test`、`verify:dsw-tokens`、`verify:stages`、`test:ui`、`guard:popover`、`lint:i18n`、`verify-anti-slop`、`bundle-lock` 与 `workspace-check`。

## 假设
- 通过提升 `.omnimux-social-stage .omnimux-social-pub-batch-btn` 与 `.omnimux-social-seg-btn`（含 `[aria-pressed="true"]` 态）的样式优先级并显式重置 `box-shadow: none`，可在不改动 `dsh-ui-kit` 的情况下完全消除双层白框。
- 仅在 `selectedAccounts.length > 0` 时显示顶部 `+ 选择账号` 与数字计数，并将 0 账号空态主按钮保留为唯一 `[data-open-account-drawer="true"]` 入口，不会破坏既有测试流程。

## 证伪方式
- 在真实 Chromium 中检查 `getComputedStyle(batchBtn).boxShadow`、`getComputedStyle(segBtn).boxShadow` 及边框色：若仍存在非 `none` 内阴影或高饱和纯白边框，即证伪样式覆盖假设。
- 运行 `omnimux-social` 全部单测、E2E 与全仓静态门禁：若任一既有测试因文案/选择器调整失败，或新回归测试未能捕获重复按钮/样式退化，即证伪兼容性与回归覆盖假设。

## 回归验证

### 左栏标题换行与选中态「已自定义」标签对比度

- 输入范围：`omnimux-social` 内容发布页左栏样式表 `STYLES`，覆盖窄列宽与长文案下的 `.omnimux-social-pub-rail-head` / `.omnimux-social-pub-rail-title` 布局，以及亮暗双主题选中账号项 `.omnimux-social-pub-rail-item[data-active="true"] .omnimux-social-pub-custom-tag` 的表面与文字对比度。
- 性质：左栏头部须声明 `flex-wrap: wrap;` 且标题保持 `white-space: nowrap;` 避免单字折行；选中账号项内的「已自定义」标签须使用 `var(--dsw-alias-bg-layer-1)` 背景与 `var(--dsw-alias-label-primary)` 主字色，避免在 `interactive-bg-active` 选中底上与相邻底色混融。
- 属性用例：`plugins/plugins/omnimux-social/src/client/publish-split-layout.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux-social/src/client/publish-split-layout.test.js`，4 项测试 3 通过 1 失败，报错 `AssertionError [ERR_ASSERTION]: rail header must wrap gracefully on narrow viewports or long locale copy`，退出码 1。
- 恢复后通过：恢复 `plugins/plugins/omnimux-social/src/client/styles.js` 后重跑同一命令，4 项测试全部通过（`pass 4, fail 0`），退出码 0。
