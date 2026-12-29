# 规格：对话回合原位故障修复卡与发送失败恢复条

## 背景与目标

当前聊天会话发生回合失败或消息发送失败时，底座默认展示静态的 `turn-error` 文本行（无修复动作），发送失败（`promptError`）仅弹出一闪而过的 `Toast` 提示。用户遇到限流、余额不足、登录失效、自带密钥无效、上下文超限或网络中断时，必须自行跳转到设置页、钱包或模型菜单排查后手动重试。

本规格定义一期原位故障恢复能力，全部实现收敛于 `plugins/plugins/omnimux/` 插件内，零修改只读子模块 `app/deepseek-harness/`：
1. **对话回合原位故障修复卡（`TurnFailureRecoveryCard`）**：通过官方插槽覆盖底座默认 `turn-error` 行，按真实故障原因与当前可用通道给出就地修复动作；模型不可用或被限流时直接推荐 2 到 3 个同档可用备选模型，旁配「更多模型」入口。
2. **发送失败恢复条（`FailedSendRecoveryBar`）**：挂接在输入框上方，在 `promptError` 未解除前保留草稿并提供可持久点击的重试、回到草稿与关闭操作。

### 非目标
- 一期不接管 `omnimux_image_submit`、`omnimux_video_submit`、`omnimux_audio_submit` 工具卡片（`tool.call.toolview` 留待二期评估）。
- 绝不修改 `app/deepseek-harness/` 官方底座源码、子模块或打补丁。
- 绝不引入全局互斥运行模式：官方账号、自带密钥与本地代理保持共存，备选模型来自实时目录并剔除当前失败模型。
- 绝不在接口响应、日志或卡片详情中泄露 API 密钥明文、认证令牌、原始 HTTP 响应体、内部端点或本机绝对路径。

## 接口与行为契约

### 1. 宿主侧会话失败上下文（`src/session/failure-context.js` 与 `src/session/failure-http.js`）

- **采集来源**：监听 `session/event`（`turn/end` 且 `reason.kind === 'error'`、`session/disposed` 清理）与 `agent/request-finish`，按会话记录最近一次失败的脱敏元数据。
- **数据字段**：
  ```js
  {
    sessionId,      // 会话 ID
    turn,           // 失败回合号
    step,           // 失败步骤号（如有）
    seq,            // 事件序号
    code,           // 规范化错误码
    channelType,    // 'official' | 'byok' | 'local-cli' | 'unknown'
    provider,       // 供应商标识
    model,          // 模型标识
    status,         // HTTP 状态码（可选）
    durationMs,     // 耗时毫秒数（可选）
    updatedAt,      // ISO 时间戳
  }
  ```
- **只读查询接口**：在 `src/host/http-wiring.js` 注册 `GET /omnimux/session-failure?sessionId=<id>`（带 `getConnection` 宿主鉴权校验），在 `src/host/apply.js` 初始化记录器并挂载生命周期清理；查无记录返回 200 `{ failure: null }`，不得静默伪造默认通道或模型。
- **现有能力复用**：
  - 自带密钥读写与校验复用 `src/byok/http.js`（`GET/PUT /omnimux/byok/config`、`POST /omnimux/byok/test`）。
  - 错误分类与额度判定复用 `src/errors/omnimux-error.js`、`src/errors/channel-classifier.js`、`src/errors/quota-classifier.js`。
  - 实时可用对话模型列表复用底座 `ctx.modelDirectories`（`catalogState` 与 `directoryFor(sessionId)`）。

### 2. 前端插槽与分包加载（`src/client/index.js` 与 `src/client/pickers-chunk.js`）

