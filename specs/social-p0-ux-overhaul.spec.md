# 社媒运营工作台 P0 体验重构规格（4 大空间、内容日历、改期接口与真机安全区预览）

- **关联工单**：Closes #1332
- **所属包**：`plugins/plugins/omnimux-social`
- **决策级别**：`L2-Heavy`
- **决策类型**：`ux-paradigm`

## 假设

1. 将原有 7 个按底层模块平铺的顶层页签（账号环境、手机设备、内容发布、自动运营、数据分析、风控守卫、运行环境）收敛为 4 大核心运营空间（`内容排期` 默认入口、`增长复盘`、`账号矩阵`、`自动养号`），并将低频引擎、代理与诊断配置收口至右上角 `环境设置` 抽屉，可显著降低非技术运营用户的首屏认知负担，同时完整保留全部已有能力与跨页签直达路径。
2. 在 `内容排期` 默认子页提供可视化周/月内容日历，并叠加来自本地数据分析的热度底色（有样本时标记实测高峰，冷启动无样本时诚实标记参考时段），配合新增的后端任务改期契约（`POST /omnimux/social/publish/records/:id/reschedule` 与 `social_publish_manage` `action: "reschedule"`），可实现拖拽改期、详情抽屉改期与空白时段一键预填排期，且严格维持 `confirm: true`、`agent_usable` 守卫与 `uncertain` 锁定边界。
3. 在 `撰写发布` 升级为三栏布局（左栏分组快选账号、中栏极简编辑与推荐时段快捷填入、右栏常驻 6 大高频平台真机实时预览及安全区遮罩开关），并在单账号模式下自动隐藏多号错峰与多余账号栏，可让用户发布前即时发现标题截断与字幕遮挡风险而不干扰单号新手流程。
4. 在顶栏下方按需渲染紧凑 `今日关注` 条（仅当今日待发、待验证账号、风控告警或飙升作品计数大于 0 时显示），点击直达对应空间或子视图，平时全部健康时自动隐藏，避免常驻噪音。

## 证伪方式

1. **后端改期契约与权限守卫单测**：运行 `corepack pnpm --dir plugins --filter omnimux-social test`，验证 `rescheduleTask` 与 `POST /publish/records/:id/reschedule` 的正常改期（保留 `scheduled`/`paused_schedule` 状态并唤醒调度器）、`confirm !== true` 拒绝、过去或非法时间拒绝、`uncertain`/`published` 拒绝以及 `agent_usable=false` 时 Agent 调用拒绝。
2. **构建与仓内静态门禁**：在隔离工作树运行 `corepack pnpm --dir plugins --filter omnimux-social build`、`verify:dsw-tokens`、`guard:popover`、`verify:stages`、`verify:tools`、`test:agent-tools`、`scan-ui-gates.mjs`、`verify:decision-research`、`verify-test-standard-declarations.mjs`、`workspace-check.mjs --check` 与 `prepush:check`，确认零新增违规。
3. **前端单元与真实无头浏览器 E2E 验收**：运行新增 `social-p0-calendar-preview.test.js` 与 `social-p0-ux.e2e.test.js`（加载真实构建产物 `lib/client.js` 与宿主样式），分别验证 1440×900 亮/暗双主题、390×844 窄屏无横向溢出、4 大空间切换、内容日历周/月视图与热度来源标注、拖拽改期、6 平台真机预览实时同步与安全区遮罩开关、环境设置抽屉不透底及零控制台报错。
4. **回滚触发条件**：若出现任何既有跨插件对旧 7 页签 DOM 的强依赖破坏、改期接口绕过 `confirm`/`agent_usable` 防线、或在亮/暗/窄屏下产生遮挡与水平溢出且无法在当轮修复，则停止合入并回退到调整后的备选方案。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：ux-paradigm
- 决策边界：重构 `omnimux-social` 信息架构与核心排期发布体验（4 大运营空间 + `环境设置` 抽屉 + `今日关注` 条 + 内容日历与改期 API + 三栏真机安全区预览）；严守 `DESIGN.md` v3.0.0 Token、`UI01–UI12`、AGPL-3.0 进程外隔离、`agent_usable` 仅限 UI 修改与 `confirm: true` 闸门，不引入第三方运行时依赖。

