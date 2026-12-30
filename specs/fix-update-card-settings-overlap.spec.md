# 设置页打开时抑制右下角更新浮卡重叠遮挡修复规格

## 假设

1. 在 `update-ui-store.ts` 中通过引用计数的 `settingsViewOpen` 标记追踪 `NextUpdateSettings` 是否挂载可见，并在 `shouldShowUpdateCard` 与 `UpdateCornerStackView` 的 `postNotice` 中同步抑制浮层展示，可在用户操作居中设置弹窗时彻底消除右下角更新浮卡重复提示与拦截点击的问题。
2. 对设置页内触发重新检查的 `set-update-channel` 与 `set-update-delay` 动作同样标记 `settingsRun`，并在 `shouldShowUpdateCard` 中抑制源自设置页的 `checking`、`current` 及 `failurePhase === 'check'` 的 `error` 状态，可避免关闭设置弹窗后冗余报错浮卡重新弹出遮挡主界面。

## 证伪方式

1. 若 `NextUpdateSettings` 挂载期间 `shouldShowUpdateCard` 对任一更新阶段仍返回 `true`，或 `UpdateCornerStackView` 仍渲染错误浮卡或已更新提示条，则遮挡抑制失效。
2. 若嵌套或重复调用 `enterSettingsUpdatesView()` 的释放函数导致 `settingsViewOpen` 提前归零或无法恢复为 `false`，或关闭设置页后 `available`、`downloading`、`ready` 及 `failurePhase === 'install'` 的关键提醒被错误吞没，则引用计数与退出恢复逻辑失效。

## 回归验证

### 设置页打开期间右下角浮卡与已更新提示条遮挡

- 输入范围：全部 8 个更新阶段（`checking`、`current`、`available`、`downloading`、`preparing`、`ready`、`installing`、`error`）、带 `justUpdatedFrom` 的已更新提示条、双重挂载与重复释放的 `enterSettingsUpdatesView()` 句柄，以及关闭设置页后携带 `settingsRun: 'running'` 的检查态/完成态/检查失败/安装失败快照。
- 性质：设置页更新视图挂载期间（`settingsViewOpen === true`），所有阶段浮卡与已更新提示条均不渲染；释放须遵循幂等引用计数；卸载后可操作阶段（`available`、`downloading`、`ready` 与 `failurePhase === 'install'` 错误）恢复展示，而源自设置页的检查过程态与检查阶段报错保持静默。
- 属性用例：`app/dsh-desktop-next/tests/omnimux-updater/update-ui.spec.ts`
- 撤回后失败：仅撤回 `app/dsh-desktop-next/src/client/update-ui-store.ts` 中 `shouldShowUpdateCard` 的 `ui.settingsViewOpen` 与 `ui.settingsRun` 守卫后运行 `corepack yarn workspace dsh-desktop-next exec vitest run tests/omnimux-updater/update-ui.spec.ts`，用例在 `tests/omnimux-updater/update-ui.spec.ts:455:65` 报 `AssertionError: expected true to be false // Object.is equality`（1 failed | 8 passed）。
- 恢复后通过：恢复守卫后运行 `corepack yarn workspace dsh-desktop-next exec vitest run tests/omnimux-updater/update-ui.spec.ts tests/updates.spec.ts tests/ui-copy-hygiene.spec.ts`，全部通过，退出码为 0。
- 兄弟路径排查：已核查 `UpdateCornerStackView` 中并列渲染的 `postNotice`（同步增加 `!ui.settingsViewOpen` 守卫），以及 `updates.tsx` 中所有会触发后台检查的设置项（除手动检查按钮外，补齐 `set-update-channel` 与 `set-update-delay` 的 `setUpdateStartedInSettings(true)` 标记）；强制更新弹窗（`mandatory`）不受此抑制影响。