- `conversation.chat.node`：以 `key: 'turn-error'`、`priority: -10` 注册 `TurnFailureRecoveryCard`，按底座升序覆盖语义接管默认的 `TurnErrorNodeView`（`priority: 0`）。
- `conversation.input.dock`：注册 `FailedSendRecoveryBar`，监听当前会话 `promptError`。
- `shell.quota-notice`：认领 `'QUOTA'` 与 `'ACCOUNT_QUOTA'`，避免余额不足时原位卡片和全局警告提示重复弹出。
- **懒加载隔离**：`TurnFailureRecoveryCard.jsx`、`InlineByokKeyForm.jsx`、`FailedSendRecoveryBar.jsx` 与模型弹窗逻辑放入 `pickers-chunk.js`，通过 `lazy-pickers-loader.js` 按需加载，保持主入口 `lib/client.js` 首屏轻盈。

### 3. 故障分类与原位修复动作（`src/client/failure-recovery/classify.js`）

| 故障类别 | 判定依据 | 主修复动作 | 同档备选推荐 |
| --- | --- | --- | --- |
| 限流或模型不可用 | `RATE_LIMIT`、`SERVER`、`CHANNEL_UNAVAILABLE`、模型下架或上游拥堵 | 「重试当前」（显式触发续跑，不擅自并发重发；取消后代际号作废在途操作） | 直接推荐 2 到 3 个同档可用备选模型（排除失败模型），旁配「更多模型」入口 |
| 官方额度不足 | `QUOTA`、`ACCOUNT_QUOTA` 或命中 `hasQuotaEvidence` | 「去充值」（调用 `__omnimuxQuota` 打开钱包并在窗口获焦时自动复检余额，恢复后自动续跑） | 若存在已配置的自带密钥或本地代理可用模型，展示 1 到 3 个可切换备选与「更多模型」 |
| 官方账号未登录或失效 | `ACCOUNT_SIGN_IN_REQUIRED`、`ACCOUNT_SIGNED_OUT` | 「去登录」（调用 `__omnimuxAuth.ensureLogin` 登录后续跑） | 若存在可用非官方通道模型，提供切换备选与「更多模型」 |
| 自带密钥缺失或无效 | `channelType === 'byok'` 且 `AUTH` | 「更新密钥」（卡片内原地展开 `InlineByokKeyForm`） | 若存在官方或其他可用通道模型，提供切换备选与「更多模型」 |
| 上下文或图片超限 | 上下文窗口或附件大小超限错误码 | 「压缩上下文」（触发会话压缩命令） | 推荐 1 到 2 个更大上下文的可用备选模型，旁配「更多模型」 |
| 网络超时或中断 | `TIMEOUT`、`TRANSPORT`、`EMPTY_RESPONSE`、`STREAM_CLOSED`、`INTERRUPTED` | 「继续生成」或「重试」 | 旁配可切换备选与「更多模型」 |

- **切换模型并续跑**：点击推荐备选或「更多模型」中的条目后，调用 `directory.select(selection)` 切换会话模型，成功后再触发空内容重试续跑；切换失败时保留原卡片并内联展示错误原因。
- **原地更新自带密钥（`InlineByokKeyForm.jsx`）**：复用 `TextKeyPanel.jsx` 的 `PUT /omnimux/byok/config` 提交流程（带 `expectedRevision` 并发保护），保存成功后立即清空输入明文、收起表单并触发续跑；测试或保存失败时原地展示脱敏错误信息。
- **历史旧回合折叠**：非当前最新回合的 `turn-error` 节点默认折叠为单行紧凑报错行（提供「展开详情」开关），不在历史记录中展开密钥表单或成组修复按钮。
- **脱敏诊断详情**：点击「请求详情」可展开查看 `code`、`channelType`、`provider/model` 与耗时，并提供「查看请求」（若底座传入 `inspectRequest`）。
- **发送失败恢复条（`FailedSendRecoveryBar.jsx`）**：在 `promptError` 非空时常驻于输入框上方并保留当前草稿；支持：
  - 「重新发送」：重新提交当前草稿，成功后自动收起；
  - 「回到草稿」：聚焦输入框编辑器以便直接修改；
  - 「关闭」：手动收起恢复条（不清空草稿）。
  - 覆盖常规发送被拒、附件超限（展示具体限制文案）与会话占用（`session/writer-held`）。

### 4. 视觉与文案规范

