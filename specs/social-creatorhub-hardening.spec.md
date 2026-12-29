# 社媒运营插件四支柱可靠性与风控加固规格

- **关联工单**：Closes #1440
- **所属包**：`plugins/plugins/omnimux-social`
- **决策级别**：`L2-Heavy`
- **决策类型**：`architecture`

## 假设

1. 在不启用 `Runtime.enable`、`Debugger.enable`、`Console.enable` 且保持 `cdp.clickPoint` 默认 `mode: 'fast'` 的前提下，于被动 `Network.responseReceived` / JSON 响应解析中拦截平台 HTTP 461/471/429/401 与已知风控码，配合读路径独立冷却（`readCooldownUntil`）、同出口熔断跨账号早停以及限定平台域名的 HTTPS 验证直达地址（`verificationUrl`），可显著降低触发人机验证后的无效重复抓取与二次升级风险。
2. 在发布适配器层补齐字素安全 UTF-16 截断、`elementFromPoint` 遮挡命中检测、引导浮层关闭、`#` 话题联想框 Escape 收起与回读重试、小红书暂存草稿二次弹窗安全确认、以及抖音精确文案绑定与上传稳态复核，可在不牺牲 `XHS-PUBLISH-BTN` 闭合影子根快路径及 `uncertain` 锁的前提下，减少错点、提前抢点与静默截断。
3. 在只读采集阶段按需开启 `Network.setBlockedURLs` 屏蔽视频/字体资源（并在 `finally` 中必清）、按代理与重型平台自适应导航超时、将登录态探测失败退避持久化到 `0o600` 文件（换出口自动清零），并区分明确地区受限与登录失效，可减少无效流量、慢代理误杀与重启后探测风暴。
4. 将脱敏通知回执持久化至 `0o600` 文件（维持 50 条上限）、新增 15 分钟同账号同类型风险告警去重，并在风控页提供「去验证」直达按钮，可提升无人值守排障闭环效率且零密钥泄露。

## 证伪方式

1. **单元与集成回归测试**：在工作树执行 `corepack pnpm --dir plugins --filter omnimux-social test`，验证新增的 URL 校验、媒体屏蔽与 `finally` 复位、HTTP 461/429/401 早停、读写冷却与出口熔断、文本字素截断与弹窗安全过滤、持久化退避与地区受限识别、回执持久化与去重等断言全部通过，且既有 443 条用例零回归。
2. **安全与门禁校验**：执行 `corepack pnpm --dir plugins --filter omnimux-social build`、`verify:stages`、`verify:dsw-tokens`、`guard:popover`、`verify:decision-research`、`test:agent-tools`、`node scripts/workspace-check.mjs --check` 与 `corepack pnpm prepush:check`，确认零 `Runtime.enable`、零中点文案、双语词条键集合完全一致、无密钥泄露与无公开仓红线违规。
3. **浏览器实景验证**：使用构建后的产物渲染 `RiskGuardTab`（含亮/暗双主题与 390px 窄屏），核查「去验证」按钮与冷却信息无遮挡、无横向溢出、零控制台报错。
4. **回滚触发条件**：若任何加固逻辑导致既有发布快路径（如小红书闭合影子根提交、TikTok `/about` 访客跳转判定、通知 50 条上限）回归，或出现未在 `finally` 清除的 `Network.setBlockedURLs` 状态残留，则回退对应模块改动并修正契约。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture
- 决策边界：加强 `plugins/plugins/omnimux-social` 的风控早停与验证直达闭环、小红书/抖音发布可靠性、只读采集省流与登录探测持久化退避、以及脱敏通知回执持久化；不可改动红线包括严禁 `Runtime.enable`/`Debugger.enable`/`Console.enable`、默认 `mode: 'fast'`、`agent_usable`/`manualOverride` 仅限 UI、`confirm: true` 守卫、`uncertain` 不自动重试、AGPL-3.0 进程外隔离，以及不引入第 11 平台或第三方代码复制。

### 对标 1：3441293738/creatorhub

