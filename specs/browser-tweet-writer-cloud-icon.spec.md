# 浏览器推文助手专用接口角标替换为极简云端图标

## 背景

PR #539 已完成浏览器插件 X (Twitter) 助手按场景精准分流接入 OmniMux `x-tweet-writer` 云端接口，并在命中专用接口的菜单项右侧展示文字胶囊角标（中文 `推文专用` / 英文 `Tweet AI`）。在实际 270px 菜单面板视觉对比中，文字胶囊在中文长项标题旁显臃肿，容易分散注意力。

根据用户最终拍板，将命中 `x-tweet-writer` 菜单项的文字胶囊统一替换为 **方案 A：极简描边云端图标**（纯色线条图标，去边框与胶囊背景），悬停联动高亮并保留中英文可访问标签与 `title` 悬停提示。

## 假设

- 分流路由、Hub `tweetWriter` 服务接口、Bridge RPC 协议、Fail-Loud 报错枚举及 `POST_NEW` 草稿动态显隐规则保持完全不变。
- `routing.ts` 导出无边框 14x14 单色描边云端 SVG 常量 `DEDICATED_CLOUD_ICON_SVG`（仅使用 `currentColor`，不含任何紫色或额外装饰元素），同时将 `DEDICATED_BADGE_LABEL` 更新为语义更准确的悬停与可访问说明文本（中文 `OmniMux 云端推文接口` / 英文 `OmniMux Cloud Tweet Engine`）。
- 菜单项右侧 `omnimux-copilot-menu-item__badge` 改用 20x20 无边框图标槽，静止态为低对比度浅色 `rgba(255, 255, 255, 0.56)`，整行菜单项 `hover` 时亮显至 `#ffffff`，并以 `role="img"`、`aria-label` 与 `title` 向屏幕阅读器与指针悬停暴露双语提示，不含中点 `·` 字符。

## 新用户基线

- 新用户无需任何额外设置，只要满足既有的 `x-tweet-writer` 触发条件（账号登录、密钥可用或首页热帖种子就绪），菜单下拉即可看到简洁的云端图标标识，鼠标悬停可看到中文 `OmniMux 云端推文接口` 或英文 `OmniMux Cloud Tweet Engine` 提示。
- 在 `POST_NEW` 输入草稿文本后，菜单立即隐藏云端图标并无缝回到 `session` 本地会话模型补全，UI 表现与路由状态保持完全一致。

## 范围

- `ui-demo/browser-tweet-writer-badge-demo.html`：将 After 改造后菜单与全场景网格中的胶囊文字替换为方案 A 极简描边云端图标，Before 保留原 `推文专用` / `Tweet AI` 胶囊文字用于清晰前后对比，并覆盖亮/暗主题、中英文与 375px 窄屏验证。
- `plugins/plugins/omnimux-browser/extension/src/content/twitter-copilot/routing.ts`：导出 `DEDICATED_CLOUD_ICON_SVG` 并更新 `DEDICATED_BADGE_LABEL`。
- `plugins/plugins/omnimux-browser/extension/src/content/twitter-copilot/menu.ts`：渲染 `<span class="omnimux-copilot-menu-item__badge" data-engine="tweet-writer" role="img" aria-label="..." title="...">` 包裹纯色 SVG，避免未安全内容插入，保持纯静态常量图标输出。
- `plugins/plugins/omnimux-browser/extension/src/content/twitter-copilot/styles.css`：将 `.omnimux-copilot-menu-item__badge` 从胶囊改为 20x20 无边框单色图标槽，静止 `rgba(255, 255, 255, 0.56)`、菜单项 `:hover` 联动 `#ffffff`，固定 SVG 14x14 尺寸。
- `plugins/plugins/omnimux-browser/extension/tests/twitter-copilot-routing.spec.ts`：更新既有角标 DOM 断言为云端 SVG、双语 `aria-label`/`title`、`role="img"` 与 `data-engine="tweet-writer"`，并保留 `acorn` 可解析的纯 JS 语法。
- `docs/evidence/browser-tweet-writer-routing/`：刷新浏览器扩展全场景端到端截图与实测报告。

不做：不修改后端网关、不修改分流矩阵与错误映射、不新增对话 Agent 工具、不引入彩色/紫色装饰。

## 证伪方式

1. 若扩展编译产物或 DOM 仍渲染「推文专用」或「Tweet AI」文本胶囊，或角标内缺少 `<svg>`，单测与真实浏览器 E2E 立即失败。
2. 若菜单项悬停后图标计算颜色不是 `rgb(255, 255, 255)`，或 `POST_NEW` 填入草稿后云端图标数量不为 0，E2E 立即失败。
3. 若出现硬编码紫色、中点 `·` 字符或超过 270px 菜单宽度导致溢出/换行，演示页与 E2E 几何校验立即失败。

## 验收

- `ui-demo/browser-tweet-writer-badge-demo.html` 无头 Chromium 桌面暗色/亮色、草稿态、375px 窄屏视觉截图实测无溢出。
- 隔离 Chrome for Testing 加载本工作树编译后的未打包扩展，跑通 `REPLY_DETAIL`（含悬停亮显、多段输出与回退到 `session`）、`POST_NEW`（空草稿云端图标、`remake` 无 `spark`、有草稿清零图标）与 `POST_QUOTE`（375px 视口 + 402 Fail-Loud）。
- `corepack pnpm --dir plugins --filter omnimux-browser build`
- `corepack pnpm --dir plugins --filter omnimux-browser test`
- `corepack pnpm --dir plugins run build:all`
- `corepack pnpm --dir plugins check:boundaries`
- `corepack pnpm --dir plugins verify:product-baseline`
- `corepack pnpm --dir plugins verify:dsw-tokens`
- `corepack pnpm --dir plugins verify:plugin-load`
- `corepack pnpm --dir plugins test:plugin-load`
- `node scripts/bundle-lock.mjs && node scripts/workspace-check.mjs --check`
- `node plugins/scripts/verify-test-standard-declarations.mjs . origin/main`

## 旧标准变更

- `plugins/plugins/omnimux-browser/extension/tests/twitter-copilot-routing.spec.ts` :: `supports T27 nested home composer lookup, toggles POST_NEW badges in zh/en, and rejects orphan buttons`
  - 原用例断言命中专用接口菜单项的 `.omnimux-copilot-menu-item__badge` 文本内容为 `推文专用` / `Tweet AI`；按用户将视觉角标替换为纯图标的决策，保留同等严格的行为覆写校验，将文字断言替换为校验云端 `<svg>` 存在、`role="img"`、`data-engine="tweet-writer"` 及双语 `aria-label`/`title`（中文 `OmniMux 云端推文接口`、英文 `OmniMux Cloud Tweet Engine`），有草稿时角标数仍严格为 `0`。
