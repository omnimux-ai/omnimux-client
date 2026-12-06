# `omnimux-influencer` 非阻塞并发提交与历史记录即时切换规格

对应 Issue：`#693`

## 背景与目标

在角色工作台（`omnimux-influencer`）发起生成时，存在两个阻塞体验问题：

1. 点击「生成角色」「生成视频」（以及「生成多视角」「重试」）后，前端需等待整个上游渲染完成后才把右侧工作区切换到「历史记录」Tab，期间画面停留在「灵感库」或「模型配置」。
2. HTTP 生成路由与前端提交逻辑在整次任务渲染完成前持续阻塞，导致提交按钮一直处于禁用加载态，无法继续并发发起下一个任务。客户端不应自行限制并发数（并发配额与限流由上游网关控制），任务创建成功后应立即解锁提交入口，允许用户连续创建任意多个并发任务。

## 行为约定

- **非阻塞任务创建与无上限并发**：
  - `runner.js` 通过 `launchTaskExecution` 分离预检/建单与后台执行；当 `wait === false` 时，完成鉴权、模型与槽位契约校验、引用解析及持久化 `RUNNING` 任务并广播 `influencer:task-updated` 后立即返回 `{ task }`，上游执行与输出持久化及资产库入库在后台并发完成。
  - 客户端与插件层不设并发排队或数量上限；`activeMultiViewParents` 仅防止同一父角色在同步建单窗口被重复并发派生多视角（返回 HTTP 409）。
  - Agent 工具面（`influencer_generate_character`、`influencer_generate_multiview`、`influencer_generate_motion`）默认保持 `wait = true` 以兼容现有等待结果的调用方，同时新增可选 `wait` 参数以与 HTTP 非阻塞提交同源对齐。
  - 删除 `RUNNING` 中任务时中止对应控制器，且后台完成回调先核对任务仍存在后再落盘或入库，避免复活已删除记录。
- **前端即时切换「历史记录」与按钮解锁**：
  - 点击「生成角色」「生成视频」（及触发多视角、重试）且无需阻塞登录门禁时，立即将右侧面板切换至 `history` Tab（并在窄屏切换主视口），待任务创建 HTTP 返回后立即解除按钮禁用状态，允许继续并发提交。
  - 前端使用单调序列号 `overviewSeqRef` 防止早先在途 `GET /overview` 响应覆盖新创建的本地 `RUNNING` 任务；当存在非终态任务时启用 2.5s 静默轮询兜底，并将预览/多视角弹窗内容绑定到实时 `tasks` 状态。

## 回归验证

### HTTP 与运行时非阻塞并发提交属性

- 输入范围：`fast-check` 在种子 `693` 下生成长度 `2..6` 的混合任务序列（随机组合 `sheet` 与 `motion` 任务、随机乱序完成权重与随机失败掩码），配合可控延后上游模拟网关并发返回与 `429 concurrency limit` 拒绝。
- 性质：所有并发 HTTP 提交在未解决任何上游任务前均于 250ms 内返回 HTTP 200 及独立 `RUNNING` 任务记录，客户端不排队不限流；各任务按乱序分别 settle 为 `SUCCESS`（含角色定妆照自动入库）或 `FAILED`，互不阻塞、互不串台；同父多视角重复请求稳定返回 409，删除运行中任务中止控制器且不复活，Agent 工具默认保持 `wait = true`。
- 属性用例：`plugins/plugins/omnimux-influencer/src/concurrent-submit.property.test.js`
- 撤回后失败：使用 `git stash push` 临时撤回后端 4 个源码修改后运行测试，2/2 用例失败，分别报 `Error: HTTP generation blocked instead of returning RUNNING immediately` 与 `Error: Agent tool wait=false blocked instead of returning RUNNING immediately`。
- 恢复后通过：使用 `git stash pop` 恢复修复后重跑同一测试命令，2/2 用例全部通过（耗时 285ms）。

### 前端提交即时切换历史记录 Tab 与并发解锁属性

- 输入范围：`fast-check` 在种子 `693` 下组合起始右侧 Tab（`explore` | `models`）、创作表面（`design` | `motion`）及连续并发批次 `2..4`，并覆盖早先在途 `GET /overview` 竞态及「重试」「多视角」兄弟路径。
- 性质：点击提交后不等任务创建请求完成即切换右侧面板至「历史记录」；每次 `wait: false` 创建返回 `RUNNING` 任务后，生成按钮立即解锁可用、前置运行中卡片持续并列显示、且过期概览快照不会抹除新创建的运行中任务；触发多视角不锁定角色设计按钮并实时刷新进展。
- 属性用例：`plugins/plugins/omnimux-influencer/src/client/stage-contract.test.js`
- 撤回后失败：使用 `git stash push` 临时撤回前端 `api.js` 与 `InfluencerStage.jsx` 修改后运行定向测试，2/2 新增用例失败，分别报 `AssertionError: Right panel must switch to History tab immediately on submit` 与并发重试断言 `0 !== 2`。
- 恢复后通过：使用 `git stash pop` 恢复修复后重跑，2/2 用例全部通过（耗时 1374ms）。
