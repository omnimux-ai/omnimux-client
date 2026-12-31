<!-- reviewed-through: d1a01886cffba38b5035da89ea2d2618f00f2894 (2026-12-31) -->
# Lessons from merged work

改动源码或评审 PR 前先读本页活跃条目。本页只留可公开的工程反模式与正反例，**严禁写入密钥、内部地址、本机绝对路径或未公开信息**。

- **预算**：活跃账本上限 `200 行 / 16 KB`（由 [verify-agents-md.test.mjs](plugins/scripts/verify-agents-md.test.mjs) 在 CI 强制校验）。逐日复盘流水留在复盘 PR 正文或 commit body，不写入本页；增量信号由 [analyze-lessons-signals.mjs](plugins/scripts/analyze-lessons-signals.mjs) 定期提取。
- **代谢**：① 能写成脚本 / CI / Hook 守卫的教训优先直接转门禁，门禁上线后从活跃区移入「已毕业」；② 无法机检的规则跨复盘批次命中 `seen ≥ 3` 后压成 1–2 句晋升 [AGENTS.md](AGENTS.md) 或 [子系统文档](docs/subsystems.md)；③ 连续 30 天未再命中的 `seen 1` 条目归档清理。

## 活跃规则

### 验证与门禁

- **新增回归测试必须接入强制门禁并覆盖端到端真实路径**（`seen 2` · 最近 `2026-11-26`）
  - 为什么：只写文件不接 CI 链或只测上层 helper，回归时不会拦截真实故障。
  - 反例：#24（新测试初版未接入 `app` check 链）、#26（未登记 `governance-manifest.json` 致 CI 连红）、#31 初版 `cd4c0dc`（漏掉导入 → 槽位 → readiness 链路）。
  - 正例：#31 `3b642a8`（补端到端 `jsonDocumentExecution.test.mjs`，旧 head 5 fail → 新 head 5 pass）。
  - #299 新增第九个 live QA stage 后合入，必需 CI 仍绿。`live-qa.test.mjs` 在静态门禁测试清单之外，本地 `test:gates` 在主干报 `9 !== 8`。#312 从阶段契约派生集合并验证内容和 adapter，定向测试 10/10。 [#310](https://github.com/omnimux-ai/omnimux-client/issues/310) [#312 评审](https://github.com/omnimux-ai/omnimux-client/pull/312#pullrequestreview-6068166075)

- **测试汇总必须把 skip 当作独立判定维度：环境性 skip 必须显式标记并判非通过，设计性 skip 只能显示类别；须按测试运行器及报告格式解析，任何未分类 skip 都按 fail-closed 处理**（`seen 2` · 最近 `2026-11-28`）
  - 为什么：`judge()` 只统计 `fail`/`cancelled` 时，探针缺失或 Vitest skip 会以 `ok` 收场，直接违反「环境不可用不得伪装成 pass」；只用自由文本猜原因又会误伤合法平台跳过。
  - #284 `4002111a` 的 runner 在无 Chrome 时仍汇总通过。#298 已合入 `c5d64961`，补齐 `[environment-unavailable]`、suite skip 与 Vitest summary 解析，延续 #286 同一事件。
  - 正例：#298 的 `parseTap()` 将 `describe.skip` 的 `type:'suite'` 单独计数，`parseVitestSummary()` 对 `Tests ... skipped/todo` fail-closed；真实无 Chrome 运行 `omnimux-analytics` 为 `skip=3 (environment=3, by-design=0)` exit 1，真实 Chrome 为 136/136 exit 0。
  - #419 补齐 Vitest TAP 的嵌套 `SKIP`/`TODO`，单独覆盖缺少汇总数的报告。关联回归由 Quality Gate 执行。 [#419](https://github.com/omnimux-ai/omnimux-client/pull/419)