### 对标 1：Sprout Social

- 来源：https://sproutsocial.com/features/social-media-publishing/
- 固定版本：2026-12-28
- 证据引用：https://support.sproutsocial.com/hc/en-us/articles/360045017152-How-do-I-use-ViralPost-Optimal-Send-Times
- 证据等级：official-doc
- 许可证核验：闭源商业产品仅观察公开产品文档与交互流，未复制任何代码、文案或视觉资产
- 借鉴点：在发布日历与撰写弹窗中内嵌推荐最佳发帖时段，把预测数据转化为一键可选的排期动作，减少用户来回切页查表。
- 不采用及原因：不引入企业级多级公关审批与客服工单体系，避免加重 1 到 10 人内容电商团队操作路径。
- 反面样本或已知限制：按席位高价计费且界面偏重企业管理表单，面向个人及小团队易造成配置过载，且不支持多账号本地防关联隔离。

### 对标 2：Metricool

- 来源：https://metricool.com/social-media-planner/
- 固定版本：2026-12-28
- 证据引用：https://help.metricool.com/en/articles/2204004-best-time-to-post-on-social-media
- 证据等级：official-doc
- 许可证核验：闭源商业产品仅观察公开文档与热力图联动思路，未复制任何代码或视觉资产
- 借鉴点：将受众活跃热度直接叠加在周日历格子底色上，支持点击高热度空白格直接进入该时间排期，实现数据分析到发布动作的直接联动。
- 不采用及原因：不照搬高密度广告报表和拥挤表格布局；本仓无样本冷启动阶段严格区分「参考时段」与「实测高峰」，避免误导新用户。
- 反面样本或已知限制：信息密度过高导致新手上手曲线较陡，缺乏短视频真机字幕安全区直观检查。

### 对标 3：Buffer 与 Later

- 来源：https://buffer.com/publish 与 https://later.com/instagram-scheduler/
- 固定版本：2026-12-28
- 证据引用：https://support.buffer.com/article/551-customizing-your-posts-for-each-social-network
- 证据等级：official-doc
- 许可证核验：闭源商业产品仅观察公开交互范式，未复制任何代码或视觉资产
- 借鉴点：统一编辑主内容并支持按账号微调，右侧常驻对应平台真机预览，降低发前检查心理成本；结合单账号场景自动简化多余矩阵控件。
- 不采用及原因：不依赖单一官方 OAuth API 通道，保持 OmniMux 本地隔离浏览器与 iOS 真机双通道执行架构。
- 反面样本或已知限制：不覆盖国内主流平台（抖音、小红书、快手、微信视频号、B站），也不具备防关联代理治理能力。

### 对标 4：yushui2022/Moltskin-Browser

