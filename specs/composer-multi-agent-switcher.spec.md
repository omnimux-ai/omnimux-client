# 主聊天输入框多智能体切换器、CLI 版本门槛与底部登录方式入口

- 关联工单：[#1800](https://github.com/omnimux-ai/omnimux-client/issues/1800)
- 关联契约：[plugin-security-boundaries.md](../plugins/docs/contracts/plugin-security-boundaries.md)、[plugin-agent-tools-inventory.md](../plugins/docs/contracts/plugin-agent-tools-inventory.md)

## 假设

1. 在不修改 `app/deepseek-harness` 子模块、不新增运行时依赖、不新增 HTTP 路由且不改动数据库 Schema 的前提下，于 `plugins/plugins/omnimux` 内以 `priority: -10` 接管官方 `conversation.input.model` 单槽位（不重声明其 4 个子槽位），并使用隔离类名（不含 `triggerLabel`）和 `aria-haspopup="dialog"` 绕开旧版 `composer-compact.js` 的固定“模型”样式覆盖，即可为主聊天输入框提供左侧智能体栏、跨渠道搜索、右侧模型列表、底部横向离散推理强度滑杆，以及按渠道在 `conversation.composer.dock` 展示的登录方式菜单。
2. 复用既有 `/omnimux/agents`、`/omnimux/agents/models`、`/omnimux/agents/update`、`/omnimux/agents/import-auth`、`/omnimux/agents/oauth/start`、`/omnimux/agents/login`、`/omnimux/agents/select` 与 `/omnimux/byok/config` 路由，仅在 `connection-service.js` 增量返回 `cliUpdatePrompt`（Codex 与 Claude 最低版本要求）和 `authMethods`（Antigravity 四种登录方式异步存在性检测，不读取密钥值、不使用同步文件 I/O），即可驱动版本门槛提示、一键更新与登录方式菜单而保持既有接口与权限契约向后兼容。
3. 在非空白活跃会话中跨智能体切换采用“暂存确认”步骤，并对无状态且仅支持纯文本的本地 ACP 渠道（`antigravity`、`cursor`、`grok`、`qwen`）显式说明能力边界，可避免误切会话模型或隐式丢弃图片与工具上下文。

## 证伪方式

1. 若 `conversation.input.model` 接管后破坏非续接子智能体隐藏行为、导致旧版 `composer-compact.js` 强制注入“模型”文案、或破坏 `omnimux-bots` 会话模型胶囊与空 dock 折起间距契约，则槽位共存与样式隔离假设不成立。
2. 若 `cli-model-requirements.js` 在版本号不可解析或实时 CLI 已返回目标模型时仍误锁模型，或 `antigravity-auth-probe.js` 发生同步文件 I/O、读取/泄露任何凭据内容或抛未捕获异常，则后端增量检测假设不成立。
3. 若浮层未满足 `DESIGN.md` v3.0 语义 Token、不透明 L2 表面（无 `backdrop-filter`、无未定义 Token）、暗/亮双主题对比度及 390px 窄屏无横向溢出与无输入区遮挡，则真实浏览器视觉假设不成立。
4. 若 `verify:dsw-tokens`、`guard:popover`、`verify:slots`、`check:boundaries`、`lint:i18n`、`verify:decision-research`、`prepush:check` 或 `omnimux` 测试套件任一失败，则集成交付假设不成立。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：ux-paradigm
- 决策边界：本次仅修改 `plugins/plugins/omnimux` 与新增本规格和结构化验收记录，覆盖主聊天输入框中的官方云端、BYOK 以及 7 个既有本地智能体（`claude`、`codex`、`kimi`、`antigravity`、`cursor`、`grok`、`qwen`）；不修改 `app/deepseek-harness`，不新增 npm 依赖，不新增 HTTP 路由，不导入 `omnimux-bots` 私有文件。

### 对标 1：stablyai/orca

- 来源：stablyai/orca
- 固定版本：`aef476d11747db19b3b80dd01b8f7d3dd1814e8d`
- 证据引用：https://github.com/stablyai/orca/blob/aef476d11747db19b3b80dd01b8f7d3dd1814e8d/src/renderer/src/components/native-chat/NativeChatHarnessSwitcherPopover.tsx ; https://github.com/stablyai/orca/blob/aef476d11747db19b3b80dd01b8f7d3dd1814e8d/src/renderer/src/components/native-chat/AgentLaunchPickerDropdown.tsx ; https://github.com/stablyai/orca/blob/aef476d11747db19b3b80dd01b8f7d3dd1814e8d/src/renderer/src/components/native-chat/AgentPickerAgentRail.tsx ; https://github.com/stablyai/orca/blob/aef476d11747db19b3b80dd01b8f7d3dd1814e8d/src/renderer/src/components/native-chat/NativeChatEffortSlider.tsx ; https://github.com/stablyai/orca/blob/aef476d11747db19b3b80dd01b8f7d3dd1814e8d/src/renderer/src/components/native-chat/NativeChatModelCliUpdatePrompt.tsx ; https://github.com/stablyai/orca/blob/aef476d11747db19b3b80dd01b8f7d3dd1814e8d/src/renderer/src/components/native-chat/NativeChatAntigravityAuthChip.tsx ; https://github.com/stablyai/orca/blob/aef476d11747db19b3b80dd01b8f7d3dd1814e8d/src/main/agent-cli-update/agent-cli-model-requirements.json
- 证据等级：source-read
- 许可证核验：MIT；仅参考交互布局与状态机语义，全部代码、样式、文案与结构均为本仓原创编写（AGPL-3.0），未复制任何源码或视觉资产。
- 借鉴点：吸收双栏切换弹层（44px 左侧智能体图标栏 + 顶部跨渠道搜索刷新 + 右侧模型列表）、底部横向离散圆点推理强度滑杆、Codex/Claude 按最低 CLI 版本展示锁定模型与“更新”入口、底部独立登录方式菜单与运行版本展示，以及会话中途跨智能体切换的暂存确认流程。
- 不采用及原因：不照搬 Orca 桌面端专属的原生 PTY 会话交接、账户覆盖写入机制或主聊天直接暴露全部 30 余种本地 CLI；本仓主聊天仍以既有 `modelDirectories` 和 7 个已接通本地渠道为边界，其余本地 CLI 留在 Bots 侧避免在缺乏统一工具桥之前造成能力割裂。
- 反面样本或已知限制：Orca 的底部登录方式入口仅服务 Antigravity；本方案按已确认决策扩展为同一入口同时支持 Codex 与 Claude 的订阅登录、本地凭据导入与 API 密钥指引。同时 Orca 的最低版本表属于静态清单，若本机 CLI 实际已返回目标模型须优先放行避免误锁。

### 对标 2：omnimux-client 现有输入框与槽位基线

- 来源：omnimux-ai/omnimux-client
- 固定版本：`140b59309c0991dc7fd6869844461ba335a881a5`
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/140b59309c0991dc7fd6869844461ba335a881a5/plugins/plugins/omnimux/src/client/index.js ; https://github.com/omnimux-ai/omnimux-client/blob/140b59309c0991dc7fd6869844461ba335a881a5/plugins/plugins/omnimux/src/agents/http.js ; https://github.com/omnimux-ai/omnimux-client/blob/140b59309c0991dc7fd6869844461ba335a881a5/plugins/plugins/omnimux/src/agents/connection-service.js ; https://github.com/omnimux-ai/omnimux-client/blob/140b59309c0991dc7fd6869844461ba335a881a5/plugins/plugins/omnimux/src/client/composer-compact.js
- 证据等级：source-read
- 许可证核验：AGPL-3.0（本仓当前主干基线，原位扩展）。
- 借鉴点：沿用 `priority: -10` 覆盖单槽位的既有模式（同 `conversation.input.attachments` 与 `stats-line-shadow.js`）、沿用 `pickers-chunk.js` 按需懒加载浮层控首包体积、沿用 `agent-brand-icons.jsx` 现有品牌标识，以及复用 `/omnimux/agents/*` 与 `/omnimux/byok/config` 全套同源鉴权路由。
- 不采用及原因：不修改 `composer-compact.js` 中收起空 `[data-composer-dock]` 的基础规则（避免破坏 `composer-compact.test.js` 和 `composer-bottom-spacing.e2e.test.js` 既有基线），而是仅在 `[data-composer-dock]` 内出现登录方式入口时通过 `:has([data-omx-composer-auth-chip="true"])` 精确显式撑开。
- 反面样本或已知限制：当前 `qwen`/`cursor`/`antigravity`/`grok` 本地 ACP 适配器仍为无状态纯文本通道，不支持图片与工具回环，需要在中途切换确认条中如实告知用户。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅调样式不改槽位组件） | 改动行数最少 | 无法提供双栏智能体切换、横向滑杆、CLI 版本门槛更新条与底部登录方式入口 | 沿用官方两级下拉菜单仍需反复返回钻取，无法达成已确认原型体验 | 放弃 |
| 方案 B（推荐方案：槽位接管 + 复用现有路由 + 7 个本地智能体与云端/BYOK） | 零子模块改动、零新 HTTP 路由、零新依赖，完整落地已确认原型并守住安全与共存边界 | 需维持与 `composer-compact.js` 选择器和 `omnimux-bots` 模型胶囊的隔离约束 | 其余 25 个 Bots 本地 CLI 暂未接入主聊天；真机 CLI 升级与企业认证联调受本机环境限制 | 采用 |
| 方案 C（主聊天同步打通全部 32 个本地 CLI 并新建统一工具桥） | 与 Bots 智能体目录完全一致 | 跨模块改动面极大，需重做主聊天会话协议与工具回环桥接 | 在未独立评审工具桥前仓促接入会带来工具丢失、鉴权与权限边界风险 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：任一 slot 共存测试失败、`composer-compact.test.js` / `composer-bottom-spacing.e2e.test.js` 失败、浮层或 Token 门禁红灯，或真实浏览器亮/暗/390px 检查出现透底、溢出或输入区遮挡。
- 最小实验：先落盘后端增量模块与前端组件并跑通 `omnimux` 构建与单测，再在真实 Chromium（`ego-browser`）用构建产物验证暗色、Codex 升级解锁、Antigravity 登录菜单、Codex/Claude 切换确认、亮色与 390px 窄屏。
- 原创与许可证声明：新增模块、样式、文案、测试与结构化验收记录均为本仓原创编写（AGPL-3.0），未复制第三方源码或视觉资产。

## 回归验证

### 宿主 DocumentPortal 组件直调导致 Hook 崩溃

- 输入范围：返回带 `useState` 与 `useLayoutEffect` 内部 Hook 的 `useDocumentPortal()` 工厂，并反复打开与关闭登录方式菜单与切换弹层。
- 性质：始终以 JSX `<HostPortal>{children}</HostPortal>` 挂载 portal 组件，开关切换不触发 Rules of Hooks 错误，同时覆盖 `available=false` 隐藏、短屏翻转、右键忽略与局部刷新去重。
- 属性用例：`plugins/plugins/omnimux/src/client/composer-switcher/composer-switcher.test.js`
- 撤回后失败：在 `plugins/plugins/omnimux/src/client/composer-switcher/ComposerAuthChip.jsx` 临时撤回为 `HostPortal({ children: menuNode })` 后运行 `node --test src/client/composer-switcher/composer-switcher.test.js`，退出码 1，断言报错 `Error: Rendered more hooks than during the previous render.`。
- 恢复后通过：恢复 JSX 挂载后同一命令全部通过，退出码为 0。

### BYOK 凭据字段错位与异步并发/OAuth 生命周期

- 输入范围：真实 `/omnimux/byok/config` 载荷 `{ providers: [{ provider: 'google' | 'openai', configured: true }] }`、慢/快竞态 `load()`、并行 `busyActions` 与 OAuth `start -> updated -> submit -> authorized/failed/cancel` 事件序列。
- 性质：按 `provider` 字段识别已配置/已检测状态，过期 `load()` 不覆盖新结果，并行动作互不串扰，OAuth 授权页仅自动打开一次并在终态正确收口。
- 属性用例：`plugins/plugins/omnimux/src/client/composer-switcher/catalog.test.js`
- 撤回后失败：在 `plugins/plugins/omnimux/src/client/composer-switcher/catalog.js` 临时撤回 `entry?.provider` 读取后运行 `node --test src/client/composer-switcher/catalog.test.js`，退出码 1，断言报错 `AssertionError [ERR_ASSERTION]: '' !== '已检测'`。
- 恢复后通过：恢复 `entry?.provider || entry?.providerId || entry?.id` 后同一命令全部通过，退出码为 0。

### ADC 目录误判、BYOK Google 注入与 pending 误锁模型

- 输入范围：`GOOGLE_APPLICATION_CREDENTIALS` 指向可读目录、`credentials.describe('OMNIMUX_MEDIA_KEY_GOOGLE')` 返回已配置、`modelsSource: 'pending'` 以及 `credentialStored && cliOwned && !routeConfigured` 场景。
- 性质：目录不被误判为 ADC 文件，`gemini-api-key` 正确反映凭据存在性，pending 缓存期不误锁模型，未配置路由时保留 `row.models` 放行语义。
- 属性用例：`plugins/plugins/omnimux/src/agents/cli-model-requirements.test.js`
- 撤回后失败：在 `plugins/plugins/omnimux/src/agents/antigravity-auth-probe.js` 临时撤回 `stat.isFile()` 校验后运行 `node --test src/agents/cli-model-requirements.test.js`，退出码 1，断言报错 `AssertionError [ERR_ASSERTION]: true !== false`。
- 恢复后通过：恢复 `stat.isFile()` 校验后同一命令全部通过，退出码为 0。

### Bots 本地模型会话下底部登录方式 dock 泄漏

- 输入范围：同一 `[data-composer-seat]` 内挂载 `[data-omx-bot-local-model="true"]` 与 `[data-omx-composer-auth-chip="true"]` 的真实 Chromium DOM。
- 性质：存在 Bots 本地模型胶囊时底部 `[data-composer-dock]` 保持 `display: none`，常规主聊天会话仍正常显示登录方式入口。
- 属性用例：`plugins/plugins/omnimux/src/client/composer-switcher/composer-switcher.e2e.test.js`
- 撤回后失败：在 `plugins/plugins/omnimux/src/client/styles.js` 临时撤回 `:not(:has([data-omx-bot-local-model="true"]))` 限定后运行 `node --test src/client/composer-switcher/composer-switcher.e2e.test.js`，退出码 1，断言报错 `AssertionError [ERR_ASSERTION]: 'flex' !== 'none'`。
- 恢复后通过：恢复限定选择器后同一命令全部通过，退出码为 0。

### OAuth 设备码字段与宿主契约对齐及 secret 输入掩码

- 输入范围：符合 `oauth-session.js` 真实结构的 `{ notice: { url, code: 'ZX99-11', message }, pendingPrompt: { promptId, kind: 'secret', message } }` 载荷。
- 性质：切换弹层与底部登录方式菜单均读取 `notice.code` 渲染设备码，并对 `pendingPrompt.kind === 'secret'` 使用 `type="password"` 与 `autoComplete="off"`。
- 属性用例：`plugins/plugins/omnimux/src/client/composer-switcher/composer-switcher.test.js`
- 撤回后失败：在 `plugins/plugins/omnimux/src/client/composer-switcher/ComposerAuthChip.jsx` 临时撤回为 `oauthAttempt.notice?.userCode` 后运行 `node --test src/client/composer-switcher/composer-switcher.test.js`，退出码 1，断言报错 `AssertionError [ERR_ASSERTION]: The input did not match the regular expression /ZX99-11/. Input: 'Authorize in browser提交打开授权页取消授权'`。
- 恢复后通过：恢复 `oauthAttempt.notice?.code` 后同一命令全部通过，退出码为 0。

### OAuth 轮询在取消/覆盖/销毁后的过期回包竞态与延迟 Hub 绑定

- 输入范围：订阅时 `__omnimuxHubEvents` 尚未挂载、先启动 `att-A` 触发轮询挂起、再覆盖启动 `att-B` 后才返回 `att-A` 失败响应。
- 性质：延迟挂载的 `__omnimuxHubEvents` 在 `startAgentOAuth` / `load` / `subscribe` 时补绑；已被取消、覆盖或销毁的旧 `attemptId` 轮询回包不得覆盖或清除新尝试状态。
- 属性用例：`plugins/plugins/omnimux/src/client/composer-switcher/catalog.test.js`
- 撤回后失败：在 `plugins/plugins/omnimux/src/client/composer-switcher/store.js` 临时将 `isStale` 撤回为 `() => false` 后运行 `node --test src/client/composer-switcher/catalog.test.js`，退出码 1，断言报错 `AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: undefined !== 'att-B'`。
- 恢复后通过：恢复 `disposed` + `timer` + `attemptId` 守卫后同一命令全部通过，退出码为 0。
