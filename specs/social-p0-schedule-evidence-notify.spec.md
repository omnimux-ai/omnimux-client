# 社媒运营插件：定时错峰发布、发布留证截图、一键打开管理页与桌面/Webhook 告警通知

关联工单：`#1240`

## 假设

1. 在现有发布账本中增量扩展 `scheduled`、`paused_schedule` 与 `missed` 三种状态，并通过分片 `setTimeout`（`unref()`）驱动确定性正向随机抖动 `[0, +jitterMinutes]`（基于 `sha256(taskId)`）与错峰间隔，在保留原有 `uncertain` 锁与清理保护语义的前提下，能够避免多账号同秒并发提交与离线补发雪崩。
2. 在任务终态关闭浏览器会话前，以尽力而为方式抓取发布结果 JPEG 截图写入受控 `evidence/` 目录（严格文件名正则、魔数校验、非符号链接 containment、`0o600` 原子写入与 200 张 / 100 MiB LRU 淘汰），配合 hardened 安全响应头与 `PLATFORM_MANAGE_URLS` 一键打开后台管理页，能够让运营人员直接核验异常与发布结果而不阻塞发布主流程。
3. 提供 macOS 原生通知（仅 `execFile` 参数数组调用）与严格 SSRF/DNS 钉扎的 HTTPS Webhook 通知（飞书/钉钉可选 HMAC 签名、企微、Slack、Discord、通用 JSON），并且禁止在用户自定义 Webhook 地址上放开 `allowSyntheticProxy`，能够在零密钥泄露与防内网探测前提下实现可追溯告警送达。

## 证伪方式

1. 若 `publish-scheduler.test.js` 中出现抖动时间为负值、离线超宽限期（默认 60 分钟）任务仍自动补发、同一任务被重复领取两次、同账号遇到 `needs_human_auth` 后剩余定时任务未被暂停，或 `dispose()` 后遗留未清理定时器，则定时错峰调度假设不成立。
2. 若 `evidence-screenshot.test.js` 中允许路径穿越/符号链接/非 JPEG-PNG 内容写入或读取、超出 200 张或 100 MiB 未按最旧时间淘汰，或截图接口缺少 `nosniff` / `sandbox` CSP / `same-origin` CORP 头，则留证存储安全假设不成立。
3. 若 `notifier.test.js` 中允许 `http://`、回环/私网/链路本地 IP 或未钉扎 DNS 的 Webhook 请求发出，或者在配置响应与 50 条回执日志中出现明文 `webhookSecret`，则通知安全假设不成立。
4. 若隔离浏览器验证界面演示稿（亮/暗主题、通知设置弹窗、留证抽屉与大图预览、`390px` 窄屏）出现水平溢出、文字裁切、未鉴权路由可访问或跨站写未被拦截，则阻断合入。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：为 `omnimux-social` 新增定时错峰调度器、留证截图存储与预览路由、一键打开平台管理页动作、桌面/Webhook 告警通知服务及对应 HTTP/Agent 工具契约；保持 PiBrowse 进程外边界、零 `Runtime.enable`、`agent_usable` 仅 UI 可改锁与 `dsh-ui-kit` 视觉体系不变。

### 对标 1：Moltskin-Browser（MIT）

- 来源：yushui2022/Moltskin-Browser
- 固定版本：`98842a74ec2faca34d5ad3ea0d0c157c02f491d8`
- 证据引用：https://github.com/yushui2022/Moltskin-Browser/blob/98842a74ec2faca34d5ad3ea0d0c157c02f491d8/moltskin/services/social_ops/calendar.py 与 https://github.com/yushui2022/Moltskin-Browser/blob/98842a74ec2faca34d5ad3ea0d0c157c02f491d8/moltskin/services/social_ops/notifications.py 与 https://github.com/yushui2022/Moltskin-Browser/blob/98842a74ec2faca34d5ad3ea0d0c157c02f491d8/moltskin/services/core/webhooks.py 及 https://github.com/yushui2022/Moltskin-Browser/issues/102 与 https://github.com/yushui2022/Moltskin-Browser/issues/128
- 证据等级：source-read
- 许可证核验：MIT License，仅吸收调度状态机、告警分层与留证管理设计思路，未复制第三方代码、文案或视觉资产。
- 借鉴点：采用定时错峰与随机抖动防止多账号同秒发布；提供终态失败/人机校验/不确定状态截图留证与一键打开管理页；支持多平台 Webhook 格式化与送达回执日志。
- 不采用及原因：不采用无 SSRF/DNS 钉扎的直连 Webhook（结合 Issue `#128` 暴露的代理绕过与明文风险）；不采用无超时上限与无魔数校验的附件落地；不采用其独立常驻任务后台进程模型，改为随插件生命周期启动和释放的分片定时器；不采用其默认关闭或吞掉校验错误的通知回执策略。
- 反面样本或已知限制：其公开 Issue `#102` 反映调度异常与状态恢复边界需显式可控，Issue `#128` 暴露出未受限外发请求的隐私与安全风险；本方案通过离线超宽限期标记 `missed` 防补发雪崩、同账号鉴权熔断暂停与强制 HTTPS + 公网解析钉扎予以规避。