- 来源：yushui2022/Moltskin-Browser
- 固定版本：98842a74ec2faca34d5ad3ea0d0c157c02f491d8
- 证据引用：https://github.com/yushui2022/Moltskin-Browser/blob/98842a74ec2faca34d5ad3ea0d0c157c02f491d8/moltskin/services/core/social_ops/calendar.py
- 证据等级：source-read
- 许可证核验：MIT 许可，仅吸收工程结构与排期约束思路，全部代码为本仓原创 Node/React 实现
- 借鉴点：保持定时错峰日历、单任务原子改期、同账号鉴权熔断与进程外隔离边界一致，改期时同步唤醒分片调度器。
- 不采用及原因：不照搬上游 Python 进程内执行与定制 Chromium 源码补丁维护开销，继续沿用本仓 `src/engine/driver.js` 抽象。
- 反面样本或已知限制：上游偏向工程师与命令行脚本工作流，缺乏面向运营人员的拖拽周/月日历与手机安全区实时预览。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动） | 保留 7 个顶层页签，仅局部补文案提示，改动面小 | 无法解决养号入口分裂、缺日历视图、缺真机安全区预览与数据排期断层 | 运营每天需在 4 个页签间往返查最佳时间、排期和确认登录态，体验无质变 | 放弃 |
| 方案 B（推荐方案：4 大空间 + 日历改期 API + 三栏真机安全区预览） | 导航减负、日历直观承载排期与热度、发前可见平台遮挡区、保留全部既有底层与风控能力 | 需同步更新受旧 7 页签导航影响的既有前端测试并在本规格登记声明 | 若跨插件存在对旧顶层页签 DOM 的外部耦合或无头 E2E 在窄屏发生水平溢出，需先修复后再合入 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若真实 Chromium 验收中 1440×900 亮/暗主题或 390×844 窄屏出现横向溢出、浮层透底、控制台错误，或改期接口未拦截 `confirm !== true` / `agent_usable=false` / `uncertain` 任务，即判定当前实现不合格并回退修复。
- 最小实验：先通过独立高保真 HTML 交互对比演示完成 `copy-lint`、`ui-gate` 与浏览器实看验证，再在隔离工作树落地改期接口单元测试与基于真实 `lib/client.js` 的无头 E2E 测试。
- 原创与许可证声明：全部新增代码、SVG 矢量与 UI 文案均为 OmniMux 原创实现，未复制任何第三方代码、文案、图标或视觉资产。

## 旧标准变更

以下既有测试仅随已确认的 4 大空间导航重构（`内容排期` 默认且内含 `内容日历` / `撰写发布` / `发布记录`、`增长复盘`、`账号矩阵` 下设 `全部账号` / `手机真机` / `风控详情`、`自动养号`、`环境设置` 抽屉及单账号模式隐藏多余左栏、三栏真机预览面板）同步更新导航入口、Portal 查询作用域及旧页签文案断言，原有功能与安全断言完整保留：

