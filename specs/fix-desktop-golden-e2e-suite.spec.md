# 桌面核心验收套件与本地 CLI 探测回收修复

关联议题：Refs #1493，Refs #1556。

## 假设

1. 桌面核心验收 CI 失败的 7 个用例（`product-media-tools` 与 `04-bots-m1-parity` 至 `09-bots-m6-parity`）源自近期产品迭代导致的预期漂移与隔离缺陷：空状态按钮文案缩短、首轮引导自动发送 `[First-run kickoff]` 未配置脚本网关应答、分组卡片扁平化后成员行变为兄弟节点、侧栏行内新建任务入口收敛到右键菜单、`omnimux_activate_tools` 懒加载工具域未在空壳/回首页后显式激活，以及 M6 测试沙箱继承宿主 `PATH` 触发本机真实 CLI 探测。
2. 宿主关闭期间，`omnimux-bots` 的 ACP 与 Codex 后台模型探测未透传中止信号，也未将探测子进程置于独立 POSIX 进程组并在关闭时同步回收，导致真实探测进程及其孙进程在宿主退出后继续存活。

## 证伪方式

1. 在隔离工作树对全部 7 个桌面核心验收用例执行隐藏模式真实 Electron 回归，若仍有任一用例失败则说明仍有未覆盖的产品回归或漂移。
2. 在 `plugins/plugins/omnimux-bots/src/host/local-agents/local-agents.test.js` 构造挂起且派生 60 秒孙进程的假探测脚本：撤回 `acp.js`、`codex.js`、`local-agents/index.js` 修复时测试必须因进程存活失败，恢复后必须在时限内同步回收子进程与孙进程。

## 免调研声明

本次改动属于 L1 局部故障修复与既有桌面验收预期对齐，仅涉及 `omnimux-bots` 探测子进程生命周期回收与 `app/dsh-desktop-next/e2e/` 测试脚本，不新增运行时依赖，不改变公共接口、持久化格式或跨插件架构决策。

## 桌面核心验收漂移与修复

1. 空状态按钮文案对齐（`bots-m1-flow.ts`、`bots-m2-flow.ts`、`bots-m5-flow.ts`、`bots-m6-flow.ts`）：按中英文真实按钮文本匹配 `创建主 Bot` / `New main bot` 与 `自定义` / `Custom`。
2. 首轮引导脚本网关规则（`bots-m1-flow.ts`、`bots-m2-flow.ts`、`bots-m5-flow.ts`、`bots-m6-flow.ts`）：补充匹配 `[First-run kickoff]` 的固定回复规则，消除 `400 invalid_request_error` 诊断噪声。
3. 侧栏分组扁平化、新建任务入口与草稿切换等待（`bots-m1-flow.ts`）：通过分组 `data-section-id` 定位兄弟容器 `.omx-bot-folder-member[data-bot-parent-folder="..."]` 下的 `.omx-bot-session`；按侧栏 1:1 对齐结果改从行右键菜单点击 `新建任务` / `New task`；新建主 Bot 后向 `readComposerText` 传入 `initialMainBotSessionId`，等待新会话真正激活后再校验草稿隔离，消除读取旧项目会话输入框的切换竞态。
4. 懒加载工具域显式激活（`product-media-tools.spec.ts`）：在 `video_process` 前激活 `media_gen`，在返回首页后的 `clip_export` 前激活 `clip`，解析工具返回的 JSON 字符串并校验 `ok === true`，同时校验 `video_process` 返回不含 `UNKNOWN_TOOL`。
5. M6 沙箱 `PATH` 隔离与残留进程诊断（`bots-m6-flow.ts`、`electron-harness.ts`）：在 POSIX 下仅保留伪造 CLI 目录与标准系统目录（`/usr/bin:/bin:/usr/sbin:/sbin`），阻断宿主用户 CLI 漏入离线沙箱；`waitForProcessesToExit` 失败报错时附带存活 PID 对应命令行，不放宽超时与断言。

## 回归验证

### 宿主关闭时未终止 ACP 与 Codex 后台模型探测进程组