- 严格消费 `DESIGN.md` v3.0 与宿主 `--dsw-alias-*` / `--dsw-specific-*` 语义色变量，复用 `plugins/packages/dsh-ui-kit` 组件，覆盖亮暗双主题与 `390px` 窄屏。
- 界面文案严格禁用中点（U+00B7）与冗余装饰徽章；「更多模型」弹窗挂载到 `document.body`（Portal），支持搜索过滤、点击外部与 `Escape` 关闭并防止被容器裁剪。

## 验证与证据计划

1. **前置交付**：本规格文档与可交互 HTML 演示（`ui-demo/in-place-failure-recovery-demo.html`），在真实浏览器中检查亮暗双主题、6 类回合故障、发送失败恢复条、「更多模型」弹窗、密钥表单与 `390px` 窄屏，确认截图后进入产品编码。
2. **自动化单测与门禁**：
   - `failure-context` 脱敏、会话隔离与 `session/disposed` 清理单测；
   - `classify` 全故障分类、备选模型过滤（同档 2 到 3 个且排除故障模型、尊重多通道共存）、历史旧回合折叠单测；
   - `InlineByokKeyForm` 提交成功后清空明文与失败保底单测；
   - 客户端插槽注册（`turn-error` priority -10、`conversation.input.dock`、`shell.quota-notice`）与懒加载分包回归测试；
   - `build:all`、`verify:dsw-tokens`、`guard:popover`、`verify:stages`、`prepush:check`。
3. **浏览器运行态验证**：在独立工作树启动隔离环境逐项验通交互流程，保留双主题与窄屏验收截图后提交 PR。

## 验收标准

- [ ] `app/deepseek-harness/` 保持零改动，全部产品代码位于 `plugins/plugins/omnimux/`。
- [ ] 最新回合发生 6 类失败时原地呈现对应修复卡，限流或模型不可用时直接推荐 2 到 3 个同档可用备选模型并旁配「更多模型」。
- [ ] 点击推荐备选或弹窗内模型可切换并续跑，不强迫用户进入全局设置页。
- [ ] 自带密钥无效时可在卡片内直接更新并保存，提交成功后立即清空输入明文并续跑。
- [ ] 历史旧回合失败默认折叠为单行紧凑条，不平铺修复表单与按钮组。
- [ ] 官方余额不足时原位卡片与全局 `shell.quota-notice` 不重复弹出提示。
- [ ] 发送失败（含附件超限与会话占用）时输入框上方常驻恢复条且草稿完整保留，支持重试、回到草稿与关闭。
- [ ] 诊断详情与 `/omnimux/session-failure` 接口不含任何密钥明文、认证令牌或内部端点。
- [ ] 亮暗双主题与 `390px` 窄屏无横向溢出、文字截断或对比度不足，界面无中点分隔符。

## 旧标准变更

- `plugins/plugins/omnimux/src/auth/http-routes.test.js` :: `apply mounts auth routes when webServer arrives through inject`
  - 原断言：精确比对 `mountHostInjectedRoutes` 挂载的全部 HTTP 路由清单（原在 `exact:/omnimux/session-model` 与审批路由后接媒体路由）。
  - 变更理由：本任务在 `src/host/http-wiring.js` 新增只读脱敏路由 `exact:/omnimux/session-failure`，未移除或放宽既有路由与鉴权校验。
  - 新期望证据：在同一精确清单中新增 `'exact:/omnimux/session-failure'`，`http-routes.test.js` 与新增的 `failure-context.test.js` 均已验证通过。

## 回归验证

### 真实 DSH ChatNode 包装结构解包

