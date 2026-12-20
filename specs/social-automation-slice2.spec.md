# omnimux-social 自动化双面接口与自动运营工作台规范（Slice 2）

## 背景与目标

基于 Slice 1 已合入分支的本地自动化执行内核（`automation/`、`PlanScheduler`、`RunExecutor` 与 `tiktok.warmup`），Slice 2 完成双面接口与用户界面闭环：

1. 在 `SocialDispatcher` 内新增 `createAutomationActions`，统一承载脚本查询、词库管理、自建定时计划与运行调度/诊断语义，确保 UI（HTTP）与 Agent（`ctx.tools`）共享同一持久化与权限边界。
2. 在 `/omnimux/social/automation/*` 挂载受宿主鉴权与同源写校验保护的 REST 路由。
3. 在 `ctx.tools`、`dsh.manifest.json`、`omnimuxSocial` Cordis Seam 与 `plugins/docs/contracts/plugin-agent-tools-inventory.md` 同步注册 4 个工具：`social_auto_scripts`、`social_auto_plans`、`social_auto_runs`、`social_auto_dicts`（合入最新 `main` 后全仓工具总数 231 -> 235，`omnimux-social` 11 -> 15）。
4. 在 `SocialStage` 顶栏新增第 7 个页签 `自动运营`（位于 `内容发布` 与 `数据分析` 之间，与 `手机设备` 并列），交付三段子视图（`脚本库` / `定时计划` / `执行记录`）、`TikTok 自动养号` 配置抽屉、`词库` 弹窗与 `查看诊断` 抽屉，完全复用 `dsh-ui-kit` 与官方语义 Token。

## 假设

1. 将 HTTP 路由、4 个 `social_auto_*` Agent 工具与 `omnimuxSocial` Seam 全部收敛到单一 `createAutomationActions` 领域动作层后，所有 `agent_usable=false` 拦截、`confirm: true` 破坏性守卫、参数校验与 `48000` 重试上限均不会在 UI 与 Agent 双面产生漂移。
2. 在 `SocialStage` 中把 `自动运营` 作为第 7 个等宽 4 字页签（`账号环境` / `手机设备` / `内容发布` / `自动运营` / `数据分析` / `风控守卫` / `运行环境`），借助 `dsh-ui-kit` 原生 `Tabs`、`Drawer`、`ModalDialog`、`ConfirmModal` 与语义 CSS Token，能够在桌面 1440px 与移动端 390px 以及亮/暗双主题下保持零横向溢出、可测对比度与无冗余状态播报。
3. 在不引入第三方状态管理库或新运行时依赖的前提下，围绕 `api.js` 与组件内局部刷新状态机（含按需加载脚本/词库/计划/运行列表及抽屉动作回拉）即可满足 Slice 2 交互闭环，且对未打开 `自动运营` 页签的用户零额外轮询开销。

## 证伪方式

1. 双面契约一致性与权限隔离验证：编写 `src/automation/automation-surface.test.js`，覆盖 `/omnimux/social/automation/*` 全部路由状态码（200/201/400/403/404/409）、`requireConfirm` 门禁（`delete` / `run` / `run_now` / `cancel` / `retry` / `resume_human_auth` 未传 `confirm: true` 返回确认阻断）、账号与设备级 `agent_usable=false` 硬拦截（`social_auto_plans` 与 `social_auto_runs` 全写入及操控路径）、`dry_run: true` 无副作用预检、`48000` 重试上限，并执行 `corepack pnpm --dir plugins run verify:tools` 验证 235 个工具清单与 `dsh.manifest.json` 零误差对齐。
2. 前端交互回归与零杂质文案验证：更新并执行 `social-stage.e2e.test.js`、`analytics-tab.e2e.test.js` 与新增 `src/client/auto-ops-tab.e2e.test.js`，验证 7 页签切换、三子视图渲染、养号配置抽屉预检与冲突避让 `+15 分钟`、词库弹窗 CRUD、诊断抽屉联动真机投屏回调、以及中英文文案零中点与全量键值对齐；运行 `copy-lint.mjs` 复核文案质量。
3. 真实浏览器渲染验收：在仓外临时目录构建独立 QA 页面，以 `ui-gate.mjs` 在 `1440x900` 与 `390x844`、亮色与暗色主题下截图并人工逐张复查（含配置抽屉与诊断抽屉展开态），确认无 `console-error`、无横向溢出、无低对比度文字或截断按钮。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract, ux-paradigm, workflow
- 决策边界：在 `omnimux-social` 公开契约层新增 4 个 `social_auto_*` Agent 工具（同步更新 `dsh.manifest.json` 与 `plugins/docs/contracts/plugin-agent-tools-inventory.md`）以及配套 `/omnimux/social/automation/*` HTTP 路由与 `自动运营` React 工作台，约束为零新增运行时依赖、100% 消费 `dsh-ui-kit` 与宿主 `--dsw-alias-*` / `--dsw-specific-*` Token，且严禁在自动化界面或工具中引入破解验证码或绕过 `agent_usable` 权限的能力。