- 输入范围：POSIX 环境下运行挂起且派生子进程的假 ACP 模型探测（经 `installLocalAgents().freshList`）与假 Codex 模型探测（经 `CodexEngine({ isProbe: true }).listModels`），并在两者均存活时调用 `dispose()`。
- 性质：仅在 `isProbe` 且非 Windows 平台下为探测子进程启用 `detached: true` 与 `processGroup: true` 终止；调用 `dispose()` 或触发 `AbortSignal` 后，探测子进程及其孙进程均应在 2.5 秒内退出，且不误伤宿主进程组；插件关闭入口 `runtime.close()` 立即同步调用幂等的 `localAgents.dispose()`。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/local-agents/local-agents.test.js`
- 撤回后失败：使用 `git stash` 临时撤回 `acp.js`、`codex.js`、`local-agents/index.js` 后运行 `node --test --test-name-pattern="local-agents dispose terminates" plugins/plugins/omnimux-bots/src/host/local-agents/local-agents.test.js`，退出码 1，`AssertionError [ERR_ASSERTION]: ACP probe child (51098) and grandchild (51099) must exit after dispose`（`false !== true`，耗时 5351.5ms）。
- 恢复后通过：恢复三处修复后复跑同一用例，退出码 0，耗时 789.4ms；全量运行 `local-agents.test.js` 与 `tools.test.js` 共 20/20 通过；兄弟路径核查确认 `discover.js` 的 `runProbeCommand` 已使用 `detached` 与 `processGroup: true` 终止并接入 `signal`，`claude.js` 无后台探测路径（`freshList` 仅走静态 `adapter.listModels`）。

## 旧标准变更

- `app/dsh-desktop-next/e2e/golden/product-media-tools.spec.ts` :: `*`
  - 原标准：空壳画布与返回首页后直接调用 `video_process` 和 `clip_export`。
  - 变更原因：懒加载工具域策略改为不为空壳画布预激活 `media_gen` / `clip`，原用例触发 `UNKNOWN_TOOL` 与预览图缺失。
  - 新证据：先调用 `omnimux_activate_tools` 激活对应域并严格解析校验 `ok === true`，且校验 `video_process` 不含 `UNKNOWN_TOOL`；本地隐藏模式单跑与全套复跑验证。
- `app/dsh-desktop-next/e2e/support/bots-m1-flow.ts` :: `*`
  - 原标准：匹配旧空状态文案 `创建默认主 Bot` / `自定义创建`，未配置 `[First-run kickoff]` 规则，在 `.omx-bot-section-block` 内查找成员行，并悬停点击行内 `新建任务` 按钮。
  - 变更原因：空状态文案缩短为 `创建主 Bot` / `自定义`，创建后自动发送首轮引导提示，分组卡片改为兄弟节点扁平渲染，侧栏行内 `+ 新建任务` 按钮已按 1:1 对齐移除并收拢至右键菜单。
  - 新证据：对齐中英文真实文案、补齐首轮引导回复规则、按 `data-section-id` 精确匹配分组兄弟成员行、改走右键菜单创建任务，并向 `readComposerText` 传入 `initialMainBotSessionId` 等待目标会话激活；本地隐藏模式连续验证通过。
- `app/dsh-desktop-next/e2e/support/bots-m2-flow.ts` :: `*`
  - 原标准：匹配旧空状态文案 `创建默认主 Bot`，未配置 `[First-run kickoff]` 规则。
  - 变更原因：与 Bots 空状态文案及首轮引导自动发送行为同步。
  - 新证据：补齐 `m2-first-run-kickoff` 并更新按钮匹配；本地隐藏模式验证通过。
- `app/dsh-desktop-next/e2e/support/bots-m5-flow.ts` :: `*`
  - 原标准：匹配旧空状态文案 `创建默认主 Bot` / `自定义创建`，未配置 `[First-run kickoff]` 规则。
  - 变更原因：与 Bots 空状态文案及首轮引导自动发送行为同步。
  - 新证据：补齐 `m5-first-run-kickoff` 并更新按钮匹配；本地隐藏模式验证通过。
- `app/dsh-desktop-next/e2e/support/bots-m6-flow.ts` :: `*`
  - 原标准：匹配旧空状态文案 `创建默认主 Bot`，未配置 `[First-run kickoff]` 规则，且 POSIX `PATH` 追加宿主完整 `process.env.PATH`。
  - 变更原因：宿主用户目录中的真实 CLI（如 `hermes`）漏入 M6 离线沙箱并在探测阶段启动后台子进程，造成关闭后残留孤儿进程。
  - 新证据：补齐 `m6-first-run-kickoff`、更新按钮匹配，并在 POSIX 下限制 `PATH` 为伪造 CLI 目录加系统目录；连续两次本地隐藏模式验证通过且无残留进程。
- `app/dsh-desktop-next/e2e/support/electron-harness.ts` :: `*`
  - 原标准：`waitForProcessesToExit` 仅打印残留跟踪 PID 编号。
  - 变更原因：排查 M6 孤儿进程时仅凭 PID 难以归因来源进程，需输出进程命令行诊断信息。
  - 新证据：未放宽任何超时、进程回收或断言条件，仅附带存活 PID 的截断命令行用于精准定位。