- 输入范围：底座 `conversation.chat.node` 传入的 `ChatNode<'turn-error'>` 包装对象（字段位于 `node.data`、`anchorSeq`、`location.turn.turn`），覆盖历史旧回合、最新限流回合与打开弹窗后切换模型续跑。
- 性质：卡片正确解包 `node.data` 与 `seq`/`turn`/`code`，历史回合保持折叠，最新回合展开修复操作且续跑回调收到真实 `seq`。
- 属性用例：`plugins/plugins/omnimux/src/client/failure-recovery/components.test.js`
- 撤回后失败：在隔离副本将 `src/client/failure-recovery/` 与 `src/client/index.js` 回退至 `138d99ed1` 后运行 `node --test src/client/failure-recovery/components.test.js`，历史回合断言 `querySelector('[data-omx-fr-hist]')` 返回 `null`，弹窗切换续跑断言收到 `{ sid: 's-pop', seq: undefined }`（预期 `seq: 50`）。
- 恢复后通过：恢复本次修复代码后运行同一命令全部通过，退出码为 0。

### 自带密钥保存保留既有能力集合

- 输入范围：已有 `['image', 'video']` 能力的自带密钥供应商配置，在卡片内原地更新文本密钥并提交 `PUT /omnimux/byok/config`。
- 性质：保存请求省略 `capabilities` 字段，通过宿主 `parseByokPut` 校验（不触发 HTTP 400），由宿主 `saveProviderUnlocked` 自动合并原有非文本模型与能力；同时提交成功后立即清空输入明文。
- 属性用例：`plugins/plugins/omnimux/src/client/failure-recovery/components.test.js`
- 撤回后失败：在隔离副本将 `InlineByokKeyForm.jsx` 回退至 `43303df07` 后运行 `node --test src/client/failure-recovery/components.test.js`，断言 `calls[1].body.capabilities` 为 `undefined` 失败，实际提交 `['image', 'video', 'text']`（在宿主 `parseByokPut` 中会因缺少 `image`/`video` 模型字段抛出 HTTP 400）。
- 恢复后通过：恢复本次修复代码后运行同一命令并通过真实 `parseByokPut` 校验，退出码为 0。

### 上下文压缩返回值处理与不卡死

- 输入范围：上下文超限包装节点触发 `/compact`，覆盖成功结果、`result.kind === 'error'`、`value === undefined` 与 `{ ok: true, value: { matched: false } }` 四种响应。
- 性质：卡片能识别超限节点并渲染「压缩上下文」按钮，在执行错误、空返回值或未命中时结束等待态并展示错误而非误判成功触发重试。
- 属性用例：`plugins/plugins/omnimux/src/client/failure-recovery/components.test.js`
- 撤回后失败：在隔离副本将 `TurnFailureRecoveryCard.jsx` 回退至 `43303df07` 后运行 `node --test src/client/failure-recovery/components.test.js`，`{ ok: true, value: { matched: false } }` 分支断言 `retries === 0` 失败，实际为 `1`（误触发重试）。
- 恢复后通过：恢复本次修复代码后运行同一命令全部通过，退出码为 0。

### 压缩命令优先直连保留执行结果

- 输入范围：同时存在 `hostRemote.commands.execute` 与 `binding.session.command` 的活跃会话。
- 性质：`runCompact` 优先调用 `hostRemote.commands.execute(sessionId, '/compact', [])` 保留完整执行结果（含错误文本），不优先走会吞掉结果的 `binding.session.command('/compact')`。
- 属性用例：`plugins/plugins/omnimux/src/client/failure-recovery/slot-registration.test.js`
- 撤回后失败：在隔离副本将 `src/client/index.js` 回退至 `43303df07` 后运行 `node --test src/client/failure-recovery/slot-registration.test.js`，断言 `execCalls` 等于 `[['sess-1', '/compact', []]]` 失败，实际为 `[]`。
- 恢复后通过：恢复本次修复代码后运行同一命令全部通过，退出码为 0。

### 取消操作作废在途切换与续跑

- 输入范围：点击备选模型触发异步 `directory.select` 期间，用户立即点击「取消」，随后在途 `select` 才完成兑现。
- 性质：取消后递增代际号使在途操作失效，迟到的 `select` 完成时不再触发 `retryTurn`。
- 属性用例：`plugins/plugins/omnimux/src/client/failure-recovery/components.test.js`
- 撤回后失败：在隔离副本将 `TurnFailureRecoveryCard.jsx` 回退至 `138d99ed1` 后运行 `components.test.js`，断言取消后 `retryTurn` 调用次数为 `0` 失败，实际为 `1`。
- 恢复后通过：恢复本次修复代码后运行同一命令全部通过，退出码为 0。

