# 社媒运营插件防风控 P1 后续加固规格

关联工单：#1273

## 假设

1. 统一使用支持紧凑编号（如 `win11`、`mac14`）且排除词中误匹配（如 `twin-linux`、`macaroni`）的单一系统识别函数，可消除 `persona-picker.js` 与 `profile-overrides-guard.js` 的规则漂移。
2. MCP 浏览器权限守卫对 `urls` / `plan.urls` / `spec.urls` 的非数组、非字符串值与空字符串按 fail-closed 拦截，可堵住畸形入参绕过 URL 沙箱。
3. 在 `confirmPublish` 提交浏览器任务前再次核对 `cold_start_farm_lock`（并在 `listFarms()` 异常时 fail-closed），可封堵预检后、确认前新建养号排程产生的窗口期。
4. 快速养号与多日排程弹窗对停留秒数、天数、并发数与每日站点数进行严格整数与范围校验并展示行内错误，可避免非法输入静默回退为默认值。

## 证伪方式

1. `persona-picker.test.js`：验证 `win11`、`mac14` 分别命中 `windows`、`macos`，而 `twin-linux`、`macaroni` 不误命中。
2. `anti-risk-p1.test.js`：验证 MCP `fury_warm_up`/`fury_farm_plan` 拒绝对象、数字、布尔与空字符串形式的 `urls`；验证预检通过后启动养号排程再调用 `confirmPublish` 会被 `cold_start_farm_lock` 拦截、`listFarms()` 抛错时亦按 fail-closed 拦截，且 UI 显式 `overrideColdStartLock: true` 仍可放行。
3. `anti-risk-ui.test.js`：验证打包后的 `RiskGuardTab` 包含 `data-warmup-form-error` 与 `data-farm-form-error`，中英文键值一致且零中点符号。

## 开源对标与方案决策

- 决策级别：L1（显式豁免说明：延续 #1250 / PR #1251 已完成并合入的 L2-Heavy 调研 `specs/social-anti-risk-p1.spec.md`，本次仅关闭其独立评审留下的 4 项局部非阻断加固，不引入新依赖、新外部协议或架构变更）。
- 原创与许可证声明：全部改动为 OmniMux 原创 Node/React 代码，未复制任何第三方代码、文案或素材。