- `plugins/plugins/omnimux-social/src/client/account-batch-actions.test.js` :: `supports card & table multi-select, Shift range select, floating batch bar & inline network pills`
- `plugins/plugins/omnimux-social/src/client/account-card-menu.test.js` :: `renders icon-led AccountCard metadata, grouped ⋮ overflow menu actions, and Drawer basic info editing`
- `plugins/plugins/omnimux-social/src/client/analytics-tab.e2e.test.js` :: `renders 6 workspaces with Auto Ops and Data Analytics tabs, unwraps { ok, dashboard }, and emits zero middot (·)`
- `plugins/plugins/omnimux-social/src/client/auto-ops-tab.e2e.test.js` :: `navigates all 3 AutoOps subtabs, drawer preflight/+15m shift, dict modal, diagnosis takeover, and emits zero middot`
- `plugins/plugins/omnimux-social/src/client/devices-workbench.e2e.test.js` :: `completes empty -> Wi-Fi probe & register -> table toggle -> batch 202 -> drawer maintenance/diagnose -> screen media push -> remove`
- `plugins/plugins/omnimux-social/src/client/ios-device-flow.e2e.test.js` :: `completes device registration, dual-account lease conflict & switch, login confirm, media push publish, safe detach delete, and renders UI even with sidecar stopped`
- `plugins/plugins/omnimux-social/src/client/platform-icons.e2e.test.js` :: `renders crisp platform badges across Cards, Table + DropdownSelect, Inspector Drawer, Publish Records/Drawer, Risk, and Analytics without SVG title text leak`
- `plugins/plugins/omnimux-social/src/client/post-788-p0.test.js` :: `P0-3 & P0-4: resolves XHS+YouTube incompatible mode in PublishComposer and exposes sidecar/core diagnostics`
- `plugins/plugins/omnimux-social/src/client/publish-account-picker.test.js` :: `renders avatar + platform badge, nickname, and uniform status while omitting profile container metadata`
- `plugins/plugins/omnimux-social/src/client/publish-async-ui.test.js` :: `keeps confirm modals open with loading while network is pending, displays queued badge with disabled delete, preserves headless on retry, and polls until settled`
- `plugins/plugins/omnimux-social/src/client/publish-batch-delete.test.js` :: `places secondary 批量操作 left of 新建发布, supports selection/Shift-range/Select-All/Escape/Cancel, locks active tasks, and handles partial + full batch delete`
- `plugins/plugins/omnimux-social/src/client/publish-batch-delete.test.js` :: `disables row checkboxes while batch delete is in flight and keeps target checked until settled`
- `plugins/plugins/omnimux-social/src/client/publish-media-cover.test.js` :: `auto-extracts first frame, aborts stale extraction on media removal, retries on failure, and rejects non-image cover`
- `plugins/plugins/omnimux-social/src/client/publish-records-list.test.js` :: `renders 56x56 video/image/text thumbnails, converges verbose fields, expands multi-account rows, and opens detail drawer`
- `plugins/plugins/omnimux-social/src/client/publish-split-layout.test.js` :: `opens drawer from records before entering compose, stays on records on cancel, selects across platforms, edits per-account overrides, and submits grouped drafts cleanly`
- `plugins/plugins/omnimux-social/src/client/publish-split-layout.test.js` :: `clamps narrowed batch visibility to public when combining private-capable and public-only platforms and keeps record drawer preview styles`
- `plugins/plugins/omnimux-social/src/client/publish-split-layout.test.js` :: `keeps a single Select Accounts CTA across empty/populated states, omits zero-count copy, and suppresses pure-white double strokes in STYLES`
- `plugins/plugins/omnimux-social/src/client/publish-workbench.test.js` :: `opens pre-entry account drawer and 2-column left-rail split compose workbench when publishRecords is empty without legacy raw path field`
- `plugins/plugins/omnimux-social/src/client/publish-workbench.test.js` :: `constrains modes, visibilities, and title limits dynamically across XHS, YouTube, and X`
- `plugins/plugins/omnimux-social/src/client/publish-workbench.test.js` :: `supports IME-guarded hashtag chips, real pill switch, and draft creation with mediaHashes`
- `plugins/plugins/omnimux-social/src/client/publish-workbench.test.js` :: `enforces Bilibili mode-specific visibility/title constraints, filters cross-mode media, caps video to 1 file, and blocks over-limit titles`
- `plugins/plugins/omnimux-social/src/client/runtime-bootstrap.e2e.test.js` :: `auto-starts stopped sidecar once when opening SocialStage with discovered runtime and hides setup banner cleanly`
- `plugins/plugins/omnimux-social/src/client/runtime-bootstrap.e2e.test.js` :: `respects userStopped without auto-restarting and renders one-click progress/cancel + autoStartSidecar toggle`
- `plugins/plugins/omnimux-social/src/client/runtime-bootstrap.e2e.test.js` :: `shows unavailable MCP as an error and restores the real empty count after refresh`
- `plugins/plugins/omnimux-social/src/client/runtime-bootstrap.e2e.test.js` :: `renders resident session controls in RuntimeEnvTab and triggers configurePaths & session release`
- `plugins/plugins/omnimux-social/src/client/social-stage.e2e.test.js` :: `renders real SocialStage DOM: SearchField live filters & clears, FilterBar uses 全部, keyboard card selection opens drawer, and tab switch works`
- `plugins/plugins/omnimux-social/src/client/social-stage.e2e.test.js` :: `satisfies Stage client contract constants, 4-char tab titles, zero middle-dot text, and built bundle output`
- `plugins/plugins/omnimux-social/src/client/social-stage.e2e.test.js` :: `completes 添加素材 -> 资产库 picking, custom video cover persistence round-trip, and draft edit restoration in SocialStage + HTTP`
- `plugins/plugins/omnimux-social/src/client/social-stage.e2e.test.js` :: `cycles publish rail between empty state, drawer selection, per-account focus, and removal back to empty with unique CTA`
- `plugins/plugins/omnimux-social/src/client/social-stage.e2e.test.js` :: `stages official cloud video and cloud cover into publish composer without saving to local asset library`
- `plugins/plugins/omnimux-social/src/client/social-stage.e2e.test.js` :: `Wave 1 UI: platform draft toggle + unsupported hint, active task progress + cancel, scoped clear modal, and paused/expired drawer guards`
- `plugins/plugins/omnimux-social/src/client/ui-simplify.test.js` :: `converges header chrome, StatBar strips, card pills, disclosures, and modals across all 5 workspaces`
- `plugins/plugins/omnimux-social/src/client/ui-simplify.test.js` :: `resets stale groupFilter when custom groups disappear on reload`
- `plugins/plugins/omnimux-social/src/client/ui-simplify.test.js` :: `guards offline startup, filtered empty reset, drawer dirty close, runtime proxy port validation, and publish draft Edit/discard flow`
- `plugins/plugins/omnimux-social/src/client/ui-simplify.test.js` :: `renders Analytics loading skeleton/retry and enforces RiskGuard cooldowns, {ok:false} probe error, unlock confirm & warming override default`
- `plugins/plugins/omnimux-social/src/client/ui-simplify.test.js` :: `renders AccountInspectorDrawer consistency check badges without ReferenceError and closes portaled overlays when SocialStage becomes hidden`
- `plugins/plugins/omnimux-social/src/client/wave2-analytics-ui.e2e.test.js` :: `supports shared PaginationBar across Analytics and PublishHub, health filtering, 2-5 work compare, and single-work history CSV export`
- `plugins/plugins/omnimux-social/src/client/wave3-progress-ui.e2e.test.js` :: `streams SSE events into ActivityCenterPopover, copies redacted diagnostics, changes upload timeout, and switches risk presets`

