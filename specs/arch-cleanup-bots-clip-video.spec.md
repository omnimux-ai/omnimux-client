# Issue #1346: 清理 omnimux-bots / omnimux-clip / omnimux-video 增量死代码、失效样式与清单计数漂移

## 假设
- `omnimux-bots` 的 `.omx-room-strip`、`.omx-room-member-chip`（含 `[data-busy]`）、`.omx-mem-usage-badge`、`.omx-bot-card-head`、`.omx-attention-filter-btn` 与词条 `privacyDisabled`、`waitingFor` 在当前源码与跨仓 `app/` 中均无生产消费；保留活跃的 `.omx-room-member-name` 与 `#1276` 涉及的左侧栏。
- `omnimux-clip` 的 `src/client/theme/colors.js`、旧 `.omnimux-clip-stage-{header,heading,icon-btn,save-status,actions}` 选择器及 5 条废弃 `tab.*` 词条在当前源码与 `app/` 中均无生产消费；保留活跃的 `.omnimux-clip-stage-save-btn` 与 `.omnimux-clip-stage-close-btn`。
- `omnimux-video` 在 PR `#1272` 新增 `video_crop` 后能力总数应为 `22`，且 `src/index.js:232` 已通过 `ctx.get('ffmpegResolver')` 消费 `ffmpegResolver`；提取 `depth.js` 与 `audio-stems.js` 重复的 `parseProbeStdout` 到 `frame-analysis.js` 并删除 `probe.js:198` 未读取局部变量不改变任何运行行为。

## 证伪方式
- 全仓 `rg` 复核上述符号、类名与词条在 `plugins/` 与 `app/` 中零生产引用（保留 `bots-m3-flow.ts` 已在 PR `#1242` 修复的结论）。
- 执行 `corepack pnpm --filter omnimux-bots test`、`corepack pnpm --filter omnimux-clip test`、`corepack pnpm --filter omnimux-video test`、`corepack pnpm --dir plugins run build:all` 与 `corepack pnpm prepush:check`，确认零回归、零未声明测试削弱、清单与 `plugins/plugins.registry.json` 一致。

## 免调研声明
本任务为既有架构审计（Issue `#1346`）锁定的 Tier 1 纯死代码、死样式、过期文案清理及清单计数对齐，不引入新架构、新依赖或公共契约变更，也不涉及任何用户可见界面行为改动，沿用仓内既有实现（`frame-analysis.js` 与 `registry-tool.mjs`），豁免外部开源对标调研。

## 旧标准变更
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `real Chromium: blue-family avatars, running dot, busy chip keep dark/light chromatic contrast under omnimux neutralization and narrow BotInspector tabs scroll without clipping`
  - 原断言：在合成 `#probe-swatches` 节点内额外注入已退役的 `<span class="omx-room-member-chip" data-busy="true">` 并断言 `busyChipBorder.blueDelta > 20`。
  - 必须改的理由：PR `#1208` 已将 `.omx-room-strip` / `.omx-room-member-chip` 替换为 `.omx-room-members-trigger` + `.omx-room-members-popover`（同目录 `bots-ui-chat-interaction.e2e.test.js:276` 已断言 `.omx-room-strip` 不存在），本次同步移除已退役的 `.omx-room-member-chip` CSS。
  - 新期望证据：其余蓝色系头像、运行点、分段点与窄宽 `BotInspector` 选项卡滚动断言全部保持不变并通过。
- `plugins/plugins/omnimux-clip/src/client/viewport-adapt.test.js` :: `viewport-adapt: CLIP_CSS contains the stage in the conversation box`
  - 原断言：`CLIP_CSS.includes('.omnimux-clip-stage[data-clip-mode="standalone"] .omnimux-clip-stage-header')`。
  - 必须改的理由：`.omnimux-clip-stage-header` 对应的旧顶栏已退役并在全仓零生产引用，本次按 `#1346` 移除该死 CSS 规则。
  - 新期望证据：同用例内其余 7 项关于侧栏偏移、`contain: layout paint`、画布模式定位与无重叠预留位的断言全部保留并通过。
