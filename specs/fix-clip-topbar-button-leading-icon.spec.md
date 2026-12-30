# 修复剪辑顶栏“存为配方”和“AI 剪辑”按钮脱离外层壳时图标与文字换行

## 背景与根因

- `ClipExportRecipeButton` 和 `ClipAiEditButton` 原先在 `dsh-ui-kit` `<Button>` 内手包 `<span className="omnimux-clip-*-content">`，其 `display: inline-flex; align-items: center; gap: 5px;` 仅定义在外层 `styles.js` 的 `.omnimux-clip-stage` 选择器下。
- 在脱离 `.omnimux-clip-stage` / 未注入 `styles.js` 的预览或复用场景中，Tailwind 的 `svg { display: block; }` 会让图标独占一行，把文字挤到第二行。

## 修复内容

1. `ClipExportRecipeButton.tsx` 与 `ClipAiEditButton.jsx` 改为使用 `dsh-ui-kit` `<Button>` 原生 `leadingIcon` 属性（`compact` 模式传 `null` 而非 `false`，避免 `<Button>` 误渲染空文字包裹节点）。
2. 从 `styles.js` 删除已废弃的 `.omnimux-clip-*-content` 规则，并将图标着色选择器对齐到 `.omnimux-clip-ai-edit svg`。
3. 在 `apple-hig.css` 直接为顶栏 `.omnimux-clip-ai-edit` / `.omnimux-clip-export-recipe` 声明 `display: inline-flex; align-items: center; justify-content: center; gap: 5px;` 与图标色，并在紧凑/非全屏及窄容器规则中补充隐藏 `dsh-ui-kit` 标签包裹 `> span:has(.omnimux-clip-*-label)`，确保 28×28 纯图标折叠态不留多余占位。

## 回归验证

### 顶栏按钮前置图标契约与外层壳解耦

- 输入范围：`ClipExportRecipeButton.tsx`、`ClipAiEditButton.jsx`、`styles.js` 与 `apple-hig.css`。
- 性质：两个按钮均通过 `leadingIcon` 传递图标且不含废弃的 `.omnimux-clip-*-content` 包裹层；`compact` 模式传 `null`；`apple-hig.css` 直接提供横向对齐和图标色，不再依赖 `.omnimux-clip-stage`。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/apple-hig-clip.test.js`
- 撤回后失败：若撤回本次修改，两个组件重新出现 `.omnimux-clip-*-content` 包裹层，脱离 `styles.js` 后缺少横向 flex 布局与图标色。
- 恢复后通过：运行 `node --test plugins/plugins/omnimux-clip/src/client/apple-hig-clip.test.js plugins/plugins/omnimux-clip/src/client/apple-hig-clip.e2e.test.js plugins/plugins/omnimux-clip/src/recipes/extract.test.js` 合计 18/18 通过（退出码 0）。

### 脱离外层壳时单行水平排布与紧凑折叠几何

- 输入范围：8 组原有全屏/非全屏/窄屏/画布夹具以及新增 `detached-1440`（无 `.omnimux-clip-stage`、不加载 `styles.js`、启用 Tailwind `svg { display: block; }`）。
- 性质：`detached-1440` 下“存为配方”和“AI 剪辑”高度均为 28px，图标与文字垂直中心偏差 ≤ 2px 且图标位于文字左侧不重叠；非全屏与紧凑模式下仍折叠为 28×28 居中图标。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/apple-hig-clip.e2e.test.js`
- 撤回后失败：若撤回本次修改，在 `detached-1440`（`svg { display: block; }` 且无 `.omnimux-clip-stage`）下按钮内图标独占一行，触发 `iconMidY` 与 `labelMidY` 垂直堆叠断言失败。
- 恢复后通过：运行 `node --test plugins/plugins/omnimux-clip/src/client/apple-hig-clip.test.js plugins/plugins/omnimux-clip/src/client/apple-hig-clip.e2e.test.js plugins/plugins/omnimux-clip/src/recipes/extract.test.js` 合计 18/18 通过（退出码 0）；真实构建产物浏览器 E2E `nonfullscreen-icon-tooltips.e2e.test.mjs` 3/3 通过。