## 回归验证

### 改期接口宽限期与暂停原因保护

- 输入范围：处于 `scheduled` 或 `paused_schedule` 状态且 `missedGraceMinutes` 为 `null`（默认）或已指定正整数的任务，以及带 `reasonCode: 'auth_circuit_breaker'` 的暂停任务。
- 性质：改期后默认宽限期应维持 60 分钟（不得被 `Number(null)` 压缩为 1 分钟），且 `paused_schedule` 任务在改期后应保留原有 `reasonCode` 以便审计溯源。
- 属性用例：`plugins/plugins/omnimux-social/src/publish/publish-scheduler.test.js`
- 撤回后失败：仅撤回 `orchestrator.js` 中的 `task.missedGraceMinutes ?? undefined` 与暂停态 `reasonCode` 保留逻辑后运行 `node --test plugins/plugins/omnimux-social/src/publish/publish-scheduler.test.js`，断言 `savedT1.missedGraceMinutes === 60` 失败（实际为 `1 !== 60`）。
- 恢复后通过：恢复修复后以同一命令重跑，5/5 用例全部通过，退出码为 0。

### 预览标题上限、单账号零选保护与响应式样式顺序

- 输入范围：6 大预览平台（含 `tiktok`、`instagram`、`x`）、仅 1 个活跃账号且未选中任何账号时的撰写页，以及 `max-width: 960px` 以下容器样式规则顺序。
- 性质：`preview-specs.js` 的 `titleMax` 应以 `publish-capabilities.js` 适配器真源为准（TikTok 为 `null`），`feed` 布局不展示安全区开关，单活跃账号零选中时仍保留左栏账号选择器，预览面板基础吸顶规则不得覆盖窄屏 `position: static`。
- 属性用例：`plugins/plugins/omnimux-social/src/client/social-p0-calendar-preview.test.js`
- 撤回后失败：仅将 `preview-specs.js` 中 TikTok `titleMax` 撤回为硬编码 `80` 后运行 `node --test plugins/plugins/omnimux-social/src/client/social-p0-calendar-preview.test.js`，断言 `getPreviewSpec('tiktok').titleMax === null` 失败（实际为 `80 !== null`）。
- 恢复后通过：恢复修复后以同一命令重跑，8/8 用例全部通过，退出码为 0。
