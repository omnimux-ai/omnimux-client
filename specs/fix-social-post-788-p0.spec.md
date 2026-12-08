# fix(omnimux-social): 修复 #788 后社媒插件 4 项 P0 缺陷

Closes #789

## 修复范围

1. **P0-1 语义对比度与深色开关对比修复** (`plugins/plugins/omnimux-social/src/client/styles.js`)：移除全部 7 处高饱和 `--dsw-alias-state-*-secondary` 底色，改用 `--dsw-alias-state-success-tertiary`、`--dsw-alias-state-warn-tertiary` 或 `color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%|12%, var(--dsw-alias-bg-layer-1|2))` 配合 `var(--dsw-alias-label-primary)` 文本及嵌套 `.omnimux-social-field-error` 字体兜底；将 `.omnimux-social-switch[aria-checked="true"] .omnimux-social-switch-thumb` 调整为 `var(--dsw-alias-bg-base)` 实心圆钮，解决 Light/Dark 双主题 WCAG AA 与 UI 控件 3:1 对比不达标问题。
2. **P0-2 窄屏抽屉宽度裁剪修复** (`plugins/plugins/omnimux-social/src/client/AccountInspectorDrawer.jsx`)：将 `width={440}` 改为 `width="min(440px, 100vw)"`，消除 `390px` 视口下抽屉左溢出截断。
3. **P0-3 跨平台作品类型不兼容陷阱修复** (`plugins/plugins/omnimux-social/src/client/PublishComposer.jsx`, `locales.js`)：当所选平台账号不支持当前批量作品类型（如 `xhs` 图文草稿新增仅支持视频的 `youtube` 账号）时，按 `effectiveEditorMode` 与 `compatibleEditorCaps` 驱动上传控件 `accept`、`multiple`、引导提示与媒体列表过滤（隐藏冲突图片缩略图），并提供内联 `data-mode-incompatible-notice` 提示及「切换为视频」「移出此账号」单步解决入口；仅在桌面文件选择器实际返回文件路径时才提交类型切换。
4. **P0-4 运行环境真实故障诊断透出** (`plugins/plugins/omnimux-social/src/client/RuntimeEnvTab.jsx`, `SocialStage.jsx`, `locales.js`)：提取并去重 `sidecar.lastError`（仅在 `!sidecar.running` 时）、`agent.problem` 与 `core.problem`，在 `SocialStage` 顶部异常横幅/安装引导条及 `RuntimeEnvTab` 驱动卡片内显式展示可读错误详情。

## 回归验证

### P0-1 状态色带与开关对比度回归

- 输入范围：来自 `app/deepseek-harness/packages/client/ui-theme/src/styles/design-platform.css` 的 Light 与 Dark 真实 CSS 变量表（并在无 submodule 浅克隆 CI 中回退至同一组固定色板快照），覆盖 `.omnimux-social-net-pill[data-tone="ok"|"error"]`、`.omnimux-social-cooldown-pill`、`.omnimux-social-toast[data-error="true"]`、`.omnimux-social-notice[data-tone="error"]`、`.omnimux-social-banner[data-tone="warn"|"error"]` 及 `.omnimux-social-switch[aria-checked="true"] .omnimux-social-switch-thumb`。
- 性质：`styles.js` 中不得残留任何 `--dsw-alias-state-(?:error|success|warn)-secondary`；Light 与 Dark 两种主题下，上述 7 个状态容器中主文案、说明文本及嵌套错误文本经过透明通道合成后的 WCAG 对比度均必须 `>= 4.5:1`，激活态开关滑块与轨道对比度必须 `>= 3.0:1`。
- 属性用例：`plugins/plugins/omnimux-social/src/client/post-788-p0.test.js`
- 撤回后失败：将 `.omnimux-social-toast[data-error="true"]` 临时撤回为 `background: var(--dsw-alias-state-error-secondary)` 后执行 `node --test plugins/plugins/omnimux-social/src/client/post-788-p0.test.js`，用例 1 于第 236 行失败：`AssertionError [ERR_ASSERTION]: Found saturated state-*-secondary references in styles.js: --dsw-alias-state-error-secondary (1 !== 0)`（exit code 1）。
- 恢复后通过：恢复修复后重跑 `node --test plugins/plugins/omnimux-social/src/client/post-788-p0.test.js`，输出 `tests 3 / pass 3 / fail 0 / skipped 0`（exit code 0）。
- 覆盖边界：JSDOM 单测校验源码规则与 CSS token 合成色值模型，实际浏览器层叠渲染与 `getComputedStyle` 视觉对比另由真实 Chromium 走查覆盖。

### P0-2 窄屏账号详情抽屉宽度回归

