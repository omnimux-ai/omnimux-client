# Host health stall hygiene (#1842)

## Scope

- Pause and reset `HostHealth` across OS `suspend`/`resume` IPC notices from Electron `powerMonitor`, with a 5-second post-resume grace window (`RESUME_GRACE_MS`). Retain the latest `powerSuspended` state in `NextDesktopRuntime` so newly spawned or restarted Hosts pause immediately after `host.start()` resolves.
- Guard unannounced low-CPU sampling gaps longer than `SUSPEND_WINDOW_GAP_MS` (`MEMORY_SAMPLE_INTERVAL_MS * 3` = `90s`, leaving room for a normal 30s push plus a 30.1s–60s genuine stall) using `SLEEP_CPU_SHARE = 0.25` when process CPU readings are available, so sleep/SIGSTOP races outside `uv__io_poll` neither emit bogus `stall.started` events nor produce multi-hour `stall.recovered` gaps while genuine CPU-bound freezes remain reported.
- Emit `stall.reset` (`level: 'info'`, `reason: 'power-suspend' | 'power-resume' | 'suspend-gap'`) whenever an open incident is cleared at a suspend/gap boundary.
- Ignore wake thaws whose `tick.at` started inside `resumeGraceUntil` even if they finish after the grace deadline.
- Guard `activity()` while suspended and reset lifecycle fields (`interval`, `started`, `suspended`, `resumeGraceUntil`, `worst`, `incident`) on `stop()`.
- Add optional `cpu?: () => number` (`process.cpuUsage()` user + system ms) on `HealthClock` and emit `cpuMs` on `stall.started` when available without raising `STALL_MS` or hiding genuine low-CPU blocking I/O delays.
- Own both `hostHealth.start()` (at `process.ready`) and `hostHealth.stop()` (on shutdown) in `app/dsh-desktop-next/src/host/index.ts`, leaving `installHostLogging` reload-safe.
- Guard synchronous `child.send()` throws inside `DesktopHostProcess.setPowerSuspended()` and emit `host.process power-state.dropped` instead of throwing into Electron `powerMonitor`.
- Switch `postBootGcTimer` to `globalThis.gc({ execution: 'async' })` via exported `runPostBootGc()`, forwarding synchronous throws or async rejections to `onError` (`hostLog` warning by default).

## Out of Scope

- Active-turn (`sampleMs: 250`) and idle steady-state stalls that lack historical `cpuMs` or tool slices cannot be attributed from prior logs alone; raising `STALL_MS` or suppressing low-CPU stalls below `SUSPEND_WINDOW_GAP_MS` is intentionally avoided so real sync I/O or plugin blocking remains observable with `cpuMs` attribution going forward. Low-CPU blocking I/O stalls lasting >90s remain inherently ambiguous with unannounced OS sleep.

## 回归验证

### 休眠与长窗口跳变误报及 CPU 归因

- 输入范围：假时钟模拟 `suspend`/`resume`（含 `stop() -> suspend() -> start() -> resume()` 间隔重置、`resume()` 未启动守卫、跨宽限期结束的唤醒抖动、事故中挂起重置 `stall.reset`）、未通知低 CPU 跳变（`977959ms`）、跨 30s 推送边界的 `35s` 真实 CPU 卡顿、`95s` 高 CPU 真实卡顿、低 CPU `1200ms` 阻塞、缺省 `cpu` 时钟以及 `stop()` 后重启。
- 性质：休眠、唤醒宽限与低 CPU `>90s` 跳变不产生 `stall.started` 或跨长休眠 `stall.recovered`，开放事故发出 `stall.reset`，真实 `35s`/`95s` CPU 卡顿与低 CPU `1200ms` 阻塞保留上报，`cpuMs` 仅在时钟支持时写入，`stop()` 清空旧状态与活跃采样周期。
- 属性用例：`app/dsh-desktop-next/tests/host-health.spec.ts`
- 撤回后失败：运行 `corepack yarn vitest run tests/host-health.spec.ts`（修复前），`ignores ELU-busy jumps across power suspend and wake grace` 报 `TypeError: health.suspend is not a function`，`resets windows and open incidents across unannounced low-CPU gaps >90 s` 断言 `expected 0.999 to be +0`，`reports cpuMs without suppressing low-CPU blocking delays` 缺少 `cpuMs: 18`。
- 恢复后通过：同一命令 `10/10` 通过，退出码为 0。

### 电源挂起/恢复 IPC 转发

- 输入范围：未启动、已连接、同步抛出异常的 `child.send` 与已停止的 `DesktopHostProcess` 子进程收到 `setPowerSuspended(true/false)` 调用。
- 性质：仅在活跃连接时发送即发即弃 `{ type: 'power-state', suspended }` 消息且不产生 `host.ipc` 控制日志，离线、已停止或同步发送异常时不抛错并记录 `power-state.dropped` 告警。
- 属性用例：`app/dsh-desktop-next/tests/host-process.spec.ts`
- 撤回后失败：运行 `corepack yarn vitest run tests/host-process.spec.ts`（修复前），`forwards power-state suspend/resume notices only while a live Host is connected` 报 `TypeError: host.setPowerSuspended is not a function`。
- 恢复后通过：同一命令 `53/53` 通过，退出码为 0。

### 主进程 powerMonitor 电源事件透传

- 输入范围：主进程生命周期夹具在运行中及 `app.quit()` 期间触发 `powerMonitor.emit('suspend')` 与 `powerMonitor.emit('resume')`。
- 性质：退出流程外按序转发 `setPowerSuspended(true)` 与 `setPowerSuspended(false)` 到运行时，退出后不再转发。
- 属性用例：`app/dsh-desktop-next/tests/main-lifecycle.spec.ts`
- 撤回后失败：运行 `corepack yarn vitest run tests/main-lifecycle.spec.ts -t "forwards powerMonitor"`（修复前），断言 `expected [] to deeply equal [ [ true ], [ false ] ]`。
- 恢复后通过：同一文件全量 `130` 通过、`2` 平台跳过（退出码为 0）。

### 冷启动阶段与重载期 HostHealth 生命周期归属

- 输入范围：挂载 `installHostLogging` 后卸载该 fiber。
- 性质：插件挂载不调用 `hostHealth.start()`，重载卸载不调用 `hostHealth.stop()`，统一由桌面 Host 入口管理启停。
- 属性用例：`app/dsh-desktop-next/tests/host-logging.spec.ts`
- 撤回后失败：运行 `corepack yarn vitest run tests/host-logging.spec.ts`（修复前），断言 `expected "start" to not be called at all, but actually been called 1 times`。
- 恢复后通过：同一命令 `15/15` 通过，退出码为 0。

### 启动后 GC 异步执行与错误透传

- 输入范围：缺失 `gc`、同步抛出异常的 `gc` 与返回延后 rejected Promise 的 `gc` 函数。
- 性质：`runPostBootGc` 在缺失时安全跳过，以 `{ execution: 'async' }` 调用 GC 且不阻塞调用方，同步与异步异常均透传给 `onError` 回调。
- 属性用例：`app/dsh-desktop-next/tests/host-entry.spec.ts`
- 撤回后失败：运行 `corepack yarn vitest run tests/host-entry.spec.ts`（修复前），报 `TypeError: runPostBootGc is not a function`。
- 恢复后通过：同一命令 `7/7` 通过，退出码为 0。