- **公开仓每个合并 PR 必须绑定可追踪 Issue（`Closes/Fixes #...`）或在正文记录明确豁免；完整新插件、发布链与大范围改动不得以无 Issue 状态进入合并队列**（`seen 2` · 最近 `2026-11-26`）
  - 为什么：无 Issue 时无法回溯需求、验收边界、责任与回滚决定。
  - #299 `a6482ddb` 交付完整 PiBrowse 插件，仅引用 spec。#316 `a9ec0206` 修订同插件的 IPC 契约和用户入口，正文仍无工单关联或豁免。 [#299](https://github.com/omnimux-ai/omnimux-client/pull/299) [#316](https://github.com/omnimux-ai/omnimux-client/pull/316)
  - #312 关联 #310 并随合入闭环，#308 为纯文档复盘记录了明确豁免。

### 契约与运行时边界

- **工具与模型目录改动必须用变异快照、越界入参与真实跨插件句柄验证，禁止只靠内置静态快照或极简合法入参判绿**（`seen 2` · 最近 `2026-12-29`）
  - 为什么：静态快照掩盖下架旧模型与新协议别名缺失，极简 `integer: 1` 或 `enum[0]` 掩盖条件必填与无范围报错，单插件 mock 掩盖上下游受管媒体交接拒读。
  - 反例：#1453 之前，`omnimux_text_complete` 暴露已下架模型且 Contract v2 缺 `vision_chat` 别名；历史视频拆解会话中，`clip_look_media` 越界仅报笼统 `invalid-json` 且下游拒读上游原片路径。
  - 正例：#1436（PR #1437，`pnpm tool:errors` 集中观测本机工具错误）；#1453（PR #1456，动态对齐实时网关快照、补齐 v2 只读别名、清理模板旧模型硬编码，并补齐双向证伪单测）。

- **同一次模型或目录调用只解析并透传一份网关快照，全路径统一模型设置优先级并按模态隔离 BYOK**（`seen 2` · 最近 `2026-12-28`）
  - 为什么：同一次调用内多次读取全局快照会造成目录/路由/计费口径分裂，散落的模型回退逻辑会让用户配置失效或把文本/社媒请求误派到仅支持媒体的渠道。
  - 正例：#1232（文本与媒体路由单次快照透传）、#1235（补齐 6 处兄弟快照/BYOK 模态/语音分组缺口）、#1388（统一优先级 `explicit → toolModel → defaultAnalysisModel/defaultTextModel → session model → live snapshot default`）。

- **长耗时后台任务与提取/生成媒体必须落盘持久化到项目或受管目录并具备重启恢复，不得依赖易失临时态或内存回调**（`seen 2` · 最近 `2026-12-27`）
  - 为什么：只放临时目录或内存态会在会话切换、重启或插件重载后丢失结果并制造孤儿任务。
  - 正例：#1244（工作流提取/导入媒体落盘项目目录）、#1286 / #1309 / #1312（分三批统一全插件异步任务恢复与持久化状态机）。

- **垂直领域提示词须按工具激活门控，可变动态上下文一律走 `systemPrompt.context`（`interpolate: false`），禁止改写静态系统提示词前缀**（`seen 2` · 最近 `2026-12-28`）
  - 为什么：无条件注入全部领域说明会挤爆上下文预算，把动态状态放进 `systemPrompt.section` 会破坏提示词缓存前缀命中率。
  - 正例：#1049（对齐 `systemPrompt.section` 契约）、#1080 / #1084（`omnimux_activate_tools` 按需激活与隐式解锁通知）、#1368（`host-kit` 按工具激活门控提示词）、#1382（迁至 `systemPrompt.context` 并加 `omnimux:task-anchor` 与缓存命中遥测）。

- **跨源浏览器扩展与桌面壳联动改动必须挂接真实宿主鉴权链，覆盖外部浏览器未登录态，并保持唤起协议只读与通道动态注入**（`seen 1`，最近 `2026-12-29`）
  - 为什么：用裸 HTTP Server 加放行假桩会完全绕过 `dsh-client-connection` 跨站拦截和 `SameSite=Strict` Cookie 边界，且漏测纯桌面端用户外部浏览器未登录场景；在插件层硬编码测试协议名会破坏产品基线。
  - 反例：历史配对用例 `authorizeHost: () => undefined` 未拦住上游鉴权收紧后的跨站 `403` 与纯桌面 `401`；`tests/e2e/` 写死 macOS Chromium 路径且被默认 CI 排除。
  - 正例：#1451（真 `WebServer` + `ClientConnection` 集成测进入默认 CI + 真浏览器配对 E2E + 桌面审批悬浮卡）、#1458（只读自动置前与动态协议读取，零基线白名单）。

