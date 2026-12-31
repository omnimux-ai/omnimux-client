# 监控账号侧栏按平台折叠与全部折叠（#1779）

- 关联工单：#1779
- 范围：`plugins/plugins/omnimux-inspiration` 客户端侧栏（UI-Only）

## 背景与目标

在「账号监控」页签的左侧「监控账号」栏中，账号按平台分组纵向平铺展示；当监控账号达到十余个或横跨多个平台时，定位目标平台需要持续滚动。本需求在「监控账号」栏新增两项纯前端折叠交互：

1. **头部全部折叠 / 全部展开按钮**：位于 `.omnimux-rival-accounts-head` 右侧，使用 `dsh-ui-kit` `<IconButton variant="ghost" size="xs">`，只要当前可见平台分组数量大于 0 即常驻展示。
   - 至少存在一个展开分组时：显示 `ChevronsDownUp`（`14px`），`title` / `aria-label` 为 `全部折叠`（`Collapse all`），`data-collapsed-all="false"`。
   - 所有可见平台分组均已折叠时：显示 `ChevronsUpDown`（`14px`），`title` / `aria-label` 为 `全部展开`（`Expand all`），`data-collapsed-all="true"`。
   - 不设置 `aria-pressed`（图标与无障碍名称已明确表达下一步动作，避免双重语义及激活态边框）。
2. **按平台分组折叠 / 展开按钮**：每个平台分组标题栏包含：
   - 左侧旋转箭头 `ChevronDown`（`13px`），折叠态旋转 `-90deg`（遵循 `prefers-reduced-motion: reduce`）；
   - 中间平台名称 `.omnimux-rival-account-group-title`（**仅包含平台名称文本**，不混入数量，保持既有 DOM 断言兼容）；
   - 右侧账号数量 `.omnimux-rival-account-group-count`（`tabular-nums`，`margin-left: auto`，与顶部 `全部` 行右侧计数对齐）；
   - 无障碍属性：`aria-expanded={!collapsed}`、`aria-controls={collapsed ? undefined : panelId}`、`aria-label` 与 `title` 为 `折叠 {platform}` / `展开 {platform}`（`Collapse {platform}` / `Expand {platform}`）。
   - 按钮基于 `dsh-ui-kit` `<Button variant="ghost" size="xs" shape="default" staticScale>` 实现，内部仅含 `<span>` phrasing 元素，满足 `UI01` 与 `UI12a`。
3. **选中态折叠提示**：当某个已折叠平台分组包含当前单选账号 `selectedId` 时，该分组标题按钮挂载 `.has-selected`，展示左侧 `2px` 强调色指示条、柔和悬停底色与主文字色，防止用户丢失当前筛选位置。
4. **折叠态 DOM 与菜单收口**：折叠时卸载该平台的 `.omnimux-rival-account-group-items` 列表（不依赖 `[hidden]`，避免键盘 Tab 误入隐藏行与 `UI12b` 问题），并关闭当前打开的行级「更多」菜单（`setMenu(null)`）。折叠状态不影响右侧时间线的数据筛选。
5. **本地持久化**：折叠的平台键集合写入 `localStorage` 键 `omnimux-inspiration:rival-collapsed-platforms`。
   - 读取/写入均在 `try/catch` 内访问 `storage ?? globalThis.localStorage`，避免在无 origin 的 JSDOM 下抛出 `SecurityError`，异常时通过 `console.debug` 留痕。
   - 「全部展开 / 全部折叠」仅变更当前可见平台键集合（不误清因平台筛选而暂不可见的其他平台折叠记录）；结果集合为空时移除存储键。

## 9 态与跨环境要求

- **Default / Hover / Focus-Visible / Active / Selected-when-collapsed**：全部复用 `--dsw-alias-*` 语义令牌；焦点环使用 `outline-offset: -2px` 防止被滚动容器裁切。
- **Disabled / Empty / Error / Loading**：`groups.length === 0` 时不渲染头部全部折叠按钮；存储不可用或数据损坏时回退为空集合并记 debug 日志，不阻塞交互。
- **双主题与窄屏**：覆盖深色/浅色主题、`248px` 常规栏宽、`200px` 紧凑栏宽与 `390px` 窄屏视口，标题单行截断、零横向溢出。
- **国际化**：在 `locales.js` 中对称新增 4 组中英文文案，不含中点分隔符。

## 假设