- 来源：3441293738/creatorhub
- 固定版本：efd37cc8 (v0.14.1)
- 证据引用：https://github.com/3441293738/creatorhub/commit/9a4821a36d ; https://github.com/3441293738/creatorhub/commit/4c85f8836a ; https://github.com/3441293738/creatorhub/commit/8b4282fb8d ; https://github.com/3441293738/creatorhub/commit/09c3f93e59 ; https://github.com/3441293738/creatorhub/commit/a0812b1f07 ; https://github.com/3441293738/creatorhub/commit/80d1802969 ; https://github.com/3441293738/creatorhub/commit/fbc23e7829 ; https://github.com/3441293738/creatorhub/commit/c7cf5eb60a ; https://github.com/3441293738/creatorhub/commit/b9ef023780
- 证据等级：source-read
- 许可证核验：自定义源码公开协议（Source-Available License，非 OSI 标准开源协议）；仅研究工程思想、状态机边界与故障防护策略，100% 原创 Node/React 洁净室实现，未复制任何第三方源码、文案、图标、选择器字面量或素材。
- 借鉴点：平台限定域名验证页 URL 记录与「去验证」直达闭环；HTTP 461/471/429/401 响应与风控码早停及同账号/同出口冷却熔断；失效或暂停账号发布与采集硬拦截；只读采集屏蔽视频字体资源；字素边界 UTF-16 安全截断、`elementFromPoint` 遮挡检测、功能引导关闭、话题联想 Escape 收起与二次草稿弹窗保护；抖音上传 100% 到转码稳态复核与精确按钮文案匹配；登录探活跨重启持久化退避（换出口清零）与地区受限防误判；慢代理自适应导航超时。
- 不采用及原因：不接入 AdsPower 或比特浏览器外部耦合（本仓维持 `src/engine/driver.js` 进程外隔离）；不引入评论监控、私信同步与推荐流抓取等超出当前插件范围的业务模块；不扩展第 11 平台海外小红书 RedNote；不照搬 Python/Playwright 进程内执行与 Win32 窗口置后 hack。
- 反面样本或已知限制：上游为 Python + Playwright 进程内架构，依赖 Win32 API 操控窗口层级易受系统升级影响；`fbc23e7829` 暴露出参数未透传导致省流开关静默失效的风险；自定义协议限制衍生代码分发，因此严禁代码复用。

### 对标 2：yushui2022/Moltskin-Browser

- 来源：yushui2022/Moltskin-Browser
- 固定版本：98842a74ec2faca34d5ad3ea0d0c157c02f491d8 (v1.0.19)
- 证据引用：https://github.com/yushui2022/Moltskin-Browser/blob/98842a74ec2faca34d5ad3ea0d0c157c02f491d8/moltskin/services/core/humanize.py ; https://github.com/yushui2022/Moltskin-Browser/blob/98842a74ec2faca34d5ad3ea0d0c157c02f491d8/moltskin/services/core/webhooks.py ; https://github.com/yushui2022/Moltskin-Browser/blob/98842a74ec2faca34d5ad3ea0d0c157c02f491d8/moltskin/services/core/social_ops/notifications.py
- 证据等级：source-read
- 许可证核验：MIT 许可，为 `omnimux-social` 既有优先参考标杆（见 `docs/benchmarks.yaml`）；仅借鉴零 `Runtime.enable` 隐匿原则、点击命中拟人化以及终态告警去重与留证契约，未复制任何代码或资产。
- 借鉴点：无 `Runtime.enable` 的孤立世界 CDP 交互与滚动防特征设计；Webhook 告警载荷脱敏、错误码校验与防重复告警节流策略。
- 不采用及原因：不引入上游定制 Chromium 源码补丁维护成本，保持本仓现有 PiBrowse Sidecar 进程外边界与 `dsh-ui-kit` 前端体系。
- 反面样本或已知限制：上游为 Python 实现，多平台 DOM/拟人操作缺乏本仓现有的双阈值上传监控、闭合影子根点击与 `uncertain` 单次提交锁；直接照搬会导致与现有 Node 驱动与测试契约冲突。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动） | 改动面小，仅修单点 `lastProbedAt` 与文案截断，无持久化文件新增 | 无法阻断 HTTP 461/429 后继续滚动、重启丢失探活退避与通知回执、缺乏「去验证」闭环与遮挡检测 | 批量采集遇到单账号验证码时继续打满同出口其余账号；重启后立刻重新高频探活引发风控；小红书草稿二次弹窗或 Emoji 截断导致发布失败 | 放弃 |
| 方案 B（四支柱分层加固） | 覆盖风控早停与验证直达、发布文本与点击防错、只读采集省流与持久化退避、脱敏回执与告警去重；严格兼容现有快路径与 mocks | 涉及 `cdp-session.js`、`risk/controller.js`、发布适配器、`login-probe.js` 与 `notifier.js` 多文件联动，需严控向后兼容与 `finally` 复位 | 简化单测 mock 可能缺少 `setBlockedMedia`/`onEvent`/`clickBox`，须通过可选链与安全默认回退避免误报；`Network.setBlockedURLs` 若未在 `finally` 清理会影响后续正常浏览 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若被动 `Network` 拦截误触发导致正常 200 响应被中断、或 `setBlockedMedia` 残留导致页面视频上传/预览失效、或 `regionBlocked` 误吞通用 TikTok `/about` 访客跳转判定、或任何新增存储文件泄露明文密钥/token，则判定方案实现有误并立即修补或回退。
- 最小实验：先在工作树落地纯函数与独立单元测试（`sanitizePlatformVerificationUrl`、`text-utils`、`createNetworkCapture`、`probeStateStore`、持久化回执去重），通过后再跑全量 `omnimux-social` 443+ 测试与构建门禁，最后在真实浏览器核查 `RiskGuardTab` 渲染。
- 原创与许可证声明：本规格对应的全部代码、测试与双语文案均为 OmniMux 团队原创 Node/React 洁净室实现，未从 `3441293738/creatorhub` 或 `yushui2022/Moltskin-Browser` 复制任何源码、文案、选择器资产或视觉资源；仓内仍严格遵守 AGPL-3.0 进程外隔离边界。