- **超时竞态与外部浏览器目标必须闭环取消与归属校验，禁止无观察 `Promise.race`、泄漏新建标签页或用入参推断归属**（`seen 1`，最近 `2026-12-30`）
  - 为什么：`Promise.race` 超时后未给底层 Promise 挂拒绝处理或 `AbortSignal` 写盘守卫，会触发 `unhandledRejection` 并在退避后继续并发写库；新建 CDP 空白页若在 attach 失败时不关闭会随重试持续泄漏，用配置项冒充实际归属还会误操作用户标签页，重试循环不透传剩余壁钟预算会放大实际超时耗时。
  - 正例：#1505 / PR #1525（`rival-refresh.js` 与 `rival-accounts-service.js` 透传 `AbortSignal`、拦截延迟拒绝并在写盘前校验中止态；`pibrowse-pages.js` 透传剩余 `attachTimeoutMs`，`cdp-session.js` 在 attach 失败调用 `Target.closeTarget` 清理孤立页并以 `ownsBlankTaskTarget` 导出实际归属 `blankTaskTarget`，`resident-session-pool.js` 据此校验归属）。

- **宿主 DOM/Slot 扩展与 UI 入口退役必须做跨区碰撞隔离、真实包装 DOM 还原与兄弟入口可达核对**（`seen 1`，最近 `2026-12-31`）
  - 为什么：官方 DSH 左右侧栏等兄弟包共享同名 CSS Module 类名（如 `moreMenu`/`moreAnchor`/`iconButton`/`session`），全局子串选择器或 `document.body` 观察器会误伤兄弟区域浮层；`list` slot 运行时外包 `[data-slot-item]`、引导项 ID 含多层冒号，简化假桩会漏测真实行为；退役旧侧栏插件若只验左侧入口会遗漏右侧引导页「更多工具」等兄弟入口。
  - 反例：#1226 退役 `dsh-better-sidebar` 后未校验右侧栏「更多工具」致下拉菜单缺少插件；`MORE_MENU_SELECTOR` 全局命中 `GuideMoreMenu` 把右侧菜单拉到左侧轨；初版修复漏包 `[data-slot-item]` 致分隔线恒隐、用 `indexOf(':')` 截断带冒号 `kind`、且未对 `guide-unpinned` 同步做正式渠道 Alpha 门控。
  - 正例：#1795 / PR #1796（按区域属性与 `data-omnimux-guide-more-item` 双保险隔离左右菜单 + 兄弟触发器排除 + `[data-slot-item]` 真实包装 E2E + `resolveGuideEntryKind` 最长前缀解析 + 双分支 Alpha 门控）。

### 打包与基线

- **打包与恢复归档必须用真实物理产物树验证，防 `.asar` 虚拟视图、稀疏文件与误裁 `node_modules`**（`seen 2` · 最近 `2026-11-20`）
  - 为什么：Electron Node 模式默认将 `.asar` 当虚拟目录、`tar --format=pax` 默认写入 GNU sparse 路径，按目录名裁剪还会误删包内 `dist/node_modules`，均须在真实物理产物树上校验。
  - 反例：#73 旧 head `74c10c2`（误裁 `pnpm/dist/node_modules` 致 `node-gyp` 失败）、#139→#142（`upgrade-dev` 缺 `ELECTRON_NO_ASAR=1` 且 `tar` 缺 `--no-read-sparse` 导致恢复归档校验失败）。
  - 正例：#73 `6980f56`（仅过滤 workspace 包并实跑 `preparePayload`）、#142 `deefbea0`（加 `ELECTRON_NO_ASAR=1` 与 `tar --no-read-sparse`/`-S` 并校验物理树哈希）。

## 已毕业（已转规则或门禁）

