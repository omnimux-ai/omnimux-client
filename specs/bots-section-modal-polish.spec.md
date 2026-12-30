# SectionFormModal 弹窗布局与色块交互精修（#1584）

## 问题描述

「新建分组」与「重命名分组」弹窗（`SectionFormModal`）存在以下视觉与交互问题：

1. 未传入 `titleIcon` 时，`ModalDialog` 将 `overflow: auto` 挂在外层 `.content` 容器上；`.omx-bot-swatches` 无内边距，`::after` 热区与选中环向外溢出约 6px，导致短表单出现整条多余竖向滚动条并裁剪选中环左下缘。
2. `data-color='none'` 色块仅设置透明背景与浅边框，在暗色弹窗表面上易被误认为深灰色实体色块。
3. 选中色块的内环间隔使用了 `--dsw-alias-bg-base`，在弹窗 `--dsw-alias-bg-layer-2` 表面上形成明显黑边。
4. 关闭按钮采用带边框的旧式弹窗壳样式，且输入框未声明 `data-modal-autofocus`，打开弹窗时焦点停留在右上角关闭按钮。
5. 色块 `aria-label` 在中文界面下仍拼接英文颜色键名且缺少 `title` 提示与当前已选颜色文案。

## 改动范围

- `plugins/plugins/omnimux-bots/src/client/BotFolderCard.jsx`：导出共享 `SECTION_COLOR_KEYS` 映射供 `commands.jsx` 与 `SidebarContextMenu.jsx` 复用。
- `plugins/plugins/omnimux-bots/src/client/commands.jsx`：`SectionFormModal` 传入 `titleIcon`（新建使用 `FolderPlusGlyph`，重命名使用 `FolderLayersGlyph`）与 `className="omx-bot-section-dialog"`，输入框声明 `data-modal-autofocus=""`，颜色行增加实时已选颜色文案，全部色块改为本地化 `aria-label` 与 `title` 并复用 `SECTION_COLOR_KEYS`。
- `plugins/plugins/omnimux-bots/src/client/SidebarContextMenu.jsx`：改为从 `BotFolderCard.jsx` 导入共享 `SECTION_COLOR_KEYS`，移除重复定义。
- `plugins/plugins/omnimux-bots/src/client/styles.css`：保持 `.omx-bot-swatch` 为 `28px`、`gap: 12px` 与 `::after { inset: -6px }`（`border-box` 扣除 1px 边框后的 26px padding box 外扩 6px，实际命中热区 `38px × 38px`，相邻留 2px 间隙零重叠），`.omx-bot-swatches` 预留 `6px 6px 8px` 内边距吸收选中环与点击热区；悬停缩放使用 `:hover:not(:disabled):not(:active)` 避免覆盖按压 `scale(0.96)`，并在 `prefers-reduced-motion: reduce` 同步匹配同权重禁用缩放；选中内环改用 `--omx-swatch-ring-gap`（默认 `--dsw-alias-bg-layer-2`），并在 `.omx-inset-group-card` 与 `.omx-avatar-popover` 分别绑定各自容器底色；为 `.omx-bot-swatch[data-color='none']` 与 `.omx-bot-ctx-swatch[data-color='none']` 统一增加 `15px` 的 `-45deg` 斜杠标识与 `--dsw-alias-border-l3` 边框；补齐 `.omx-bot-section-dialog` 外边框与表单间距。
- `plugins/plugins/omnimux-bots/src/client/sidebar-pinned-orca-align.e2e.test.js`：导出 `SectionFormModal`，新增回归测试覆盖新建/重命名双模式、中/英双语、`doc.activeElement` 自动聚焦、右键菜单无色色块以及真实 Chromium 几何探针。

## 回归验证

### 新建分组弹窗布局与色块交互精修

- 输入范围：`SectionFormModal` 新建与重命名模式（中英文语言下的 6 个分组色块、名称输入框、标题图标、关闭按钮）、`SidebarContextMenu` 无色色块，以及 `styles.css` 对应的 `.omx-bot-swatches`、`.omx-bot-swatch`、`.omx-bot-ctx-swatch` 与容器内环变量。
- 性质：弹窗使用无边框 ghost 关闭按钮与区分新建/重命名的标题图标，打开时自动聚焦名称输入框，全部色块使用本地化 `aria-label` 与 `title` 并实时更新已选颜色文案；在真实 Chromium 中色块保持 `28px`、`::after` 命中热区为 `38px × 38px` 且相邻零重叠、无多余竖向滚动条、选中环无裁剪、弹窗与右键菜单无色色块均绘制 `::before` 斜杠且弹窗渲染 `1px` 外边框；兄弟容器按各自表面变量绑定 `--omx-swatch-ring-gap`，`prefers-reduced-motion` 悬停规则与主规则保持同权重。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/sidebar-pinned-orca-align.e2e.test.js`
- 撤回后失败：撤回 `commands.jsx` 与 `styles.css` 后执行 `node --test --test-name-pattern "SectionFormModal polish" plugins/plugins/omnimux-bots/src/client/sidebar-pinned-orca-align.e2e.test.js`，返回退出码 1（`AssertionError: SectionFormModal must render with .omx-bot-section-dialog class`）；仅撤回 `styles.css` 执行同命令同样返回退出码 1（`AssertionError: inspector card must scope --omx-swatch-ring-gap to card fill`）。
- 恢复后通过：恢复改动后执行同一命令返回退出码 0（1/1 pass），完整文件 `sidebar-pinned-orca-align.e2e.test.js` 5/5 pass，`omnimux-bots` 全量测试 1019/1019 pass（0 fail, 0 skip）。

兄弟路径排查：`BotFolderCard.jsx` 统一导出 `SECTION_COLOR_KEYS`；右键分组菜单 `.omx-bot-ctx-swatch[data-color='none']` 共享 `28px` 尺寸、`15px` `-45deg` 斜杠与 `--dsw-alias-border-l3` 边框；`inspector.jsx` 所在 `.omx-inset-group-card` 将 `--omx-swatch-ring-gap` 绑定为 `--dsw-alias-card-fill`，`BotAvatarPopover.jsx` 所在 `.omx-avatar-popover` 将 `--omx-swatch-ring-gap` 绑定为 `var(--dsw-specific-menu, var(--dsw-alias-bg-layer-2))`，两处多行调色板均保持 `28px + 12px` 间距与 `38px` 无重叠命中热区。

## 免调研声明

本次改动属于单弹窗（`SectionFormModal`）既有设计令牌与无障碍缺陷修复，仅复用仓库现有 `ModalDialog` `titleIcon` 头部规范、`data-modal-autofocus` 焦点契约与已有中文颜色词条，不引入新依赖、新协议或跨模块架构调整，因此豁免开源对标调研。
