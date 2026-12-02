# 统一社媒运营插件阶段二（`RiskController`、浏览器安全发布闭环与 `social_ops` 权限域）规格

- **关联工单**：Issue #565（Stage 2 of 3）
- **所属包**：`plugins/plugins/omnimux-social`、`plugins/plugins/omnimux-market`
- **发布档位**：`alpha`（仅开发目标同步物料化；Stage 3 验收后统一晋升并退役旧插件）
- **存储域**：`$DSH_HOME/omnimux/social/`（含 `accounts.json`、`publish-records.json`、`risk-state.json`、`media/` 与隔离 UDS；与 legacy 插件严格隔离）
- **工作台入口**：Tab ID `omnimux-social:workbench`，完整开放 `账号矩阵`、`内容发布`、`风控守卫`、`运行环境` 4 个等长 4 字工作区

## 目标与架构边界

在 `omnimux-social` Stage 1 底座之上，补齐动态跨号风控、内容寻址媒体暂存、四阶段浏览器安全发布编排、`PlatformAdapter`（P0 TikTok 创作台）、`omnimuxSocial` Cordis Seam、`social_ops` 受控专家权限域以及 `内容发布` / `风控守卫` 两个核心前端工作区：

1. **动态跨号风控引擎（`RiskController`）**：
   - 维护账号 5 态成熟度配额分级（`new` / `warming` / `active` / `cooling` / `restricted`），按账号实施小时级、日级与最小间隔写入配额门禁。
   - **同出口 IP 串行互斥与 900s 熔断器**：同一代理/出口键（`exitKey`）同一时刻仅允许单一账号持有写入互斥锁（并发返回 `409 exit-ip-busy`）；同一出口 IP 连续失败触发 **900s（15 分钟）出口熔断器**，阻断关联同 IP 其他账号连续撞墙。
   - **阶梯退避与 `0/3 -> 3/3` 只读恢复探针**：单号异常自动执行阶梯退避（1m → 5m → 15m → 60m）并降级至 `cooling` / `restricted`；恢复阶段仅允许执行只读登录/健康探针（禁止写入操作），连续 3 次探针通过（`0/3 -> 3/3`）后方可自动回暖。
   - **UI-Only 审计级 `manualOverride`**：人工强制解封/调级强制检验 `caller === 'ui'`、`confirm: true` 与非空审计原因，Agent 或非 UI 调用一律拒绝（`403 permission-denied`），全部操作写入不可变审计日志（`$DSH_HOME/omnimux/social/risk-state.json`，`0o600`）。

2. **内容寻址媒体仓与浏览器安全四阶段发布编排（`MediaStore` + `RecordsStore` + `PublishOrchestrator` + `PlatformAdapter`）**：
   - `MediaStore` 将待发素材按 SHA-256 去重暂存于 `$DSH_HOME/omnimux/social/media/`，拒绝符号链接、路径穿越与超限文件。
   - 四阶段单点发布流转：`draft -> preflight -> inject -> awaiting_confirm -> submitting -> published | needs_human_auth | failed | uncertain`。
   - **`uncertain` 绝对禁盲重试与 `needs_human_auth` 人工接管**：只要单次发布点击已发出而回执超时或状态存疑，状态立即锁死为 `uncertain`；`isRetryableTask({ status: 'uncertain' }) === false`，自动与手动重试一律拒绝（`409 uncertain-locked`），仅支持人工核验创作台后通过带 `confirm: true` 的 `resolve_uncertain` 显式收敛。遇到登录墙、2FA 或 CAPTCHA 立即停机转 `needs_human_auth` 交人工在隔离浏览窗完成，严禁绕过验证。
   - **P0 `TikTokAdapter` 解耦注册**：通过 `PlatformAdapter` 注册表接入 TikTok Creator Studio，保留 `x` / `youtube` / `instagram` 独立适配器边界与隔离浏览窗辅助打开能力，无 Widevine 捆绑、无零凭据直调。
   - **Owner `agent_usable` 强约束继承**：Agent 触发预检/注入/发布必须校验目标账号 `agent_usable === true`，否则直接拒绝（`403 account-not-usable`）。