### 失败上下文脱敏路径与真实耗时计算

- 输入范围：包含模拟本机绝对路径与令牌的失败消息，以及携带 `startTime`/`endTime` 的 `agent/request-finish` 载荷与后续非错误结束事件。
- 性质：`cleanMessage` 移除本机绝对路径，`durationMs` 按 `endTime - startTime` 计算，非错误结束清理挂起请求且按 `seq`/`turn` 精确查询不回退最新失败。
- 属性用例：`plugins/plugins/omnimux/src/session/failure-context.test.js`
- 撤回后失败：在隔离副本将 `src/session/failure-context.js` 回退至 `138d99ed1` 后运行 `node --test src/session/failure-context.test.js`，断言测试夹具中的本机路径被脱敏失败（`actual: false`），且 `durationMs` 断言失败（实际 `null`，预期 `1450`）。
- 恢复后通过：恢复本次修复代码后运行同一命令全部通过，退出码为 0。

### 发送取消错误忽略

- 输入范围：`session.promptError` 分别取 `writer-held`、附件超限、普通发送失败、`null` 与 `op: 'stop'` 取消操作错误。
- 性质：`promptError.op === 'stop'` 返回 `null`，不误弹出发送失败恢复条。
- 属性用例：`plugins/plugins/omnimux/src/client/failure-recovery/classify.test.js`
- 撤回后失败：在隔离副本将 `src/client/failure-recovery/classify.js` 回退至 `138d99ed1` 后运行 `classify.test.js`（剔除新增导出导入），`op: 'stop'` 断言返回 `null` 失败，实际返回 `{ kind: 'rejected', tone: 'error', code: 'TRANSPORT', reason: '', detail: 'cancel failed' }`。
- 恢复后通过：恢复本次修复代码后运行同一命令全部通过，退出码为 0。

### 发送失败恢复条按需懒加载

- 输入范围：`conversation.input.dock` 传入空 `promptError` 与 `op: 'stop'` 的取消错误。
- 性质：两种场景下门控包装组件直接返回空，不触发 `loadPickersChunk()` 加载恢复条分包。
- 属性用例：`plugins/plugins/omnimux/src/client/failure-recovery/slot-registration.test.js`
- 撤回后失败：在隔离副本将 `src/client/index.js` 回退至 `138d99ed1` 后运行 `node --test src/client/failure-recovery/slot-registration.test.js`，用例断言失败（实际 `0`，预期 `1`）。
- 恢复后通过：恢复本次修复代码后运行同一命令全部通过，退出码为 0。

### 原位恢复按钮复用设计系统组件（UI01）

- 输入范围：本次新增的 `TurnFailureRecoveryCard.jsx`、`MoreModelsPopover.jsx` 与 `FailedSendRecoveryBar.jsx` 全部可点击按钮。
- 性质：所有按钮均复用 `dsh-ui-kit` `Button`（保留 `ref` 转发），不存在裸 `<button>` 标签，通过仓库 UI01 静态门禁。
- 原回归：`plugins/scripts/scan-ui-gates.test.mjs`
- 覆盖边界：原回归检查 JSX 源码中是否存在裸按钮违规（修复前 `138d99ed1` 检出 10 处 UI01 违规，修复后 2/2 通过）；视觉交互与 `ref` 聚焦定位另由 `components.test.js` 与 `failure-recovery.e2e.test.js` 覆盖。

## 假设

假设底座 `ui-chat` 在 `conversation.chat.node` 维持 `key: 'turn-error'` 默认优先级为 `0` 的升序覆盖机制，且 `ctx.modelDirectories` 可在客户端插件中按会话读取实时可用模型与执行 `select`；同时假设 `turn/end` 与 `agent/request-finish` 事件在宿主侧可携带供应商、模型与错误码元数据，缺失字段时前端如实隐藏对应诊断项而不伪造默认值。

