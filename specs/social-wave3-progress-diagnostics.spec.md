# Wave 3: 统一任务进度总线（SSE）、活动中心浮层、脱敏诊断与三档风控预设

关联 Issue: `#941`

## 假设

1. **统一内存进度总线（`progress-hub.js`）与限流 SSE**：将发布队列上传/提交进度及数据分析同步任务写入有界内存总线（单实例最多保留 `50` 条任务，按完成态优先淘汰），通过 `GET /omnimux/social/progress/stream`（`text/event-stream; charset=utf-8`，单客户端最多 `2` 条流并在超限时关闭最旧连接，仅订阅数为正时运行 `.unref()` 25s 保活心跳）向客户端实时推送 `snapshot` 与 `task_update` 事件，并提供 `GET /omnimux/social/progress/tasks` 轻量轮询降级。当 SSE 通道正常连接时关闭客户端 1500ms 全量多端点轮询，可在保持后台进度透明的同时显著降低轮询开销并防止 SSE 连接泄露。
2. **Header 活动中心浮层与一键脱敏诊断**：在 `PageHeader` 右侧挂载不透明表面的 `ActivityCenterPopover`（严格消费 `--dsw-menu-surface-fill` 与 `--dsw-elevation-prominent`，支持打开/收起与一键清理已结束任务），并在 `RuntimeEnvTab` 暴露发布上传超时选择器（`120s`–`1800s`，复用现有 `config-store` 字段 `publishUploadTimeoutSeconds`）与「复制脱敏诊断」按钮（对应 `src/engine/diagnostics.js`、`GET /omnimux/social/runtime/diagnostics` 与 `social_runtime_manage` 的 `diagnostics` 动作，清洗令牌、Cookie、密码、代理凭据与宿主本机用户目录路径），可一站式完成故障排查而不泄露敏感上下文。
3. **三档风控预设与既有安全底线隔离**：在 `constants.js` 与 `risk/controller.js` 中提供 `conservative`（保守模式）、`balanced`（均衡模式，与现有 `RISK_STAGE_QUOTAS` 完全一致）及 `high_volume`（高频发布）三档策略切换（`POST /omnimux/social/risk/preset`、`social_risk_manage` 的 `apply_preset` 动作与 `RiskGuardTab` 三卡切换器），仅调整常规阶段配额速率，严格保留 900s 出口 IP 熔断、阶梯退避、3/3 只读恢复探针、`restricted` 硬阻断以及 `manualOverride` 的仅限界面确认红线。

## 证伪方式

1. **进度总线与限流 SSE 证伪**：在新增测试文件 `src/engine/progress-hub.test.js` 验证：① 写入 >50 条任务时严格封顶 `50` 且优先淘汰已结束任务；② 单 `clientId` 并发第 3 个 SSE 连接时准确关闭最旧响应流，维持上限 `<= 2`；③ 输出合规 SSE 帧格式（`retry: 3000`、`event: snapshot`、`event: task_update`）并在 `dispose()` 时清理保活定时器与全部开放流；④ HTTP 路由 `GET /progress/stream`、`GET /progress/tasks`、`POST /progress/clear` 保持 fail-closed 鉴权与本机写入防护。
2. **脱敏诊断与风控预设证伪**：在新增测试文件 `src/engine/diagnostics.test.js` 与 `src/risk/wave3-presets.test.js` 验证：① 诊断输出将密码、令牌、Cookie、代理鉴权串及 macOS/Linux/Windows 家目录或 `file://` 路径清洗后零泄露，且 `social_runtime_manage` (`action: "diagnostics"`) 返回脱敏摘要；② 切换三档风控预设正确持久化到磁盘并生效配额上限，同时在触发失败时仍照常开启 900s 出口熔断、阶梯退避、恢复探针要求并继续拒绝 `agent` 发起 `manualOverride`。
3. **客户端 SSE/降级、UI 与全仓门禁证伪**：产出 `ui-demo/social-wave3-progress-diagnostics-demo.html` 在真实 `ego-browser` 中验证亮/暗主题、打开态活动中心浮层、窄屏布局与风控预设卡片；在新增测试文件 `src/client/wave3-progress-ui.e2e.test.js` 通过模拟 `EventSource` 验证实时刷新气泡与抑制全量轮询、缺失 `EventSource` 时自动回退 `/progress/tasks`、`RuntimeEnvTab` 上传超时下拉与复制脱敏诊断按钮以及 `RiskGuardTab` 预设切换；运行全量单测、静态/Token/浮层/i18n/合约/工具测试与 `bundle-lock.mjs` / `workspace-check.mjs`。

## 验收范围与交付清单

- 引擎与后端服务：`src/engine/{progress-hub,diagnostics}.js`、`src/constants.js`、`src/risk/controller.js`、`src/publish/orchestrator.js`、`src/analytics/service.js`
- 路由、分发器与工具契约：`src/http-routes.js`、`src/dispatcher.js`、`src/index.js`、`dsh.manifest.json`、`README.md`、`plugins/docs/contracts/plugin-agent-tools-inventory.md`
- 客户端组件与状态：`src/client/{ActivityCenterPopover,SocialStage,RuntimeEnvTab,RiskGuardTab}.jsx`、`src/client/{use-social,api,locales,styles}.js`