### 对标 1：omnimux-social 既有双面分发与工作台架构

- 来源：omnimux-client 仓内 `plugins/plugins/omnimux-social`（`src/dispatcher.js`、`src/http-routes.js`、`src/client/SocialStage.jsx`、`dsh.manifest.json`）
- 固定版本：51f1b85ec3efe1796b5dadb5e9227672af991238
- 证据引用：plugins/plugins/omnimux-social/src/dispatcher.js:17 与 plugins/plugins/omnimux-social/src/http-routes.js:610 与 plugins/plugins/omnimux-social/src/client/SocialStage.jsx:137
- 证据等级：source-read
- 许可证核验：本仓库自有源码（同仓复用，遵循项目根 LICENSE，无外部代码引入）
- 借鉴点：沿用「领域动作模块 -> `SocialDispatcher` -> HTTP 路由与 `ctx.tools` 同源挂载 -> `withConfirmStatus` 确认码透传 -> `dsh-ui-kit` 页签/抽屉/弹窗」既有架构，使新增自动化域无缝融入现有鉴权、同源写检查与脱敏响应管线。
- 不采用及原因：不把 4 个工具并入 `social_devices_manage` 或 `social_publish_manage` 超大枚举工具中，因为自动化涉及词库、自建定时计划、批量运行与执行诊断 4 个独立资源生命周期，拆分为 4 个内聚工具能保持 JSON Schema 清晰且便于评审与调用。
- 反面样本或已知限制：`social_publish_manage` 在同一工具内叠加了素材暂存、四阶段发布、清理与存疑核验等多重职责，导致参数属性较多；自动化工具面因此改为按资源拆分（`scripts` / `plans` / `runs` / `dicts`）。

### 对标 2：GeeLark 桌面端自动化编排工作台（产品行为观测）

- 来源：https://www.geelark.com/ （GeeLark Desktop macOS 客户端公开自动化页面）
- 固定版本：v4.5.6
- 证据引用：https://www.geelark.com/ 与 GeeLark Desktop v4.5.6 自动化面板标签页布局、TikTok 养号表单及任务日志重试诊断抽屉
- 证据等级：local-run
- 许可证核验：闭源商业软件仅作公开交互流程观测，未复制任何代码、图标、样式或文案资产
- 借鉴点：收敛出「脚本库 + 定时计划 + 执行记录 + 词库」清晰信息架构；将有词/无词互动概率分组展示，在执行记录中提供真实养号统计列（浏览/点赞/收藏）与面向错误码的可操作诊断恢复（如 `20133`/`20115` 跳转真机投屏接管，`48000` 禁用超限重试）。
- 不采用及原因：不采用云手机集群、并发线程池、可视化连线流程图与多平台大而全模板市场，因为当前 Slice 2 聚焦于本机 iOS 真机 `tiktok.warmup` MVP 闭环，去掉未交付能力可避免假选项与视觉噪音。
- 反面样本或已知限制：重型自动化控制台常堆砌大量「敬请期待」卡片、重复统计条与冗余 Toast，违反本仓 `Show, Don't Tell` 与界面减法原则；本设计只保留影响下一步操作的控件与状态。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：并入 `social_devices_manage` 并在 `运行环境` 内嵌简化表单） | 不改工具总数，页签数量保持 5 个 | `social_devices_manage` 参数膨胀易误调；计划启停、词库维护与运行诊断被埋在基础设施页签下难以发现与扩展 | 后续接入更多本地脚本或多设备错峰排期时，`运行环境` 页签信息过载且难以承载日志筛选与 CSV 导出 | 放弃 |
| 方案 B（推荐方案：独立 4 个 `social_auto_*` 工具 + `/automation/*` 路由 + `自动运营` 独立页签） | 资源职责正交、Schema 清晰、UI 与 Agent 严格同源且与 PRD/Demo 1:1 对齐 | 触发 `L2-Heavy` 公共工具清单变更，需同步更新 `dsh.manifest.json`、`inventory.md` 及两项既有断言 | 若部分小屏场景顶栏 7 页签横向空间偏紧，需确保 `Tabs` 在 `390px` 下可横向滚动且零整页溢出 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若新增 4 个工具导致 `verify:tools` 契约校验失败、双面接口在 `agent_usable=false` 或 `confirm: true` 上出现绕过漏洞，或 `自动运营` 页签在 `390x844` / 亮暗双主题渲染下产生横向溢出与不可读对比度且无法通过 `styles.js` 局部修复，则须回退调整方案。
- 最小实验：先打通 `automation-actions.js`、`http-routes.js` 与 4 个工具并跑通 `automation-surface.test.js` + `verify:tools`（235 工具对齐），再完成 `AutoOpsTab` 与抽屉组件并经 `auto-ops-tab.e2e.test.js`、`copy-lint.mjs` 与 `ui-gate.mjs` 实测截图核验。
- 原创与许可证声明：全部代码、样式、文案与规格均为本仓库原创实现，未复制任何第三方或闭源软件源码、图标及静态文案资产；视觉样式 100% 消费 `dsh-ui-kit` 与宿主 `--dsw-alias-*` / `--dsw-specific-*` 语义 Token。