## 证伪方式

如果出现以下任一结果即证伪上述假设：1) 注册 `key: 'turn-error'`、`priority: -10` 后底座仍渲染静态报错行；2) 官方余额不足时原位卡片与全局 `shell.quota-notice` 同时弹出重复提示；3) 在途切换模型或压缩上下文被点击「取消」后仍继续触发 `retryTurn` 竞态提交；4) `/omnimux/session-failure` 响应或诊断抽屉泄露密钥明文、认证令牌或本机绝对路径。可通过 `failure-context`、`classify`、`components`、`slot-registration`、`failure-recovery.e2e` 单测与 `corepack pnpm --dir plugins run verify:slots`、`verify:dsw-tokens` 验证。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：新增宿主只读端点 `GET /omnimux/session-failure`、接管 `conversation.chat.node` `turn-error` 与 `shell.quota-notice`、显式重试与充值获焦复检自动续跑（带代际取消保护），零修改 `app/deepseek-harness/`。

### 对标 1：stablyai/orca

- 来源：stablyai/orca
- 固定版本：42cdd4c72（另核对 GitHub 主干 3ae3ba04cf2a4c9b06638d701617ebb68f1a9f56）
- 证据引用：原生会话故障恢复模块（`native-chat/native-chat-recovery/`）
- 证据等级：source-read
- 许可证核验：MIT 许可证，仅吸收原位恢复动作与显式续跑交互，未复制代码
- 借鉴点：在失败消息原地展示可直接执行的恢复按钮与切换备选，避免跳出当前对话流。
- 不采用及原因：不照搬单通道互斥切换，本仓保持官方通道、自带密钥与本地代理多通道共存。
- 反面样本或已知限制：若对历史旧回合也平铺展开密钥表单与按钮，会严重稀释主对话可读性。

### 对标 2：omnimux-client 现有额度门控基线

- 来源：omnimux-client（`plugins/plugins/omnimux/src/client/quota-gate.js` 与 `QuotaGate.jsx`）
- 固定版本：c37aeb01f
- 证据引用：`plugins/plugins/omnimux/src/client/quota-gate.js`、`plugins/plugins/omnimux/src/client/QuotaGate.jsx`
- 证据等级：source-read
- 许可证核验：本仓自有 MIT 代码
- 借鉴点：直接复用现有 `openWallet()` 与窗口获焦 `recheckQuota()` 能力，在余额恢复后触发自动续跑。
- 不采用及原因：会话内不再依赖全局模态框打断用户查看上下文，仅在会话视图外保留 `QuotaGate.jsx` 兜底。
- 反面样本或已知限制：仅弹窗提示充值而没有同回合备选通道切换时，用户在急需出片场景下会被彻底阻断。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅靠全局 `QuotaGate` 弹窗和底座静态报错行） | 无需新增失败上下文采集接口 | 限流、登录失效、自带密钥过期与上下文超限均无法原地修复 | 高频限流与余额不足场景下用户被迫跨页面排查且容易丢失草稿 | 放弃 |
| 方案 B（推荐方案：原位恢复卡 + 显式重试与备选推荐 + 充值获焦复检续跑 + 发送失败常驻条） | 覆盖 6 类回合故障与发送失败，全流程不离开当前对话 | 需维护宿主失败元数据的脱敏边界与异步代际取消逻辑 | 取消、切换会话或切换回合时必须递增代际号阻断在途续跑 | 采用 |

### 证伪条件与最小验证

- 推翻条件：点击取消后在途模型切换或压缩仍继续发起重试，或 `GET /omnimux/session-failure` 泄露敏感凭证与本机路径。
- 最小实验：对 `failure-context` 脱敏与精确查询、`classify` 解包与多通道过滤、以及代际取消逻辑编写单测，并执行 `build:all`、真实 Chromium 回归与静态门禁验证。
- 原创与许可证声明：全部实现为本仓原创代码，未复制第三方源码或资产。
