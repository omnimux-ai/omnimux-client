# DSH 0.3.0-rc.2 compatibility

## 假设

[Upstream RC.2](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.2) replaces the standalone Computer Use bundle with a built-in setting and migrates older profiles. The [previous integration](dsh-030-alpha1.spec.md) selected an optional package. A profile rebuild must preserve that selection until the upstream migration consumes it. The desktop lacks an App Cast receiver.

## 验收标准

- Match the official commit, the runtime archives, dependency locks and both Bots release checks. Replay patches, check notices and verify the shared host packages. Keep the existing product tiers and release policy.
- Load the desktop with Better Sidebar and the local product plugins. Confirm the initial screen, sidebar switching and a completed tool call with a scripted gateway. Inspect the packaged runtime and profile migration separately.
- Open Plugins from More. Check the Next command and permission controls, then the built-in Computer Use switch. A fresh profile starts with the switch off. Retain the platform drivers while disabling App Cast. Do not grant OS permissions or operate the user's desktop through Computer Use.

## 证伪方式

Reject a missing or skipped required bundle, profile selection loss, duplicate controls, an unexpected opt-in, an active App Cast child, or version drift across the runtime and plugin workspaces. A successful process exit alone cannot prove a bundle loaded.

## 回归验证

### 升级后丢失已选的电脑操作

- 输入范围：旧组合包未选中、已选中或重复选中，含新配置显式关闭的情况。新桌面依赖不再包含旧包。
- 性质：只为已选用户保留一次迁移标记。首次加载由上游消费标记，保留显式关闭，不重新安装旧包。
- 属性用例：`app/dsh-desktop-next/tests/shared/next-profile-upgrade.spec.ts`、`app/dsh-desktop-next/tests/profiles.spec.ts`。
- 撤回后失败：原有重建函数在 RC.2 依赖下将两条相同的已选记录全部过滤，实际返回空列表，断言要求保留一条。
- 恢复后通过：同一输入保留一条，未选中与显式关闭场景保持关闭。普通加载和共享 Dev 重建两条路径均有覆盖。
- 覆盖边界：固定输入检查旧状态迁移。操作系统权限授权、真实设备控制及外部模型服务不在这些用例中。
