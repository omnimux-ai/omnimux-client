# 社媒运营页头就绪态移除文字并保留圆点提示

## 假设

在 `plugins/plugins/omnimux-social/src/client/SocialStage.jsx` 的 `resolveHeaderBadge` 中，当 `overview.sidecar?.running` 为真时，页头在「社媒运营」标题旁渲染 `.omnimux-social-status-dot[data-tone="success"]`，同时包含 `7px` 绿色圆点与可见文案 `<span>{t('statusRunning')}</span>`（中文「内核就绪」、英文 `Engine Ready`）。在常态运行下该常驻文字造成页头视觉冗余，用户已明确要求移除「内核就绪」文本元素，仅保留绿色状态圆点并以悬停提示承载状态说明。

由于 `dsh-ui-kit` 的 `PageHeader.module.css` 在 `.pageHeader` 上声明了 `-webkit-app-region: drag`，仅保留裸圆点会导致 Electron 窗口拖拽层吞没鼠标悬停事件，且 `7px × 7px` 命中面积过小。因此将就绪态替换为带 `data-icon-only="true"`、`role="status"`、`aria-label={runningLabel}` 的容器，外层包裹复用自 `@deepseek-ai/dsh-client-ui-primitives` 的 `<Tooltip label={runningLabel} side="right" delayMs={240} portal>`（不叠加原生 `title` 属性以免双提示），并在 `styles.js` 中为 `.omnimux-social-status-dot[data-icon-only="true"]` 设置 `justify-content: center; padding: 5px; margin: -5px; border-radius: 999px; -webkit-app-region: no-drag;`，即可在不改变圆点 `7px` 视觉尺寸与标题 `8px` 间距的前提下，提供 `17px × 17px` 可悬停热区并保持全部非运行态 `<Badge>` 文案、`EnvSettingsDrawer` 内 `RuntimeEnvTab.jsx` 的状态文字及 `locales.js` 词条不变。

## 证伪方式

在仓外独立 HTML 预览页加载真实 `styles.js` 与 `dsh-ui-kit` 样式模块，于隔离 `ego-browser` 任务空间验证 `1280×800` 与 `390×844`、深浅双主题下的页头渲染、悬停提示、非运行态文案及抽屉状态文字，并将结构化记录落盘到 `docs/evidence/social-header-status-dot-only-qa.json`。随后新增 `plugins/plugins/omnimux-social/src/client/header-status-dot.e2e.test.js` 校验真实浏览器 DOM 几何（圆点 `7×7`、热区 `17×17`、距标题 `8px`、垂直居中、`-webkit-app-region: no-drag`、无横向溢出）与 React `SocialStage` 渲染契约（中英文就绪态无可见文字且 `Tooltip` 参数正确、非运行态仍展示徽章文字、抽屉仍显示「内核就绪」），并运行 `omnimux-social` 全量测试及 UI 静态门禁。若任一视口出现文字残留、热区或间距偏差、悬停被裁剪、`webkitAppRegion` 仍为 `drag`、非运行态或抽屉丢失文案、或现有门禁失败，即证伪上述假设。

## 免调研声明

本改动属于 L1 单组件 UI 微调，直接复用仓内既有 `@deepseek-ai/dsh-client-ui-primitives` 的 `Tooltip` 组件（同插件 `DeviceCard.jsx`、`DeviceTable.jsx` 与 `DevicesTab.jsx` 已采用）及 `.omnimux-social-status-dot` 样式，不新增依赖、架构变更或公共契约修改。

## 旧标准变更

- `plugins/plugins/omnimux-social/src/client/ui-simplify.test.js` :: `converges header chrome, StatBar strips, card pills, disclosures, and modals across all 5 workspaces`
  原断言要求页头绿点可见文本包含 `zh.statusRunning`；按用户确认的页头去文字方案，改断言页头仅展示无可见文字的绿色圆点（`data-icon-only="true"`、`role="status"`、`aria-label === zh.statusRunning`）且页头不含 `zh.statusRunning` 可见文本。
- `plugins/plugins/omnimux-social/src/client/ui-simplify.test.js` :: `keeps overview status badge healthy when /accounts returns 500 and distinguishes server errors from offline errors on /overview`
  原断言用 `host.textContent.includes(zh.statusRunning)` 间接探测运行态；改直接断言页头存在 `header .omnimux-social-status-dot[data-tone="success"][data-icon-only="true"]` 且 `aria-label === zh.statusRunning`、可见文本为空。
- `plugins/plugins/omnimux-social/src/client/runtime-bootstrap.e2e.test.js` :: `auto-starts stopped sidecar once when opening SocialStage with discovered runtime and hides setup banner cleanly`
  原断言用 `host.textContent.includes(zh.statusRunning)` 探测自动拉起完成；改断言页头渲染仅圆点状态（`aria-label === zh.statusRunning` 且无可见文字），并补测打开环境设置抽屉后 `RuntimeEnvTab` 仍显示 `zh.statusRunning`。
