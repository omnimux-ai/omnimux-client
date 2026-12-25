# DSH 0.3.0-rc.5 compatibility

## 假设

The [next release](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.5) keeps the RC.4 package set. The PowerShell executor accepts a missing description while the model schema still requires one. A command that continues in the background may lack an exit status. The desktop should load these changes without changing approval policy or the stored workspace format.

## 验收标准

- Match the gitlink, official build, 444 runtime package names, patched files, desktop and plugin pins, both lockfiles, and both Bot release checks. Rebuild Better Sidebar and the Agents Anywhere bridge from their existing source commits.
- Move the three existing patch paths to RC.5. Keep the plugin manager fingerprint and conversation predicate. Require the models patch path and the complete CSS or React match together. Reject the old paths and changed identifiers on the same path. Run public boundary checks, staged and commit scans.
- Exercise the tool and terminal card regressions. Verify the actual Electron launch, visible brand, empty composer, completed tool call, and a legacy Profile restart. Keep Computer Use off by default, preserve explicit selections and require the usual approvals.
- Keep the existing Host shutdown protocol. Run the same Windows installer three times, each with a fresh and upgraded Profile, first boot and restart. Require a current acknowledgement, clean exit and no forced process cleanup. Exercise the native DMGs and Linux Golden suite.

## 证伪方式

Reject a skipped patch, duplicate Host tool registry, dependency range conflict, silent approval change, incorrect terminal result, old Profile load failure, unacknowledged Host shutdown or a scanner exception that also applies to the old path. Do not publish a release during integration.

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：dependency
- 决策边界：使用同一发布线的官方源码和构建参数，保留桌面补丁、原有用户选择及退出确认，不扩大扫描例外。

### 对标 1：DeepSeek Harness

- 来源：deepseek-ai/deepseek-harness
- 固定版本：42235f1263a2e7bd2e07617d27f498dcbb77a261
- 证据引用：[PowerShell 参数校验](https://github.com/deepseek-ai/deepseek-harness/blob/42235f1263a2e7bd2e07617d27f498dcbb77a261/packages/shell/tool-pwsh/src/index.ts) 和 [终端卡片状态](https://github.com/deepseek-ai/deepseek-harness/blob/42235f1263a2e7bd2e07617d27f498dcbb77a261/packages/client/ui-tool/src/client/tool/models/terminal-card-model.ts)
- 证据等级：source-read
- 许可证核验：MIT，沿用根目录 NOTICE 及桌面第三方许可清单。
- 借鉴点：将模型参数规范与执行兼容分开校验，后台任务不能由部分输出推断成功。
- 不采用及原因：仅替换工具包会留下不同版本的宿主服务和前端模块。
- 反面样本或已知限制：终端超时转后台后可能仍有输出，但此时进程还没有退出码。

### 对标 2：Yarn Berry

- 来源：yarnpkg/berry
- 固定版本：@yarnpkg/cli/4.18.0
- 证据引用：[PatchFetcher](https://github.com/yarnpkg/berry/blob/%40yarnpkg/cli/4.18.0/packages/plugin-patch/sources/PatchFetcher.ts)
- 证据等级：source-read
- 许可证核验：BSD-2-Clause，仅核对安装逻辑，无源码引入。
- 借鉴点：检查补丁的实际目标和上下文，再用锁文件重装并核对应用结果。
- 不采用及原因：不使用可选补丁，退出和默认权限补丁缺失时必须停止验证。
- 反面样本或已知限制：压缩产物会嵌入版本和短提交号，只迁移文件名仍可能应用失败。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动）整体同步 RC.5 | 保持当前宿主与工作区协议 | 重建两套依赖和安装包 | 上游修复未打入归档或旧补丁缺失时拒绝交付 | 采用 |
| 方案 B 切换 0.4 开发线 | 引入下一版宿主功能 | 需要迁移存储和工作流工具 | 旧客户端不能直接读回新格式的工作区数据 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：原包名集合变化、批准范围扩大或旧配置无法重启时暂停切换并重新核查。
- 最小实验：逐包核对固定提交产物，重放补丁并验证三个精确文件名，仅匹配核准内容。
- 原创与许可证声明：兼容性验证与适配由本项目维护，随包分发的上游来源和许可保留在 NOTICE 及桌面第三方许可清单。

## 旧标准变更

- `plugins/plugins/omnimux-bots/src/host/index.test.js` :: `the Host entry rejects a same-version DSH build with a different Session append implementation`
- `plugins/plugins/omnimux-bots/src/host/privacy.test.js` :: `DSH 0.3.0-rc.4 non-never approval policy guard rejects never presets and forces ask on real ApprovalService`

The Host fixture previously required RC.4 at `22a53e1`. The same-version mismatch test now requires RC.5 at `42235f1` and still rejects `ffe65ce` before opening sessions or registering dispatch. The approval test now names the active version and continues to reject never presets and require ask against the installed ApprovalService.

- `scripts/verify-docs-dsh-version.test.mjs` :: `fails when any active public document drifts to a stale DSH version`
- `scripts/verify-docs-dsh-version.test.mjs` :: `passes against the current repository active public documentation`

The eight active declarations must match RC.5 after replacing the RC.4 pin. The negative test still inserts a stale version into each document independently and requires an error naming that document, the stale version and the new expected version.

### Bot Golden interaction coverage

The [RC.4 baseline](https://github.com/omnimux-ai/omnimux-client/actions/runs/51684382230) and [first RC.5 run](https://github.com/omnimux-ai/omnimux-client/actions/runs/51712785167) stopped at the same four interactions after the [Bot settings update](bots-apple-hig-wave2.spec.md). Exercise the current controls in the existing Golden flows.

- AC-5 and AC-9 use the permission menu for the active form or Inspector. Reveal the field before opening the menu because scrolling an ancestor dismisses it. Identify the exact preset by value, require the Host to store `workspace-write` for the specialist, and check that `danger-full-access` is disabled on both private Bot surfaces.
- AC-7 checks the target group's saved reply mode after selection. The drawer saves on change. Verify the header and the three member responses.
- AC-10 opens the Profile and custom CLI forms before submitting them. A staged change of engine must leave the model and session untouched until the user confirms. Verify the switch, session rotation, approvals and persistence after restart.

### Packaged macOS startup

The desktop starts its Host and opens its main window concurrently. The smoke test must select the application origin from `src/ipc.ts` even if setup or recovery pages also exist. It requires the main bridge and a ready Host before timing the native guide. It still checks readiness and Profile identity after the guide. The original timeouts and shutdown requirements remain in effect.

The first Intel run ended in the onboarding stage and returned a clean Host receipt. The stage timing alone cannot identify the selected page. The renderer selection regression uses mixed browser targets and rejects the shell and similarly named origins.

With Playwright 1.63 an async predicate can resolve the wait on the first invocation even if the IPC result is false. Poll resolved Host state before the macOS guide and after the guide on both platforms. Include bridge availability in the existing macOS readiness deadline. A pending call, a Host that remains in startup, or a transition to recovery or error must fail. Onboarding failures retain the step, fixed surface labels and error classes without renderer text or URLs.

### Scanner controls

Run Gitleaks 8.30.1 on the RC.5 patches under the current and former names. With the same model patch path, change one character of the CSS module identifier or the React spread name. Only the original content should be exempt. The path and match must both apply because the [default combination](https://github.com/gitleaks/gitleaks/blob/v8.30.1/config/allowlist.go) is OR.