3. **契约矩阵、`omnimuxSocial` Seam 与 `social_ops` 权限域**：
   - 新增工具 `social_publish_manage` 与 `social_risk_manage`（总计 8 个 `social_*` 工具），与 `/omnimux/social/publish/*`、`/omnimux/social/risk/*` HTTP 路由共享同一 `SocialDispatcher`，破坏性/发布提交/人工覆盖操作强制校验 `confirm: true`。
   - 通过 `ctx.provide('omnimuxSocial', ...)` 暴露只读与受控编排 Seam（并在 `dsh.manifest.json` 的 `seamsProvided` 登记），供上层模块安全消费。
   - 在 `plugins/plugins/omnimux-market/src/expert-tool-domains.ts` 注册 `social_ops` 领域（前缀 `social_`），并将 `mcp__omnimux-social-browser__` 归入 `pibrowse` 原始浏览器域，确保仅获 `social_ops` 授权的专家只可用受控 `social_*` 工具，底层原始 `mcp__omnimux-social-browser__fury_*` 与 `browser_*` 工具默认屏蔽。
   - 修复 `SocialDispatcher` 中 `list_profiles` 接收字符串 `query` 时的内存过滤行为。

4. **四标签前端工作台与 Stage 1 实测问题修复**：
   - 顶部页签扩展为等长 4 字序列：`账号矩阵`、`内容发布`、`风控守卫`、`运行环境`。
   - 补齐 `内容发布` 与 `风控守卫` 全套 `dsh-ui-kit` + `--dsw-*` Token 界面（含 `全部` 首选筛选、`uncertain` 人工核验弹窗、`manualOverride` 审计原因弹窗、`0/3 -> 3/3` 只读探针卡片），零中点分隔符。
   - 修复 Stage 1 实测发现的 390px 窄屏 `FilterBar` 换行挤压与 `fury-agent`/`Chromium Core` 未配置时显示「未安装」文案的问题。

## 假设

1. 将风控状态（`risk-state.json`）与发布任务台账（`publish-records.json`）全部隔离在 `$DSH_HOME/omnimux/social/` 并保持 `0o600` 原子写入，可确保阶段二在不影响遗留 `omnimux-accounts` / `omnimux-publish` / `omnimux-pibrowse` 数据面前提下完成全闭环验证。
2. 以 `PublishOrchestrator` 的单次点击边界、`isRetryableTask(task)` 守卫与 `needs_human_auth` 中断门禁为核心，可在离线假驱动、本地单测及隔离 `--dev` 浏览环境下稳定证伪重复发帖、未授权 AI 代发与越权 `manualOverride`。
3. 将 `mcp__omnimux-social-browser__` 并入 `expert-tool-domains.ts` 的 `pibrowse` 规则同时单独定义 `social_ops`（`social_`），可在 `omnimux-market` 中保证专家只消费受控高层工具，隔离底层浏览器动作。

## 证伪方式

1. **单测、红蓝双向证伪与安全边界测试**：运行 `corepack pnpm --filter omnimux-social test` 与 `corepack pnpm --filter omnimux-market test`，覆盖 `RiskController` 5 态配额、出口 IP 互斥与 900s 熔断、`0/3 -> 3/3` 恢复探针、`manualOverride` 非 UI 拒绝、`PublishOrchestrator` 四阶段流转、`isRetryableTask({ status: 'uncertain' }) === false`、TikTok `needs_human_auth` 检测与 `social_ops` 工具域屏蔽。对 `isRetryableTask` 做反向破坏验证确信必红后恢复。
2. **全量构建与仓内静态门禁**：先跑相关包单测，再执行 `corepack pnpm --dir plugins run build:all`、`corepack pnpm --dir plugins run registry:build`、`node scripts/bundle-lock.mjs`、`node scripts/workspace-check.mjs --check`、`verify:tools`、`test:agent-tools`、`verify:dsw-tokens`、`verify:stages`、`verify:plugin-load`、`registry:verify` 与提交差异门禁。
3. **四页签真实浏览器与隔离 Dev 实测**：在 Stage 2 E2E 与合并后的 `--dev` 物料化运行态中，用真实 Chromium 验证 `内容发布` 草稿创建/预检/注入/单点发布/存疑核验、`风控守卫` 只读探针与审计级 `manualOverride`、亮/暗主题、390px 窄屏无横向滚动条、零中点与零控制台报错。

## 新用户基线

1. 未安装 `fury-agent` 或未绑定代理的新用户打开 `社媒运营` 时，4 个页签均完整可见可用，可创建发布草稿、演练静态一致性预检、查看风控规则和清晰的中文配置提示；遇登录/2FA/CAPTCHA 时明确交人工处理，绝不绕过平台风控或伪造已发布状态。
2. 无账号授权（`agent_usable: false`）或非直接 UI 操作时，Agent 无法越权触发代发或覆盖风控熔断状态。

## 旧标准变更

- 无 Stage 1 已有契约破坏性变更；Stage 2 新增 `social_ops` 领域测试与 Stage 2 模块测试作为增量扩展加入 `omnimux-market` 与 `omnimux-social` 套件。
