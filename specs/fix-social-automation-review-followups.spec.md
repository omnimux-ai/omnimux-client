# omnimux-social 自动化评审跟进项修复规范

## 背景与目标

收口 PR #1092 独立评审 Round 2 记录的 3 项非阻断跟进项：

1. `plugins/plugins/omnimux-social/src/index.js`：修正 `social_auto_dicts.parameters.confirm.description` 中的复制笔误，移除该工具不存在的 `action=run_now` 文案（同时保持 `social_auto_plans` 与 `social_auto_runs` 的 `confirm` 描述不变）。
2. `plugins/plugins/omnimux-social/src/client/automation/WarmupConfigDrawer.jsx`：`buildPayload` 增加 `{ requireSchedule = runMode === 'scheduled' }` 参数，仅在需要计划排程时校验 `Date.parse(runAtLocal)`；`runPreflightCheck` 在立即执行或传入 `overrideSchedule`（如冲突避让 `+15 分钟`）时跳过隐藏 `runAtLocal` 校验。
3. `plugins/plugins/omnimux-social/src/automation/run-executor.js`：在 `retryRun` 回滚 `manualRetriesTriggered` 的 `.catch` 分支补齐 `logger?.warn?.(...)`，避免回滚落盘失败被静默吞掉。

兄弟路径排查：已核对 `src/index.js` 中全部 9 处 `Required true` 工具参数描述（其余 8 处与各自枚举一致）以及 `src/automation/` 下全部 `.catch(`（`dispose` 与 `retryLocks` 排队链路无需回滚告警）。

## 回归验证

### `social_auto_dicts` `confirm` 描述移除无关 `run_now`

- 输入范围：通过插件 `apply` 注册后的 `social_auto_dicts` 工具 schema。
- 性质：`parameters.properties.confirm.description` 严格等于 `Required true for action=delete` 且不包含 `run_now`。
- 属性用例：`plugins/plugins/omnimux-social/src/automation/automation-surface.test.js`
- 撤回后失败：回退 `src/index.js` 至 `origin/main` 并运行 `node --test src/automation/automation-surface.test.js`，用例 `keeps social_auto_dicts confirm description scoped to action=delete without run_now` 失败（`AssertionError: actual: 'Required true for action=delete and action=run_now (when dry_run is not true)', expected: 'Required true for action=delete'`，`pass 3, fail 1`）。
- 恢复后通过：恢复修复代码后同一测试文件及三文件联跑全部通过（`tests 12, pass 12, fail 0`，退出码 0）。

### `WarmupConfigDrawer` 隐藏 `runAtLocal` 不阻塞单次立即执行

- 输入范围：`SocialStage` 中打开 `配置 TikTok 自动养号` 抽屉，切换 `重复周期` 为 `单次定时` 并清空 `datetime-local`，先在 `自建定时计划` 提交，再切回 `单次立即执行` 直接点击 `立即执行`。
- 性质：定时计划模式下提示 `autoWarmupInvalidRunAt` 且不发 `POST /automation/plans`；切回单次立即执行后跳过隐藏 `runAtLocal` 校验并正常发起 `POST /automation/runs`（`confirm: true`）。
- 属性用例：`plugins/plugins/omnimux-social/src/client/auto-ops-tab.e2e.test.js`
- 撤回后失败：回退 `src/client/automation/WarmupConfigDrawer.jsx` 至 `origin/main` 并运行 `node --test src/client/auto-ops-tab.e2e.test.js`，用例 `validates empty runAtLocal only in scheduled mode and skips hidden schedule validation in immediate mode` 失败（`AssertionError: immediate run should submit even when hidden runAtLocal is empty`，`actual: false, expected: true`，`pass 2, fail 1`）。
- 恢复后通过：恢复修复代码后同一测试文件及三文件联跑全部通过（`tests 12, pass 12, fail 0`，退出码 0）。

### `retryRun` 回滚失败记录告警日志

- 输入范围：种子失败运行使用不存在脚本 ID 触发 `enqueueBatch` 抛错，且 `runLogStore.updateRun` 第二次调用（回滚 `manualRetriesTriggered`）抛错。
- 性质：`retryRun` 保留原 `enqueueBatch` 的 `not-found` 错误向外抛出，并通过 `logger.warn` 记录 `omnimux-social: rollback manualRetriesTriggered warning`、`runId` 与回滚错误摘要。
- 属性用例：`plugins/plugins/omnimux-social/src/automation/run-executor.test.js`
- 撤回后失败：回退 `src/automation/run-executor.js` 至 `origin/main` 并运行 `node --test src/automation/run-executor.test.js`，用例 `logs a warning when rolling back manualRetriesTriggered fails after enqueueBatch throws` 失败（`AssertionError: expected logger.warn on manualRetriesTriggered rollback failure`，`actual: false, expected: true`，`pass 4, fail 1`）。
- 恢复后通过：恢复修复代码后同一测试文件及三文件联跑全部通过（`tests 12, pass 12, fail 0`，退出码 0）。
