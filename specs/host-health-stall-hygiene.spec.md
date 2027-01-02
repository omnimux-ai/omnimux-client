# Host health stall hygiene (#1842)

## Scope

- Pause and reset `HostHealth` across OS `suspend`/`resume` IPC notices from Electron `powerMonitor`, with a 5-second post-resume grace window (`RESUME_GRACE_MS`).
- Guard unannounced `>60s` sampling gaps (`SUSPEND_WINDOW_GAP_MS`, derived from `MEMORY_SAMPLE_INTERVAL_MS * 2`) so sleep/SIGSTOP races outside `uv__io_poll` (where libuv counts suspended wall time as active ELU) neither emit bogus `stall.started` events nor leave stale incidents that later log multi-hour `stall.recovered` gaps.
- Guard `activity()` while suspended and reset lifecycle state (`started`, `suspended`, `resumeGraceUntil`, `worst`, `incident`) on `stop()`.
- Add optional `cpuMs` (`process.cpuUsage()` user + system delta) to `stall.started` without raising `STALL_MS` or hiding genuine low-CPU blocking I/O delays.
- Defer `hostHealth.start()` from `installHostLogging` (plugin mount) to `app/dsh-desktop-next/src/host/index.ts` at `process.ready` so cold boot module loading is not misreported as a runtime stall.
- Switch `postBootGcTimer` to `globalThis.gc({ execution: 'async' })` via exported `runPostBootGc()`, forwarding synchronous throws or async rejections to `onError` (`hostLog` warning by default).

## Out of Scope

- Active-turn (`sampleMs: 250`) and idle steady-state stalls that lack historical `cpuMs` or tool slices cannot be attributed from prior logs alone; raising `STALL_MS` or suppressing low-CPU stalls is intentionally avoided so real sync I/O or plugin blocking remains observable with `cpuMs` attribution going forward.

## 回归验证

### 休眠与长窗口跳变误报及 CPU 归因

- 输入范围：假时钟模拟显式 `suspend`/`resume`（含唤醒后 5 秒宽限期及休眠期间 `activity()` 切换）、未通知休眠导致的 `>60s` 窗口跳变（如 `977959ms` 且 ELU 活跃同步增长）、真实低 CPU 阻塞（`1200ms` 延迟、`18ms` CPU）以及 `stop()` 后重启。
- 性质：休眠、唤醒宽限与 `>60s` 未通知跳变不产生 `stall.started` 或跨长休眠 `stall.recovered`，宽限结束后继续检测真实卡顿，低 CPU 阻塞保留上报并携带 `cpuMs`，`stop()` 清空旧事故状态。
- 属性用例：`app/dsh-desktop-next/tests/host-health.spec.ts`
- 撤回后失败：运行 `corepack yarn vitest run tests/host-health.spec.ts`（修复前），`ignores ELU-busy jumps across power suspend and wake grace` 报 `TypeError: health.suspend is not a function`，`resets windows and open incidents across unannounced gaps longer than 60 s` 断言 `expected 0.999 to be +0`，`reports cpuMs without suppressing low-CPU blocking delays` 缺少 `cpuMs: 18`。
- 恢复后通过：同一命令 `10/10` 通过，退出码为 0。

### 电源挂起/恢复 IPC 转发

- 输入范围：未启动、已连接与已停止的 `DesktopHostProcess` 子进程收到 `setPowerSuspended(true/false)` 调用。
- 性质：仅在活跃连接时发送即发即弃 `{ type: 'power-state', suspended }` 消息且不产生 `control.complete` IPC 日志噪声，离线或已停止时不抛错。
- 属性用例：`app/dsh-desktop-next/tests/host-process.spec.ts`
- 撤回后失败：运行 `corepack yarn vitest run tests/host-process.spec.ts`（修复前），`forwards power-state suspend/resume notices only while a live Host is connected` 报 `TypeError: host.setPowerSuspended is not a function`。
- 恢复后通过：同一命令 `53/53` 通过，退出码为 0。

### 主进程 powerMonitor 电源事件透传

- 输入范围：主进程生命周期夹具触发 `powerMonitor.emit('suspend')` 与 `powerMonitor.emit('resume')`。
- 性质：退出流程外按序转发 `setPowerSuspended(true)` 与 `setPowerSuspended(false)` 到运行时。
- 属性用例：`app/dsh-desktop-next/tests/main-lifecycle.spec.ts`
- 撤回后失败：运行 `corepack yarn vitest run tests/main-lifecycle.spec.ts -t "forwards powerMonitor"`（修复前），断言 `expected [] to deeply equal [ [ true ], [ false ] ]`。
- 恢复后通过：同一文件全量 `130` 通过、`2` 平台跳过（退出码为 0）。

### 冷启动阶段延迟启用 HostHealth

- 输入范围：挂载 `installHostLogging` 后卸载该 fiber。
- 性质：插件挂载期间不调用 `hostHealth.start()`（由桌面 Host 入口在 `process.ready` 启动），卸载时仍调用 `hostHealth.stop()`。
- 属性用例：`app/dsh-desktop-next/tests/host-logging.spec.ts`
- 撤回后失败：运行 `corepack yarn vitest run tests/host-logging.spec.ts`（修复前），断言 `expected "start" to not be called at all, but actually been called 1 times`。
- 恢复后通过：同一命令 `15/15` 通过，退出码为 0。

### 启动后 GC 异步执行与错误透传

- 输入范围：返回延后 rejected Promise 的注入 `gc` 函数。
- 性质：`runPostBootGc` 以 `{ execution: 'async' }` 调用 GC 且不阻塞调用方，异常透传给 `onError` 回调。
- 属性用例：`app/dsh-desktop-next/tests/host-entry.spec.ts`
- 撤回后失败：运行 `corepack yarn vitest run tests/host-entry.spec.ts`（修复前），报 `TypeError: runPostBootGc is not a function`。
- 恢复后通过：同一命令 `7/7` 通过，退出码为 0。