## 旧标准变更

- `plugins/plugins/omnimux-social/src/client/analytics-tab.e2e.test.js` :: `renders 5 workspaces with Data Analytics tab, unwraps { ok, dashboard }, and emits zero middot (·)`
  - 原断言：`tabs.length === 6` 且用例标题沿用旧版 5 工作区描述。
  - 理由：本 PR 新增 `自动运营`（`tabAutomation`）页签并与 `origin/main` 新增的 `手机设备`（`tabDevices`）页签并存，工作区总数按产品范围从 6 增至 7。
  - 新期望证据：断言 `tabs.length === 7`、同时包含 `dictZh.tabDevices` 与 `dictZh.tabAutomation`，保留全部数据分析解包与零中点断言（已随 `omnimux-social` 367/367 测试通过）。
- `plugins/plugins/omnimux-social/src/client/social-stage.e2e.test.js` :: `runs complete account lifecycle through HTTP routes backed by plugin apply dispatcher`
  - 原断言：`SOCIAL_TOOL_NAMES.length === 11`。
  - 理由：本 PR 按双面同源契约在 `omnimux-social` 新增 4 个自动化工具（`social_auto_scripts`、`social_auto_plans`、`social_auto_runs`、`social_auto_dicts`）及对应 `omnimuxSocial` Seam 方法。
  - 新期望证据：断言 `SOCIAL_TOOL_NAMES.length === 15`，逐项校验 4 个工具注册、4 个 Seam 方法存在及 `social_auto_runs`/`social_auto_plans` 关键 schema 属性齐全（已随 `omnimux-social` 367/367 与 `verify:tools` 235/235 通过）。
- `plugins/plugins/omnimux-social/src/dispatcher-modules.test.js` :: `exports createSocialDispatcher only and preserves all 35 facade keys`
  - 原断言：用例标题与 `EXPECTED_DISPATCHER_KEYS` 固定为 35 个 facade 键。
  - 理由：本 PR 在 `SocialDispatcher` 新增 4 个自动化领域门面方法（`manageAutoDicts`、`manageAutoPlans`、`manageAutoRuns`、`manageAutoScripts`）以供 HTTP 与 Agent 工具同源调用。
  - 新期望证据：保留原有全部 35 个键并追加 4 个 `manageAuto*` 键（合计 39 键），完整 `assert.deepEqual` 严格校验导出键集合（已随 `omnimux-social` 367/367 通过）。

## 回归验证

### 设备级 `agent_usable=false` 隔离与 `planStore` fail-closed

- 输入范围：同一物理设备上同时绑定 `agent_usable=true` 与 `agent_usable=false` 两个 TikTok 账号的 `social_auto_plans(create)` 与 `social_auto_runs(run, dry_run:true)` Agent 调用，以及 `planStore.getById` 抛出非 `not-found` 异常的 `cancel` 调用。
- 性质：任一关联设备存在 `agent_usable=false` 账号或权限查询异常时，Agent 调用必须拒绝。
- 属性用例：`plugins/plugins/omnimux-social/src/automation/automation-surface.test.js`
- 撤回后失败：回退 `automation-actions.js`、`plan-scheduler.js`、`device-actions.js` 至 `84ffab0afc48` 并运行 `node --test src/automation/automation-surface.test.js`，用例 `blocks sibling agent_usable=true account on a device bound to an agent_usable=false account and isolates automation leases from device batch/maintenance` 失败（`AssertionError: actual: true, expected: false`，`pass 1, fail 2`）。
- 恢复后通过：恢复修复代码后同一测试文件及合并运行三文件全部通过（`tests 11, pass 11, fail 0`，退出码 0）。