- 输入范围：`plugins/plugins/omnimux-social/src/client/` 下全部 JSX 客户端组件中的 `<Drawer ...>` 调用标签及其 `width` 属性字面量/表达式。
- 性质：客户端所有 `<Drawer>` 不得使用裸数字固定宽度（`width={数字}`）或未钳位的像素字符串（`width="数字px"`），且 `AccountInspectorDrawer.jsx` 必须使用 `width="min(440px, 100vw)"` 以适配 `390px` 视口。
- 属性用例：`plugins/plugins/omnimux-social/src/client/post-788-p0.test.js`
- 撤回后失败：将 `AccountInspectorDrawer.jsx` 第 158 行临时撤回为 `width={440}` 后执行 `node --test plugins/plugins/omnimux-social/src/client/post-788-p0.test.js`，用例 2 于第 292 行失败：`AssertionError [ERR_ASSERTION]: AccountInspectorDrawer.jsx must not pass bare numeric Drawer width={440}`（exit code 1）。
- 恢复后通过：恢复修复后重跑 `node --test plugins/plugins/omnimux-social/src/client/post-788-p0.test.js`，输出 `tests 3 / pass 3 / fail 0 / skipped 0`（exit code 0）。
- 覆盖边界：单测静态校验 `<Drawer>` 宽度约束，真实 `390×844` 视口边界框（`left >= 0`、`width <= 390`）在 Chromium 中复测确认。

### P0-3 发布器跨平台作品类型不兼容回归

- 输入范围：含既有 `xhs` 图文草稿（携带 PNG 图片媒体）与跨平台账号组合（`acc_xhs` 与仅支持 `video` 的 `acc_yt`），以及新增/重用草稿时的账号勾选与左侧边栏单账号选中状态。
- 性质：当选中单账号不支持当前批量作品类型时，表单必须渲染 `[data-mode-incompatible-notice="true"]` 与平台名称、展示兼容目标模式对应的 `accept`（含 `video/mp4`）及提示文案、隐藏冲突的跨类型媒体缩略图，且点击单步切换或移出账号按钮后不兼容警告须立即消解。
- 属性用例：`plugins/plugins/omnimux-social/src/client/post-788-p0.test.js`
- 撤回后失败：在 `PublishComposer.jsx` 中将 `isActiveAccountModeIncompatible` 临时置为 `false` 后执行 `node --test plugins/plugins/omnimux-social/src/client/post-788-p0.test.js`，用例 3 于第 410 行失败：`AssertionError [ERR_ASSERTION]: The expression evaluated to a falsy value: assert.ok(mismatchNotice && mismatchNotice.textContent.includes('YouTube'))`（exit code 1）。
- 恢复后通过：恢复修复后重跑 `node --test plugins/plugins/omnimux-social/src/client/post-788-p0.test.js`，输出 `tests 3 / pass 3 / fail 0 / skipped 0`（exit code 0）。
- 覆盖边界：使用模拟 HTTP fetch 响应在 JSDOM 下驱动完整 React 状态机与组件交互；真实桌面原生文件弹窗回调路径依赖宿主 IPC，单独通过代码走查覆盖。

### P0-4 运行环境报错诊断透出回归

- 输入范围：包含 `sidecar.running = false`、`sidecar.lastError`、`core.problem` 与 `agent.problem` 异常字段的 `/overview` 负载快照。
- 性质：当运行态出现错误或内核/代理异常字段时，`SocialStage` 顶部异常提示（`[data-stage-runtime-error="true"]`）与 `RuntimeEnvTab` 诊断区块（`[data-runtime-diagnostics="true"]`）必须透出可读的原始故障文本而非仅显示裸状态徽章，且相同文本去重显示。
- 属性用例：`plugins/plugins/omnimux-social/src/client/post-788-p0.test.js`
- 撤回后失败：将 `RuntimeEnvTab.jsx` 的 `runtimeIssues` 置空并将 `SocialStage.jsx` 的 `runtimeErrorDetail` 临时撤回为 `null` 后执行 `node --test plugins/plugins/omnimux-social/src/client/post-788-p0.test.js`，用例 3 于第 376 行失败：`AssertionError [ERR_ASSERTION]: The expression evaluated to a falsy value: assert.ok(stageErr && stageErr.textContent.includes('fury-agent exited unexpectedly (code=1)'))`（exit code 1）。
- 恢复后通过：恢复修复后重跑 `node --test plugins/plugins/omnimux-social/src/client/post-788-p0.test.js`，输出 `tests 3 / pass 3 / fail 0 / skipped 0`（exit code 0）。
- 覆盖边界：单测验证模拟 `/overview` 错误响应下的完整透出与呈现，真实 sidecar 进程异常退出信号及 Chromium Core 隔离内核损坏仅依赖模拟故障注入验证。
