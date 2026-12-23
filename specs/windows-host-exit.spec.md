# Windows 安装版 Host 退出与重启

## 假设

Windows 首次正常退出时，桌面程序返回成功，Host 却报告异常退出。需要区分 Host 清理、退出确认、终止信号与进程结束。保留当前 DSH RC.4、审批和超时策略。验收不发布安装包。

## 证伪方式

同一 Windows x64 安装包连续三轮运行，每轮分别验证新建与升级 Profile 的首次启动和重启。任何一次退出缺确认、非零退出、强制清理或遗留进程均应保留证据并失败。macOS ARM64 在原生机器上从 DMG 走相同的两类 Profile。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：workflow
- 决策边界：用同一个已校验的安装包独立执行三轮，保留各轮脱敏结果，首个失败即停止。不得上传原始日志、改变审批或扩大工作流权限。

### 对标 1：Node.js

- 来源：nodejs/node
- 固定版本：v26.15.1
- 证据引用：[ChildProcess 事件契约](https://nodejs.org/api/child_process.html#event-close)，本仓 app/dsh-desktop-next/src/host-process.ts 的 stop 和 child.once('close')。
- 证据等级：official-doc
- 许可证核验：MIT，仅核对公开进程事件契约，无代码或素材引入。
- 借鉴点：分别核实子进程结束、输出流关闭和终止信号。以应用的完成确认判断清理是否结束。
- 不采用及原因：仅以 close 耗时判断业务清理时间无法识别共享管道尚未关闭的情况。
- 反面样本或已知限制：多个进程可以共享输出流，exit 与 close 之间可能存在延迟。

### 对标 2：Playwright

- 来源：microsoft/playwright
- 固定版本：v1.63.0
- 证据引用：[测试命令行](https://playwright.dev/docs/test-cli) 中的 repeat-each、retries 及[失败重试分类](https://playwright.dev/docs/test-retries)。
- 证据等级：official-doc
- 许可证核验：Apache-2.0，仅核对运行语义，无代码或素材引入。
- 借鉴点：稳定性验收要求每轮独立通过，保留首个失败证据。复用安装器身份校验与现有隔离目录生命周期。
- 不采用及原因：只重试失败测试会掩盖首次退出问题，也无法证明三轮使用了同一安装器。
- 反面样本或已知限制：在同一宿主进程中循环会共享状态，需在每轮重新创建沙箱和进程。

### 退出时序与修复范围

- [安装包复现](https://github.com/omnimux-ai/omnimux-client/actions/runs/51210331439/job/158175136402) 中 Host 在收到请求后 1 ms 进入清理，在 3901 ms 被终止，未确认退出。[分阶段采样](https://github.com/omnimux-ai/omnimux-client/actions/runs/51211462497/job/158178887499) 显示 751–3755 ms 内根节点已无清理任务，仍有一个 TCP 资源。采样没有记录远端地址或请求内容，无法据此归因到具体请求方。
- RC.4 的 `runProfile` 依次释放应用和 HTTP 连接池，见 `app/deepseek-harness/apps/cli/src/profile-boot.ts`。对照 [Undici 8.12.4 Dispatcher 契约](https://github.com/nodejs/undici/blob/v8.12.4/docs/docs/api/Dispatcher.md)，`close()` 会等待未完成响应，`destroy()` 会取消剩余请求。该版本 Agent 一旦开始 close 就移除池引用，延时后再调用 destroy 无法可靠地取消它们。
- 桌面 Host 显式选择在插件树释放后取消自有连接池剩余请求，并等待连接池完成销毁。直连与代理分支均先恢复之前的 dispatcher，保留其他调用方的默认等待行为。独立创建的连接池仍由各自所有者释放。桌面与更新安装的退出时限、确认协议和失败判定保持不变。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 重跑整个打包任务 | 工作流不变 | 重复构建，回执分散 | 构建内容变化后无法确认同一安装包 | 放弃 |
| 同一构建按顺序运行三个独立验收进程 | 身份一致，失败轮可追溯 | 增加验收运行时间 | 上一轮残留会影响下一轮，须保留清理断言 | 采用 |

### 证伪条件与最小验证

- 推翻条件：任一轮安装器摘要变化，早期失败仍进入下一轮，或者输出包含原始进程日志，均不满足验收。
- 最小实验：先从已有诊断数据提取同一 Host 的退出结果、请求与升级时序，在真实安装器上复现首次关闭问题，再固定触发条件并验证修复。
- 原创与许可证声明：实现和回归夹具由项目自行编写，未引入第三方代码或资产，无新增许可通知。

## 回归验证

### 已释放的 Profile 仍在等待 HTTP 响应

- 输入范围：直连及本机代理转发的未结束响应、作用域之外的已有请求和正常结束的默认等待请求。
- 性质：插件树清理期间可正常请求，随后桌面只取消自身连接池内的在途请求，恢复原连接池。默认调用仍读完整个响应。
- 属性用例：`app/dsh-desktop-next/tests/shared/system-proxy-egress.spec.ts`
- 撤回后失败：在 e1342e05b 的原依赖上运行 `corepack yarn vitest run tests/shared/system-proxy-egress.spec.ts`，半段响应的直连和代理样本都返回 still waiting，预期 cancelled，2 项失败、7 项通过。
- 恢复后通过：在同一 RC.4 上应用两个运行时补丁，同一测试命令 9 项通过。补充 `app/dsh-desktop-next/scripts/verify-host.mjs` 用真实 Host 加载插件，插件保留半段响应并在清理时另发请求，要求收到退出确认。

### 重启后缺失退出回执

- 输入范围：同一桌面进程先后启动两个 Host，包含操作系统复用 PID、前一次正常退出、最后一次退出记录缺失，以及确认缺失、信号升级和正常结束。
- 性质：每次验证只接受本轮最后一次启动的 Host 的成功回执。未确认、强制终止和证据不完整均须失败。
- 属性用例：`app/dsh-desktop-next/tests/shared/packaged-smoke-diagnostics.spec.ts`
- 撤回后失败：基于 2562acc34 运行 `corepack yarn vitest run tests/shared/packaged-smoke-diagnostics.spec.ts`，缺少第二次退出记录时仍返回第一次的 acknowledged=true，预期无回执，1 项失败。
- 恢复后通过：保持同一输入，按最后一次 spawn 划定范围后，同命令 10 项通过，含正常退出、缺确认和升级信号。

### 缺失关闭事件和主进程退出异常

- 输入范围：Host 收到关闭请求后有清理阶段但缺失最终退出事件，或 Host 已确认但桌面主进程被信号终止、返回非零退出码，或辅助进程需要强制清理。
- 性质：保留中断前的清理阶段和升级信号，缺少回执时拒绝通过。主进程必须正常返回 0，需要强制清理时即使最终没有残留也须失败。
- 属性用例：`app/dsh-desktop-next/tests/shared/packaged-smoke-diagnostics.spec.ts`
- 撤回后失败：基于 439cd27ab 的摘要逻辑，截断最后一条 exit 时，`corepack yarn vitest run tests/shared/packaged-smoke-diagnostics.spec.ts` 得到 undefined，预期保留 startMs、disposeMs、termMs 和 escalated，1 项失败。
- 恢复后通过：同一命令 12 项通过，含主进程正常退出但曾强制清理辅助进程的固定反例。现有 macOS 信号退出入口保持不变。

### Windows 进程自然结束被误记为强制清理

- 输入范围：模拟 Windows 进程清单，先观察到同一辅助进程，再分别让它自然结束、由不同创建时间的进程复用 PID、被强制终止或始终存活。另测主进程强制终止和清点失败。
- 性质：使用实际尝试终止的目标判定是否强制清理。未发出终止请求、主进程正常退出且最终清点为空才可通过。强制终止后即使列表为空仍失败。原有等待时间和进程归属判定保持不变。
- 属性用例：`app/dsh-desktop-next/tests/shared/packaged-windows-exit.spec.ts`
- 撤回后失败：在 1cd032563 的原清理逻辑仅导出测试入口，执行 `corepack yarn vitest run tests/shared/packaged-windows-exit.spec.ts`。自然结束和 PID 复用时都没有调用 taskkill，却返回 forced=true，2 项失败、3 项通过。
- 恢复后通过：恢复按终止目标计数的逻辑，同一命令 5 项通过。模拟清单只能复现误判条件，无法确定历史运行是否实际发出终止请求。

### 进程清点异常时缺少 Host 回执及 macOS 清理误判

- 输入范围：已有 Host 正常退出记录但未执行诊断校验、日志不可读、macOS 首次清点后进程消失或仍然存活。
- 性质：进程清理异常时尽力读取当前 Host 的脱敏回执，读取失败不能覆盖原异常。macOS 按实际发送强制终止请求的尝试判定，清点后自然退出仍须通过最终进程清点、主进程退出码及 Host 回执校验。
- 属性用例：`app/dsh-desktop-next/tests/shared/packaged-smoke-diagnostics.spec.ts`
- 撤回后失败：基于 464555321 提取原 macOS 清理步骤并保持原判定，运行 `corepack yarn vitest run tests/shared/packaged-smoke-diagnostics.spec.ts`。已有回执返回 undefined，未发送强制信号时返回 forced=true，2 项失败、13 项通过。
- 恢复后通过：保留相同测试输入，同一命令 15 项通过。macOS 进程竞态由固定清单模拟。

### 重启时桌面进程号复用与提前失败的回执归属

- 输入范围：同一 Profile 的两次启动复用 Electron 进程号，首次正常退出，第二次缺少启动事件或日志分片顺序颠倒。另测引导失败后才产生退出回执。
- 性质：排除启动前已有的运行标识，只接受本次进程唯一新增的启动记录。缺失或无法区分时拒绝通过。前序步骤失败也必须先清理，再将退出结果与原失败一起记录。
- 属性用例：`app/dsh-desktop-next/tests/shared/packaged-smoke-diagnostics.spec.ts`
- 撤回后失败：在 a96fe82fa 的逻辑上运行 `corepack yarn vitest run tests/shared/packaged-smoke-diagnostics.spec.ts`，两例本应拒绝的旧回执均通过，另有一例缺少清理回执，3 项失败、15 项通过。
- 恢复后通过：相同命令及测试输入，18 项通过。进程号和运行标识仅在本地用于关联，不包含在安装包冒烟报告中。

### Windows 启动时端口文件与进程状态

- 输入范围：调试端口文件正在生成、暂时被写入方占用、只有未写完的数字、完整首行和不可读文件，以及应用未能启动或连接前退出。
- 性质：只在原启动时限内等待文件生成和完整的首行，不重启应用。无法读取文件、进程启动失败或提前退出时保留错误分类，提前退出还记录退出码。公开报告不得包含路径和原始错误消息。
- 属性用例：`app/dsh-desktop-next/tests/shared/packaged-windows-exit.spec.ts`
- 撤回后失败：在 dfff18e8b 的启动逻辑上只导出测试入口，运行 `corepack yarn vitest run tests/shared/packaged-windows-exit.spec.ts`。端口文件忙直接抛错，不可读文件与进程失败缺少分类，3 项失败、5 项通过。
- 恢复后通过：同一命令及测试输入，8 项通过。此前两次远端启动错误仅有 unknown 分类，无法据此反推为文件读取失败。

### 安装包在会话创建前启动失败

- 输入范围：进程已经创建，连接调试端口或等待渲染器失败，随后正常退出、尝试强制终止或在最终清点时仍有残留。测试不向真实进程发送信号。
- 性质：启动失败不能因清理成功而通过。即使尚未返回会话，也要在清理后取本次可用的 Host 回执，保留最初错误和清理分类、退出码、耗时及脱敏进程类型。原始错误文本、进程号和路径不得进入公开报告。
- 属性用例：`app/dsh-desktop-next/tests/shared/packaged-smoke-diagnostics.spec.ts`
- 撤回后失败：在 7f5e1f398 上运行 `corepack yarn vitest run tests/shared/packaged-smoke-diagnostics.spec.ts`。没有会话时缺少 Host 回执，同时出现清理错误时丢失清理详情，2 项失败、18 项通过。
- 恢复后通过：同组 20 项通过。`app/dsh-desktop-next/tests/shared/packaged-windows-exit.spec.ts` 使用固定清单另测调试连接失败后终止主进程和渲染器失败后辅助进程残留，该组 10 项通过。模拟进程清单只验证错误处理，安装版正常退出另由原生机器验证。

### 退出失败后测试目录仍被占用

- 输入范围：启动失败并有残留进程，测试目录删除因文件锁报错，模拟网关随后正常关闭或也报错。
- 性质：进程清理、目录清理和网关关闭各自的失败应使该轮停止。后续清理不得覆盖原始阶段、进程清理分类、耗时、主进程退出码、脱敏进程类型与当前 Host 回执，不得把原始文件锁错误放入报告。
- 属性用例：`app/dsh-desktop-next/tests/shared/packaged-smoke-diagnostics.spec.ts`
- 撤回后失败：在 fa5ee37b4 的流程中运行 `corepack yarn vitest run tests/shared/packaged-smoke-diagnostics.spec.ts`，两组均只收到文件占用异常，场景错误被覆盖，2 项失败、20 项通过。
- 恢复后通过：同一命令和固定输入，22 项通过。使用受控的 EBUSY 异常，未在原生 Windows 上人为锁定文件。

### 主进程退出后仍有辅助进程

- 输入范围：主进程以 0 或 7 退出，最后一次进程清点仍发现已跟踪的辅助进程。
- 性质：残留进程始终导致失败。保留主进程的实际退出码与脱敏后的进程类型，不因其中一项失败而丢弃另一项。
- 属性用例：`app/dsh-desktop-next/tests/shared/packaged-windows-exit.spec.ts`
- 撤回后失败：在 2b81e04b5 运行 `corepack yarn vitest run tests/shared/packaged-windows-exit.spec.ts`，两次残留报告都缺少主进程退出码，2 项失败、10 项通过。
- 恢复后通过：相同清单和命令，12 项通过。macOS 两个残留分支也保留退出码，未在原生机器上强制制造残留。

### Windows 进程清点本身失败

- 输入范围：首次清点时主进程仍在运行或已结束，启动失败也需清理，或已尝试终止辅助进程而末次清点失败。
- 性质：清点失败始终拒绝通过。报告以 `process-inventory` 标明失败原因，`forcedProcessNames` 仅记录尝试终止的进程类型，空数组表示未尝试。保留退出码和耗时，启动阶段有原始失败时同时保留启动分类。进程号、路径和原始命令输出不进入报告。
- 属性用例：`app/dsh-desktop-next/tests/shared/packaged-windows-exit.spec.ts`
- 撤回后失败：在 12f9ba817 上运行 `corepack yarn vitest run tests/shared/packaged-windows-exit.spec.ts`，首次清点及最终清点错误均报告 unknown，3 项失败、12 项通过。
- 恢复后通过：固定模拟进程清单和命令返回，Windows 退出测试 15 项及脱敏报告测试 22 项通过。未中断真实机器的系统清点工具。