### `run_now` / `retry` / `resume_human_auth` 确认门禁与调用方归属

- 输入范围：未传 `confirm: true` 的 `social_auto_plans(run_now)`（非 `dry_run`）、`social_auto_runs(retry)`、`social_auto_runs(resume_human_auth)` 及带 `dry_run: true` 的 `run_now`。
- 性质：非 `dry_run` 实际执行与恢复必须返回 `confirmation-required`，`dry_run: true` 正常预检且 `runPlanNow` 保留调用方 `caller`/`trigger`。
- 属性用例：`plugins/plugins/omnimux-social/src/automation/automation-surface.test.js`
- 撤回后失败：回退 `automation-actions.js`、`plan-scheduler.js`、`device-actions.js` 至 `84ffab0afc48` 并运行 `node --test src/automation/automation-surface.test.js`，用例 `exposes /automation/* HTTP routes, 4 social_auto_* tools, and omnimuxSocial seam with shared store and confirm guards` 失败（`AssertionError: actual: true, expected: false`，`pass 1, fail 2`）。
- 恢复后通过：恢复修复代码后同一测试文件及合并运行三文件全部通过（`tests 11, pass 11, fail 0`，退出码 0）。

### `automation` 租约与设备维护/批量操作隔离及空租约 fail-closed

- 输入范围：设备持有 `purpose='automation'` 租约时的 Agent `batch_actions` 与 `set_maintenance`，以及 `getLease(deviceId)` 返回 `null` 时的 `tiktokWarmupScript.execute`。
- 性质：`automation` 租约持有期间拒绝 Agent 批量操作与切入维护模式；脚本检测到租约丢失或非本人持有时立即终止且不发送任何 WDA 动作。
- 属性用例：`plugins/plugins/omnimux-social/src/automation/scripts/tiktok-warmup.test.js`
- 撤回后失败：回退 `tiktok-warmup.js` 至 `84ffab0afc48` 并运行 `node --test src/automation/scripts/tiktok-warmup.test.js`，用例 `halts immediately on captcha/login screen without bypassing and stops cleanly on AbortSignal` 失败（`AssertionError: Missing expected rejection`，`pass 3, fail 1`）。
- 恢复后通过：恢复修复代码后同一测试文件及合并运行三文件全部通过（`tests 11, pass 11, fail 0`，退出码 0）。

### 异常抛出保留 `bufferedLogs` 与并发 `retryRun` 上限串行化

- 输入范围：执行前已写日志随后抛错的脚本运行，以及 `manualRetryCount=4` 的两次并发 `retryRun` 调用。
- 性质：抛错任务仍保留失败前 `bufferedLogs`；两次并发重跑仅允许一次占用第 5 次额度，另一次返回 `48000`。
- 属性用例：`plugins/plugins/omnimux-social/src/automation/run-executor.test.js`
- 撤回后失败：回退 `run-executor.js` 至 `84ffab0afc48` 并运行 `node --test src/automation/run-executor.test.js`，用例 `preserves bufferedLogs on thrown script errors and serializes concurrent retryRun calls at the 5-retry cap` 失败（`AssertionError: buffered step log must be persisted when execute throws`，`actual: false, expected: true`，`pass 3, fail 1`）。
- 恢复后通过：恢复修复代码后同一测试文件及合并运行三文件全部通过（`tests 11, pass 11, fail 0`，退出码 0）。

### `WarmupConfigDrawer` 周视图 `UI01` 控件规范

- 输入范围：包含 `WarmupConfigDrawer.jsx` 周频次按钮在内的全仓客户端视图源码。
- 性质：全部交互按钮消费 `dsh-ui-kit` `<Button>`，`scan-ui-gates.mjs` 无 `UI01` 严重违规。
- 原回归：`plugins/scripts/scan-ui-gates.test.mjs`
- 覆盖边界：该静态扫描验证 `UI01` 规则零严重违规（本机 11/11 通过）；具体视觉间距与亮暗对比度需在真实桌面窗口复核。