| 主题 | 落地位置 |
|---|---|
| 发布链路预演（`seen 3`） | [AGENTS.md · 发布链路预演](AGENTS.md#发布链路预演) · [verify-plugin-index.mjs](app/scripts/verify-plugin-index.mjs)（PR #97 / #130） |
| 合并前实测必验桌面交互（`seen 3`） | [AGENTS.md 合并前实测必验桌面交互](AGENTS.md#合并前实测必验桌面交互) · [verify-desktop-acceptance.mjs](app/scripts/verify-desktop-acceptance.mjs)（#97 / #131）。#323 的隔离 Dev 验收推迟至合入后，#327 / #335 的无头 Chromium 测试模拟原生拖拽命中，实际桌面点击仍须另验。 |
| `fix:` 回归测试存在性门禁 | [AGENTS.md · 一坑一测试](AGENTS.md#一坑一测试) · [verify-fix-regression-test.mjs](plugins/scripts/verify-fix-regression-test.mjs)（PR #207） |
| 真实非空载荷与双向证伪回归测试（`seen 3`） | [AGENTS.md · 一坑一测试](AGENTS.md#一坑一测试)（#18/#49/#53/#90/#107/#132/#142） |
| UI 真实渲染几何、连续操作与浮层防透底（`seen 3`） | [AGENTS.md · 合并与复核](AGENTS.md#合并与复核) · [guard-no-transparent-popover.mjs](plugins/scripts/guard-no-transparent-popover.mjs)（#45/#54/#112→#116/#155/#171） |
| 公开文档 DSH 运行时版本声明一致性 | [verify-docs-dsh-version.mjs](scripts/verify-docs-dsh-version.mjs) · [workspace-check.mjs](scripts/workspace-check.mjs)（PR #256） |
| 网关、目录与宿主运行时契约单一真源（`seen 3`） | [AGENTS.md · 硬约束](AGENTS.md#硬约束) · [verify-dsw-tokens.mjs](plugins/scripts/verify-dsw-tokens.mjs)（#264 / PR #266） |
| 入队前留下绑定最终 head 的公开独立评审记录（`seen 3`） | [AGENTS.md 合并与复核](AGENTS.md#合并与复核)（#271→#274 / #317 / #319 / #371–#396 批次；正例 #398） |
| 根 `bundle.lock.json` 已退役改为实时解析校验（避免跨插件并行冲突） | [AGENTS.md 工作区元数据](AGENTS.md#验证按改动边界选最小集) · [bundle-lock.mjs](scripts/bundle-lock.mjs) |
| 插件入口与运行时回归挂接真实宿主包与代理（`seen 3`） | [AGENTS.md / 硬约束](AGENTS.md#硬约束) / [cli-reasoning-compat.test.mjs](app/scripts/cli-reasoning-compat.test.mjs)（#239 / #253 / #259 / #316 / #764 / #867 / #868） |
| 异步交接带作用域与代际取消、重启恢复及主线程无同步 I/O（`seen 3`） | [AGENTS.md / 硬约束](AGENTS.md#硬约束)（#129 / #144 / #162 / #177 / #182 / #863–#936 / #996） |
| 安全边界纵深防护与运行时前置护栏（`seen 3`） | [plugin-security-boundaries.md](plugins/docs/contracts/plugin-security-boundaries.md) · [runtime-guard.js](plugins/plugins/omnimux/src/tools/runtime-guard.js) · [verify-gate-mutations.mjs](plugins/scripts/verify-gate-mutations.mjs)（#1109 / #1114 / #1337 / #1377） |
| 脚本与物化夹具复现单仓布局及最低运行时（`seen 3`） | `worktree-primary-cleanliness` · `worktree-delivery` · `host-runtime-layout` 门禁（#272 / #578 / #582 / #586 / #1148 / #1150） |
| 跨插件受管媒体经 Hub `mediaResolver` 鉴权与规范相对地址收口（`seen 3`） | [plugins/plugins/omnimux/AGENTS.md](plugins/plugins/omnimux/AGENTS.md)（#1396 / #1404 / #1414 / #1729 / PR #1732） |
