# 常用提示词底栏图标优化

## 假设

1. 将底栏常用提示词触发按钮原先的通用气泡图标，替换为原创设计的 `24x24` 圆角外框（右下留白）+ 居中 `T` + 右下斜向铅笔轮廓图标（默认 `16px`），可更直观地传达「文本提示词与快捷编辑」语义，且在 `28x28` 圆形按钮内与相邻底栏图标的视觉体量和笔触粗细保持一致。
2. 新图标全部采用本仓原创几何 SVG 路径（`fill="none"`、`stroke="currentColor"`、`aria-hidden="true"`），不含任何第三方标识、样式类名或复制路径，在亮色与暗色双主题下均自动跟随 `--dsw-alias-label-*` 前景色保持清晰对比度。

## 证伪方式

1. 视觉与主题对比反证：在隔离真实浏览器（深色与浅色主题）中挂载真实 `QuickPromptsTrigger` 组件并截取常驻与放大对照图，若图标线条模糊、笔画粘连、偏心截断或与相邻底栏按钮体量失调，即证伪假设 1。
2. 契约与原创性反证：运行 `node --test --test-force-exit plugins/plugins/omnimux-assets/src/client/quick-prompts.e2e.test.js` 校验触发按钮内 SVG 具有 `viewBox="0 0 24 24"`、`width="16"`、`height="16"`、`aria-hidden="true"`、4 条 `<path>` 且不含任何 `id` 或 `libtv` 类名；同时通过 `verify-dsw-tokens.mjs`、`scan-ui-gates.mjs` 和 `auto-qa-gate.mjs`，任一失败即证伪假设 2。
