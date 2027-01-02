# 子系统文档与评审

改动前从对应主文档找到行为约定，再沿源码入口核对当前实现。主文档描述已经交付的行为。计划和取舍留在工单或规格。

| 子系统 | 主文档 | 源码入口 | 验证命令 |
| --- | --- | --- | --- |
| 桌面更新体系 | [稳定版更新与隔离恢复](../app/docs/architecture.md#稳定版更新与隔离恢复) · [英文版](../app/docs/architecture.en.md#stable-updates-and-isolated-recovery) | [更新引擎](../app/dsh-desktop-next/src/omnimux-updater/index.ts) · [清单验签](../app/dsh-desktop-next/src/omnimux-updater/signature.ts) · [Host 任务守卫](../app/dsh-desktop-next/src/host/update-tasks.ts) · [Next 主进程](../app/dsh-desktop-next/src/main.ts) · [发布元数据](../app/scripts/build-release-metadata.mjs) | 在 `app/` 运行 `corepack yarn test:release-guards` 与 `corepack yarn workspace dsh-desktop-next test`。 |
| 桌面原生文件选择 | [架构说明](../app/docs/architecture.md#插件的原生文件选择) / [英文版](../app/docs/architecture.en.md#native-file-selection-for-plugins) | [桌面实现](../app/dsh-desktop-next/src/native-file-picker.ts) / [Next 主进程](../app/dsh-desktop-next/src/main.ts) / [Next preload](../app/dsh-desktop-next/src/preload-app.ts) / [共享选择器](../plugins/packages/dsh-ui-kit/src/native-file-picker.js) | 从仓库根运行 `node --test plugins/packages/dsh-ui-kit/src/native-file-picker.test.js`。桌面变更按 [app 规则](../app/AGENTS.md)补受影响的壳测试和运行态验证。 |
| 插件 Agent 工具契约 | [工具契约清单](../plugins/docs/contracts/plugin-agent-tools-inventory.md) | [Hub 注册入口](../plugins/plugins/omnimux/src/host/apply.js) · [工作流工具注册](../plugins/plugins/omnimux-workflow/src/workflow/agent/agentTools.ts) · [工具检查](../plugins/scripts/verify-plugin-agent-tools.mjs) | 从仓库根运行 `corepack pnpm --dir plugins verify:tools` 和 `corepack pnpm --dir plugins test:agent-tools`。 |
| 本机 CLI 接入 | [启动、授权和主聊天连接](../plugins/docs/contracts/local-agent-connection.md) · [有状态 ACP 通道契约](../plugins/docs/contracts/local-agent-connection.md#有状态本地-acp-模型通道契约) | [CLI 启动](../plugins/plugins/omnimux/src/agents/local.js) · [Agent 路由](../plugins/plugins/omnimux/src/agents/http.js) · [品牌注册表](../plugins/plugins/omnimux/src/agents/cli-registry.js) | 从仓库根运行 `node plugins/scripts/verify-local-cli-acp-contract.mjs` 与 `corepack pnpm --filter omnimux test`，按[隔离桌面验收](../specs/fix-cli-launch-composer-readiness.spec.md#验收)复测。 |
| Bot 会话与任务 | [Bot 插件说明](../plugins/plugins/omnimux-bots/README.md) | [宿主任务路由](../plugins/plugins/omnimux-bots/src/host/index.js) / [Bot 客户端入口](../plugins/plugins/omnimux-bots/src/client/index.js) / [首页工作区组合](../plugins/plugins/omnimux/src/client/bot-workspace/index.js) | 从仓库根运行 `corepack pnpm --filter omnimux-bots test`，按[验收项](../specs/bots-projects-demo.spec.md#桌面接入时要验证什么)复测。 |
| 画布剪辑 | [画布归属与实时控制](../plugins/docs/contracts/clip-live-control.md) | [媒体路由 Seam](../plugins/plugins/omnimux/src/host/media-resolver.js) · [资产媒体提供器](../plugins/plugins/omnimux-assets/src/media-provider.js) · [灵感媒体提供器](../plugins/plugins/omnimux-inspiration/src/media-provider.js) · [商品媒体提供器](../plugins/plugins/omnimux-products/src/media-provider.js) · [画布事件](../plugins/plugins/omnimux-workflow/src/shared/clip/clipEvents.ts) · [剪辑事件桥](../plugins/plugins/omnimux-clip/src/client/CanvasBridge.js) · [工程 Store](../plugins/plugins/omnimux-clip/src/store/projectStore.js) · [媒体对账](../plugins/plugins/omnimux-clip/src/media/reconcile.js) | 从仓库根运行 `corepack pnpm --filter omnimux-clip test`，按[统一媒体规格](../specs/clip-media-unification.spec.md)、[商品媒体统一规格](../specs/clip-product-media-unification.spec.md)与[阶段 1 规格](../specs/clip-phase1-160.spec.md)复测画布。 |
| 画布生成 | [画布生成契约](../plugins/docs/contracts/canvas-generation.md) | [分组能力](../plugins/plugins/omnimux-workflow/src/shared/validation/lineConstraints.ts) · [运行准入](../plugins/plugins/omnimux-workflow/src/workflow/execution/prepareExecutionAdmission.ts) · [网关目录转换](../plugins/plugins/omnimux/src/catalog/gateway-contract.js) | 从仓库根运行 `corepack pnpm --dir plugins run verify:model-contracts`，按[当前规格](../specs/canvas-group-capabilities.spec.md#验收标准)复测桌面。 |
| 插件分层与发布生命周期 | [插件分层与治理规范](plugin-lifecycle.md) | [分层配置](../app/config/plugin-tiers.json) / [对齐检查](../app/scripts/plugin-tiers.mjs) / [运行时生命周期](../plugins/plugins/omnimux/src/plugin-lifecycle.json) / [npm 发布自检](../plugins/scripts/release-check.mjs) | 从仓库根运行 `node app/scripts/plugin-tiers.mjs --check`、`node scripts/workspace-check.mjs --check` 与 `node --test app/scripts/plugin-tiers.test.mjs plugins/scripts/release-check.test.mjs`。 |
| 跨仓 Skill 治理 | [跨仓 Skill 资产分层治理契约](../plugins/docs/contracts/cross-repo-skill-governance.md) | [四象限登记表](../plugins/docs/contracts/cross-repo-skill-governance.json) / [预设货架真源](../plugins/presets/omni-agent/preset-shelf.json) / [预设生成脚本](../plugins/scripts/generate-preset-skills.mjs) / [内核哈希核验](../plugins/scripts/verify-skill-kernel-sync.mjs) | 从仓库根运行 `node plugins/scripts/verify-skill-kernel-sync.mjs` 与 `node plugins/scripts/generate-preset-skills.mjs --check`。 |
| 插件安全边界 | [插件与宿主运行时安全边界契约](../plugins/docs/contracts/plugin-security-boundaries.md) | [SSRF 守卫](../plugins/packages/host-kit/src/ssrf.js) / [前置硬护栏](../plugins/plugins/omnimux/src/tools/runtime-guard.js) / [边界校验脚本](../plugins/scripts/verify-plugin-boundaries.mjs) / [门禁变异测试](../plugins/scripts/verify-gate-mutations.mjs) | 从仓库根运行 `corepack pnpm --dir plugins run check:boundaries && corepack pnpm --dir plugins run test:gate-mutations && node --test plugins/packages/host-kit/test/ssrf.test.mjs`。 |
| 按需工具域激活与缓存安全上下文 | [工具按需激活规格](../specs/feat-on-demand-tool-activation.spec.md) / [缓存安全上下文规格](../specs/ctx-cache-safe-anchor-telemetry.spec.md) | [激活协调器](../plugins/plugins/omnimux/src/tools/activation.js) / [领域注册表](../plugins/plugins/omnimux/src/tools/domains.js) / [任务锚点](../plugins/plugins/omnimux/src/session/task-anchor.js) / [缓存遥测](../plugins/plugins/omnimux/src/session/cache-telemetry.js) / [域门控 helper](../plugins/packages/host-kit/src/tools.js) | 从仓库根运行 `corepack pnpm --dir plugins run test:agent-tools` 与 `node --test plugins/plugins/omnimux/src/session/task-anchor.test.js plugins/plugins/omnimux/src/session/cache-telemetry.test.js`。 |
| 工具自愈诊断与真实轨迹评测 | [自愈诊断规格](../specs/tools-self-healing-diagnostics.spec.md) / [轨迹评测规格](../specs/eval-tool-routing-trajectories.spec.md) | [错误信封](../plugins/plugins/omnimux/src/errors/omnimux-error.js) / [工作流诊断](../plugins/plugins/omnimux-workflow/src/workflow/agent/workflowDiagnostics.ts) / [回放评测](../plugins/scripts/agent-tools-suite/eval-runner.mjs) / [真实模型评测](../plugins/scripts/agent-tools-suite/live-eval.mjs) | 从仓库根运行 `corepack pnpm --dir plugins run test:agent-tools`；可选真实模型评测：`corepack pnpm --dir plugins run eval:agent-tools:live`（需显式配置环境变量）。 |
| 对话原位故障修复 | [原位故障修复规格](../specs/in-place-failure-recovery.spec.md) | [失败上下文记录](../plugins/plugins/omnimux/src/session/failure-context.js) / [失败上下文路由](../plugins/plugins/omnimux/src/session/failure-http.js) / [前端修复组件](../plugins/plugins/omnimux/src/client/failure-recovery/TurnFailureRecoveryCard.jsx) / [发送恢复条](../plugins/plugins/omnimux/src/client/failure-recovery/FailedSendRecoveryBar.jsx) | 从仓库根运行 `node --test plugins/plugins/omnimux/src/session/failure-context.test.js plugins/plugins/omnimux/src/client/failure-recovery/classify.test.js plugins/plugins/omnimux/src/client/failure-recovery/components.test.js plugins/plugins/omnimux/src/client/failure-recovery/slot-registration.test.js plugins/plugins/omnimux/src/client/failure-recovery/failure-recovery.e2e.test.js`。 |
| 客户端全局 Seam 契约 | [客户端 Window Seam 契约](../plugins/docs/contracts/client-window-seams.md) | [边界校验脚本](../plugins/scripts/verify-plugin-boundaries.mjs) | 从仓库根运行 `corepack pnpm --dir plugins run check:boundaries`。 |
| 视觉设计系统与文案门禁 | [DESIGN.md](../DESIGN.md) / [UI 文案命名契约](../plugins/docs/contracts/ui-copy-naming.md) | [UI Kit 入口](../plugins/packages/dsh-ui-kit/src/index.ts) / [Token 校验](../plugins/scripts/verify-dsw-tokens.mjs) / [浮层防透底](../plugins/scripts/guard-no-transparent-popover.mjs) | 从仓库根运行 `corepack pnpm --dir plugins run verify:dsw-tokens && corepack pnpm --dir plugins run guard:popover`。 |

## 更新或新建主文档

现有主文档已负责这项行为时，直接在同一 PR 更新对应段落。新增需要长期维护的子系统或独立行为，而且现有主文档没有合适归属时，在同一 PR 新建一页并挂到上方索引。其他页面用链接引用这份主文档，已有试点拆分出新页时也从原主文档链接到新页。

新页写清职责与边界、实现以哪里为准、主要入口及状态变化、正常结果和相关的失败或兼容行为。链接实际源码和可运行的验证命令。

## 开 PR 前核对

实施 Agent 对照最终 diff 检查接口、默认值、状态转换、运行路径、兼容性和失败行为。对每条实际变化，记录触发条件和改前改后行为，指明更新或新建的文档段落，再列出覆盖该行为的测试或实测结果。例如 `旧壳打开文件选择时改为提示更新 → 架构说明 / 原生文件选择 → 旧壳兼容测试通过`。

只调整内部实现时，写明核对过的页面和行为保持一致的依据。重新推送后更新记录。

保存一份 JSON 数组作为任务私有证据。每个对象有 `subsystem`、`document`、`decision`、`behavior`、`evidence` 五个字段。子系统 ID 为 `desktop-file-picker` 或 `plugin-agent-tools`。主文档使用上表中文页面的仓库相对路径，决定为 `updated` 或 `unchanged`，其余两项为单行说明。

同一子系统有多条变化时，在 `behavior` 逐项编号并写对应段落，在 `evidence` 沿用同一组编号写验证结果。已有试点拆分新页时，`document` 保留原主文档路径，原页补链接后记为 `updated`，新页的路径和段落写在 `behavior`。试点之外新建子系统的记录直接写在 PR，沿用相同的行为、段落和证据格式。

只把可公开的内容放入作者记录。从仓库根运行 `node plugins/scripts/docs-impact.mjs <记录路径>` 生成可粘贴到 PR 的段落，保留段落两侧的标记。

`auto:run` 提供 `OMNIMUX_DOCS_IMPACT_PATH` 给实施命令，也可通过 `--docs-impact` 接收既有记录。作者记录齐备后，脚本在依赖缺失或锁文件、工作区清单变动时，在隔离工作树按锁文件安装依赖。开出试点 PR 后，脚本把任务快照、作者记录和测试证据交还协调 Agent。

## 评审及合并

1. 协调 Agent 刷新目标基线，在干净的任务工作树用 `node plugins/scripts/review-packet.mjs` 生成评审包。传 `--spec` 指向已提交规格，或传 `--issue-snapshot` 指向已核实的 Issue 快照。为每份测试证据传 `--evidence`，试点改动另传 `--docs-impact`。证据里记录完整 head。脚本在提交前跑的测试，由协调 Agent 在干净的候选提交上复验适用项后提交证据。
2. 独立子代理在新上下文读取评审包和 base/head 源码，先列出变化，再逐条核对文档段落和实际验证结果。遗漏行为、表述不符或证据未覆盖声称的行为时，退回原 PR 修补，更新提交后重新派发。子代理直接返回包含提交身份和证据的 JSON，协调 Agent 保存到私有证据目录。
3. 协调 Agent 在本工作树运行 `node plugins/scripts/docs-review-merge.mjs --pr <编号> --packet <评审包> --result <子代理结果>`。命令核对 PR 的文档记录、base/head、评审、必过检查和队列状态，通过 GitHub 的 expectedHeadOid 参数绑定已评提交后入队。合入后按 [仓库交付规则](../AGENTS.md#合并与复核)核对最终版本，适用的 Dev 运行证据由桌面 Bot 提供。

首批 10 个命中试点的合并 PR 记录合入前发现数、合入后关联文档补修数、首条发现到修正提交的时间，以及从派评审到可入队新增的等待时间。把可公开的统计与相关 PR 链接放在交付证据，复评试点范围时一起核对。
