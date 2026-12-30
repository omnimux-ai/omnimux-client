# SectionFormModal 弹窗布局与色块交互精修（#1584）

## 问题描述

「新建分组」与「重命名分组」弹窗（`SectionFormModal`）存在以下视觉与交互问题：

1. 未传入 `titleIcon` 时，`ModalDialog` 将 `overflow: auto` 挂在外层 `.content` 容器上；`.omx-bot-swatches` 无内边距，`::after` 热区与选中环向外溢出约 6px，导致短表单出现整条多余竖向滚动条并裁剪选中环左下缘。
2. `data-color='none'` 色块仅设置透明背景与浅边框，在暗色弹窗表面上易被误认为深灰色实体色块。
3. 选中色块的内环间隔使用了 `--dsw-alias-bg-base`，在弹窗 `--dsw-alias-bg-layer-2` 表面上形成明显黑边。
4. 关闭按钮采用带边框的旧式弹窗壳样式，且输入框未声明 `data-modal-autofocus`，打开弹窗时焦点停留在右上角关闭按钮。
5. 色块 `aria-label` 在中文界面下仍拼接英文颜色键名且缺少 `title` 提示与当前已选颜色文案。

## 改动范围

- `plugins/plugins/omnimux-bots/src/client/commands.jsx`：`SectionFormModal` 传入 `titleIcon`（新建使用 `FolderPlusGlyph`，重命名使用 `FolderLayersGlyph`）与 `className="omx-bot-section-dialog"`，输入框声明 `data-modal-autofocus=""`，颜色行增加实时已选颜色文案，全部色块改为本地化 `aria-label` 与 `title`。
- `plugins/plugins/omnimux-bots/src/client/styles.css`：收敛 `.omx-bot-swatch` 为 `24px` 并补充过渡与减少动态效果守卫，`.omx-bot-swatches` 预留 `6px 6px 8px` 内边距吸收选中环与点击热区，选中内环底色改为 `--dsw-alias-bg-layer-2`，为 `.omx-bot-swatch[data-color='none']` 与 `.omx-bot-ctx-swatch[data-color='none']` 增加 `-45deg` 斜杠标识与 `--dsw-alias-border-l3` 边框，补齐 `.omx-bot-section-dialog` 外边框与表单间距。
- `plugins/plugins/omnimux-bots/src/client/sidebar-pinned-orca-align.e2e.test.js`：新增回归测试覆盖以上契约。

## 回归验证

### 新建分组弹窗布局与色块交互精修

- 输入范围：`SectionFormModal` 在新建与重命名模式下渲染的 6 个分组色块（默认无色、蓝色、橙色、绿色、紫罗兰、玫瑰）、名称输入框、关闭按钮与弹窗样式表。
- 性质：弹窗使用无边框 ghost 关闭按钮与标题图标头部，输入框声明 `data-modal-autofocus` 自动聚焦，全部色块使用本地化 `aria-label` 与 `title` 并实时展示当前选中颜色文案，色块容器预留不少于 6px 内边距吸收选中环与点击热区，选中内环使用 `--dsw-alias-bg-layer-2`，无色色块在弹窗与右键分组菜单中均带 `-45deg` 斜杠标识，弹窗声明 `--dsw-alias-border-l2` 外边框。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/sidebar-pinned-orca-align.e2e.test.js`
- 撤回后失败：撤回 `commands.jsx` 与 `styles.css` 后执行 `node --test --test-name-pattern "SectionFormModal polish" plugins/plugins/omnimux-bots/src/client/sidebar-pinned-orca-align.e2e.test.js`，返回退出码 1，`AssertionError: SectionFormModal must render with .omx-bot-section-dialog class`。
- 恢复后通过：恢复 `commands.jsx` 与 `styles.css` 后执行同一命令，返回退出码 0（1/1 pass），`omnimux-bots` 全量测试 1019/1019 pass（0 fail, 0 skip）。

兄弟路径排查：同步为右键分组菜单色块 `.omx-bot-ctx-swatch[data-color='none']` 补齐斜杠与边框；核对 `BotAvatarPopover.jsx` 与 `inspector.jsx` 的 `.omx-bot-swatch` 用法，两者不包含 `none` 选项且共享统一的 `24px` 尺寸、内边距留白与 `--dsw-alias-bg-layer-2` 选中内环。

## 免调研声明

本次改动属于单弹窗（`SectionFormModal`）既有设计令牌与无障碍缺陷修复，仅复用仓库现有 `ModalDialog` `titleIcon` 头部规范、`data-modal-autofocus` 焦点契约与已有中文颜色词条，不引入新依赖、新协议或跨模块架构调整，因此豁免开源对标调研。