### 对标 2：PiBrowse（AGPL-3.0-or-later，当前底层驱动）

- 来源：aronhy/pibrowse
- 固定版本：`c72bc3654e7c70d6d5b654c30ee105e99cd60cba`
- 证据引用：https://github.com/aronhy/pibrowse/tree/c72bc3654e7c70d6d5b654c30ee105e99cd60cba
- 证据等级：source-read
- 许可证核验：AGPL-3.0-or-later，保持进程外本地 Sidecar 交互，不修改或内嵌其源码。
- 借鉴点：复用现有隔离 Profile `openUrl` 能力打开各平台 `PLATFORM_MANAGE_URLS`，以及现有 `cdp.captureScreenshot` 与 `mediaStore` 目录安全边界。
- 不采用及原因：不在 Sidecar 侧新增定时状态或通知配置，确保调度账本、留证与告警均由插件层统一持有和审计。
- 反面样本或已知限制：底层仅提供会话级页面操作原语，缺少发布任务调度、截图配额淘汰与 Webhook 外发能力。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动） | 仅保留手动立即发布与纯文本任务状态，零新增状态与外发面 | 无法错峰定时排期，异常发生后无页面现场截图与主动告警，排查需逐个打开账号核验 | 电脑休眠错过的任务只能靠人工记忆；`needs_human_auth` 需人工轮询列表才能发现 | 放弃 |
| 方案 B（推荐方案：插件内分片定时调度 + 受控 LRU 留证 + SSRF 钉扎通知） | 完整覆盖定时错峰、鉴权熔断、应急暂停/恢复、终态截图留证、一键打开管理页与安全桌面/Webhook 告警，向后兼容既有账本 | 新增 2 个核心模块、3 个任务状态、8 个鉴权路由与对应弹窗/抽屉控件，需补全单测与双主题视觉核验 | 宿主机彻底退出期间不会唤醒发布，重开后超过宽限期的任务安全标记为 `missed` 等待人工决定；截图失败不阻断发布结论 | 采用 |

### 证伪条件与最小验证

- 推翻条件：定时调度出现双发、负抖动、离线雪崩补发或 `uncertain` 被误判为可重试；留证接口允许非图像内容、符号链接逃逸或缺失安全响应头；Webhook 允许非 HTTPS 或私网地址外发或泄露密钥；既有 `orchestrator.test.js` 或 `ui-audit-p0.test.js` 回归失败。
- 最小实验：分别编写确定性单测覆盖 `publish-scheduler.js`、`media-store.js` 留证模块、`notifier.js`（本地 mock HTTPS / SSRF 拦截 / HMAC 与 `errcode`）、新路由鉴权与跨站拦截、以及 UI 组件渲染，再通过隔离浏览器核查亮/暗主题、弹窗/抽屉与 `390px` 窄屏布局。
- 原创与许可证声明：本方案涉及的全部 Node.js 与 React 代码均为 OmniMux 原创实现，未复制第三方源码、文案或视觉资产；无需向 `NOTICE` 追加第三方代码复制声明。

## 旧标准变更

- `plugins/plugins/omnimux-social/src/dispatcher-modules.test.js` :: `exports createSocialDispatcher only and preserves all 39 facade keys`
  - 原断言：精确校验 `createSocialDispatcher` 返回对象的 39 个键名。
  - 理由：本 PR 新增终态留证预览接口与通知设置/测试接口（`openPublishEvidencePreview`、`getNotificationConfig`、`saveNotificationConfig`、`sendTestNotification`），需经由统一 `SocialDispatcher` 暴露给 HTTP 路由。
  - 新期望证据：保留原有全部 39 个键并精确校验新增 4 个键（共 43 个键），且不改变 `createSocialDispatcher` 模块导出。
- `plugins/plugins/omnimux-social/src/publish/orchestrator-modules.test.js` :: `orchestrator-runtime pure helpers classify retryability, login validity, targets, summary, and submit errors`
  - 原断言：校验 `getSummaryFromRecords` 仅包含 6 个汇总计数字段。
  - 理由：本 PR 扩展 `PUBLISH_STATUSES` 新增 `scheduled`、`paused_schedule`、`missed` 三态，`getSummaryFromRecords` 同步新增对应汇总字段 `scheduled`、`pausedSchedule`、`missed`。
  - 新期望证据：保留原有全部 6 个字段并精确校验新增 3 个汇总计数字段为 `0`。