在 `RivalAccountColumn` 中将平台折叠状态收敛为纯前端 `Set<string>` 并经由独立的 `rival-collapse.js` 工具安全持久化至 `localStorage`（`omnimux-inspiration:rival-collapsed-platforms`），同时将平台计数置于 `.omnimux-rival-account-group-title` 的兄弟 `<span>` 元素内并卸载已折叠分组的账号行节点，即可在不修改后端接口或 `ctx.tools`、不破坏既有 DOM 断言（平台标题文本、单选筛选与健康提示）、且兼容无 origin JSDOM 测试环境的前提下，完整实现按平台折叠与头部全部折叠/展开能力。

## 证伪方式

在真实 Chromium（`ego-browser` 与无头 E2E）及单测中验证以下现象：若点击单个平台标题未收起该平台账号或误收起其他平台、点击「全部折叠」未将按钮切换为「全部展开」并收起全部账号行、已选中账号所在平台折叠后缺少左侧强调色提示、重新挂载后折叠状态未从 `localStorage` 恢复、在 `localStorage` 抛错的 JSDOM 环境中渲染崩溃、`.omnimux-rival-account-group-title` 混入数字导致既有测试失败、折叠后行级「更多」菜单仍悬浮在页面上，或在深浅双主题与 `390px` / `200px` 窄宽下出现横向溢出或换行截断，即证明假设不成立，须修复后重验。

## 免调研声明

本任务属于 `omnimux-inspiration` 单插件内部的 `UI-Only` 交互增强，不新增运行时依赖、不改变后端 HTTP 路由、不涉及 `ctx.tools` 或跨包公共契约。视觉、图标与全部折叠切换语义严格沿用本仓 `DESIGN.md`（v3.0）令牌规范与 `omnimux-bots` 侧栏已合入的全部折叠/展开交互模式（`plugins/plugins/omnimux-bots/src/client/tree.jsx`），持久化键命名与容错方式沿用 `omnimux-inspiration` 既有 `localStorage` 规范。

## 回归验证

### 非数组持久化数据归一化守卫

- 输入范围：`rival-collapse.js` 的 `normalizeCollapsedPlatforms` / `readCollapsedPlatforms` 接收 `null`、字符串 `'x'`、JSON 对象 `'{"x":true}'`、`'null'` 与非法 JSON
- 性质：非数组持久化值一律归一化为空集合而不抛出异常
- 属性用例：`plugins/plugins/omnimux-inspiration/src/client/rival-collapse.test.js`
- 撤回后失败：临时将 `rival-collapse.js` 的 `if (!Array.isArray(raw)) return []` 替换为 `if (raw === null) return []` 后运行 `node --test plugins/plugins/omnimux-inspiration/src/client/rival-collapse.test.js`，退出码 `1`，`normalizes arrays by trimming strings, dropping invalid entries, and deduplicating in order` 报 `AssertionError [ERR_ASSERTION]`（`actual: ['x'], expected: []`）
- 恢复后通过：恢复该守卫后重跑同一命令，`7/7` 全部通过，退出码 `0`

### 空态折叠按钮隐藏与过滤态隐藏平台保留

- 输入范围：`RivalAccountColumn` 在 `accounts` 为空数组（`groups.length === 0`）与单平台筛选（仅 `tiktok`）切换全量账号时渲染
- 性质：当 `groups.length === 0` 时不渲染头部全部折叠按钮；单平台筛选下全部折叠再展开必须保留隐藏平台（`x`、`xiaohongshu`）的折叠状态
- 属性用例：`plugins/plugins/omnimux-inspiration/src/client/rival-account-collapse.e2e.test.js`
- 撤回后失败：临时将 `RivalAccountColumn.jsx` 的 `{groups.length > 0 ? (` 替换为 `{true ? (` 后运行 `node --test plugins/plugins/omnimux-inspiration/src/client/rival-account-collapse.e2e.test.js`，退出码 `1`，`monitored accounts column supports single-platform collapse, collapse-all/expand-all, selected indicator, and persistence (#1779)` 报 `AssertionError [ERR_ASSERTION]`（`actual: true, expected: false`）
- 恢复后通过：恢复该守卫后重跑同一命令，`2/2` 全部通过，退出码 `0`

兄弟路径排查：已核查同组件 `togglePlatform` 与 `toggleAllPlatforms` 均已通过 `collapsedRef` 在状态更新器外计算并同步写入 `localStorage`（避免 React StrictMode 重复写副作用），且两者均执行 `setMenu(null)`；样式层 `.omnimux-rival-accounts .omnimux-rival-account-group-toggle.has-selected` 及 `:hover` 态均锁定 `--dsw-alias-label-primary`。
