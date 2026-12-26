# DeepSeek Harness 0.4.0-alpha.2 for Desktop Next

## 假设

Desktop Next can run the upstream Alpha.2 package family with one copy of the Host services, existing plugin selections and the existing desktop approval boundaries. The new workspace and schedule formats require an upgrade of stored data. A downgrade requires the complete pre-upgrade state, including session logs.

## 验收标准

- Build from the pinned upstream tag. Check the desktop runtime, shared libraries, plugin peers, both lockfiles, bridge artifact, sidebar and applied patches. Check archived runtime names against the official package order.
- Test startup and restart with a fresh Profile and a previous Profile. Check the new workspace environment, existing session membership, scheduled destinations, full-text search and Bot session visibility. A standalone directory must not confer membership of an unrelated workspace.
- Exercise a real local file read through the desktop, observe completion, verify sidebar and composer branding in light and dark mode and ensure cold start does not open an external browser.
- Preserve Computer Use opt-in, explicit choices, first-use approval and the existing system-input defaults. A script may not silently extend an approval to its inner tools.
- Require positive and negative controls for changed scanner paths. Keep the model identifier check scoped to both the repository path and full match.
- Verify Host acknowledgements on first launch and restart using the same Windows installer for three rounds. Exercise native macOS installers and Linux Golden. No public release.

## 证伪方式

Stop if an older workspace loses its identity, a scheduled destination becomes ambiguous but is assigned automatically, a private Bot appears in general search, a required approval disappears, or a package exits without a clean Host acknowledgement. Do not start the upgraded application on existing data before verifying a full recovery archive.

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：dependency
- 决策边界：将 Desktop Next 固定到同一版 Alpha.2，桌面与插件使用同一宿主。保留权限和数据恢复手段。不得将旧版直接读回新版数据作为恢复策略。

### 对标 1：DeepSeek Harness

- 来源：deepseek-ai/deepseek-harness
- 固定版本：22f5e5ba5fe4990824a6d5101e75d752763d9ac0
- 证据引用：[工作区环境](https://github.com/deepseek-ai/deepseek-harness/blob/22f5e5ba5fe4990824a6d5101e75d752763d9ac0/docs/upgrade-guide/v0.4.0-alpha.1/workspace-environment/guide.zh.md) 与 [定时任务归属](https://github.com/deepseek-ai/deepseek-harness/blob/22f5e5ba5fe4990824a6d5101e75d752763d9ac0/packages/schedule/schedule/src/storage.ts#L254-L260)
- 证据等级：source-read
- 许可证核验：MIT，保留根目录 NOTICE 和桌面第三方许可。
- 借鉴点：使用官方工作区编号和环境服务。先验证旧数据的自动转换，再通过真实重启确认持久化。
- 不采用及原因：目录可以属于多个工作区，只比较路径无法确定归属。
- 反面样本或已知限制：旧版拒绝新版存储，也不能读取含环境变化事件的会话。只恢复工作区文件会遗漏会话日志。

### 对标 2：Yarn Berry

- 来源：yarnpkg/berry
- 固定版本：@yarnpkg/cli/4.18.0
- 证据引用：[PatchFetcher](https://github.com/yarnpkg/berry/blob/%40yarnpkg/cli/4.18.0/packages/plugin-patch/sources/PatchFetcher.ts#L68-L124)
- 证据等级：source-read
- 许可证核验：BSD-2-Clause，仅核对解析和失败行为，无源码引入。
- 借鉴点：在构建时针对同版包重放补丁，对安装后的文件和行为做独立检查。
- 不采用及原因：可选补丁在目标变化时允许继续，不能用于权限与退出约束。
- 反面样本或已知限制：只替换版本号不能处理压缩后的类名和模块拆分，安装成功也不能证明插件在宿主内可用。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动）保留 RC.5 | 数据格式不变 | 缺少新版检索和工作区能力 | 无法通过新版会话全文检索验收 | 放弃 |
| 方案 B（推荐方案）整套升级 Alpha.2 | 采用官方迁移和检索服务 | 需更新插件与打包依赖，回退会失去升级后的记录 | 恢复包不可用、审批变化或旧版数据损坏时停止切换 | 采用 |

### 证伪条件与最小验证

- 推翻条件：任意一次首启或重启丢失选项，跨工作区泄露数据，或旧版无法从升级前归档恢复。
- 最小实验：使用合成数据测试工作区与任务升级，复查启动、重启、定向检索、工具调用、桌面退出及权限拒绝。
- 原创与许可证声明：适配与测试由本项目维护，上游许可和来源保留在 NOTICE 和桌面第三方声明中。

## 旧标准变更

- `plugins/plugins/omnimux-bots/src/host/index.test.js` :: `the Host entry rejects a same-version DSH build with a different Session append implementation`
- `plugins/plugins/omnimux-bots/src/host/privacy.test.js` :: `DSH 0.3.0-rc.5 non-never approval policy guard rejects never presets and forces ask on real ApprovalService`

The Host guard now requires Alpha.2 at `22f5e5b` instead of RC.5 at `42235f1`. A different commit still fails before session dispatch. The approval test names the current version and still requires the installed service to reject never presets and enforce ask. Workspace fixtures use the default environment's main directory. A real WorkspaceRegistry test changes that directory during Bot creation and requires rejection with no session created. On success the Bot gets the chosen directory without joining the project's sessions.

- `plugins/plugins/omnimux/src/client/bot-workspace/index.test.js` :: `uses the owner route only for the managed Projects search and passes through native search with no Bots`

The Alpha.2 browser reads a stream. The managed Projects view adapts the existing owner-only SessionQuery to this interface. Its current-message filter excludes replaced history and its original provider budget and ranking tests still apply. The browser uses the native stream when there are no Bot-owned sessions. Paging uses short-lived references scoped to the same peer, search text and archive filter. They only remember which results to omit. The 32 KiB request limit stays in place. Recompute session visibility for each page and check ownership again before returning excerpts.

- `scripts/verify-docs-dsh-version.test.mjs` :: `fails when any active public document drifts to a stale DSH version`
- `scripts/verify-docs-dsh-version.test.mjs` :: `passes against the current repository active public documentation`

All eight active declarations now require Alpha.2. The negative control still inserts a stale version into each document and checks the reported location and both versions.

### Desktop and catalog checks

The Host emits `agent/request-finish` in place of `agent/request-error`. Error and aborted requests keep their failure details and retry decision. A successful finish must pass through without logging a failure. Native launches exercise the installed detached launcher with the process boundary intercepted. The settings tests now mount the real ModelController in Cordis. The previously unknown model name entered the official catalog, so a distinct unregistered fixture now exercises the original fallback assertion.

The plugin manager now selects a row and presents actions in its detail pane. Tests follow the native list, detail and back controls and continue to verify visibility, persistent selection, Beta status and scrolling. The previous header's variable paint height only applied to the retired layout.

- `plugins/scripts/verify-agent-presets.test.mjs` :: `omni-agent disables extra synchronous compaction retries via compactionRetries: 0 across generator and shipped forms`

Alpha.2 rejects the retired key and performs [one compaction per pressure check](https://github.com/deepseek-ai/deepseek-harness/blob/22f5e5ba5fe4990824a6d5101e75d752763d9ac0/docs/upgrade-guide/v0.3.0-rc.4/compaction-basic-retain-keys/guide.md). Preserve the original message tail and both existing budgets. Remove only the [retired workflow and Ralph tools](https://github.com/deepseek-ai/deepseek-harness/blob/22f5e5ba5fe4990824a6d5101e75d752763d9ac0/docs/upgrade-guide/v0.3.0-rc.3/workflow-ralph-removal/guide.md) and their obsolete configuration. Keep the existing subagent providers and the separate product canvas tools. A rollback restores the RC.5 application, bundled presets and data together.

### 群聊验收

群聊验收在现有成员弹窗核对待批准人、在输入区核对批准卡，写入前先核对目标文件不存在。两条跳过记录如被折叠，展开后仍逐人核对。模型按钮用父级蒙版显示图标，保留原始图标引用检查并核验替代图案能解码、可见且可以点击。独立移除蒙版时检查失败，恢复后通过。桌面群聊的委派、逐次批准、会话搜索隔离和重启恢复均在脚本化网关上验证。需要正文检索的测试沿用隔离的内存索引，不改用户选项。

### 扫描范围复核

Gitleaks 8.30.1 对实际 Alpha.2 会话和模型补丁均未报告误报。换回旧路径分别命中两次。改变展开式、分隔符、模型路径前缀或换回旧类名也被拦截。插件管理页补丁只有当前路径与原有指纹同时匹配才通过。

## 回归验证

### 内置助手和专家启动

- 输入范围：两份内置预设和市场动态生成的专家预设，同一 Alpha.2 宿主。
- 性质：预设加载成功，保留消息尾段与原有预算，不再加载已移除的工具。
- 属性用例：`plugins/scripts/verify-agent-presets.test.mjs`
- 撤回后失败：旧预设被实际压缩服务拒绝，错误为 unknown key compactionRetries，桌面无法创建会话。另有三项已移除的模块加载失败。
- 恢复后通过：真实 Cordis 加载三种配置 3/3，预设验证 17/17，市场专家用例 22/22。桌面重启后能打开旧工作区并检查提醒。

### 脚本与工具的分次审批

- 输入范围：本机脚本获批，内部工具未申请、被拒绝或仅获批一次，以及绑定远端环境的脚本。
- 性质：外层获批不能扩大内层权限，内层一次获批不影响其余调用。
- 属性用例：`app/dsh-desktop-next/tests/upstream-family/ptc-tool-approval.spec.ts`
- 撤回后失败：Alpha.2 原包中，外层获批后连续三个内部操作均取得写入权限，包括本应拒绝的内部操作。
- 恢复后通过：实际注册服务与审批服务按次执行，拒绝生效，下一次调用仍遵循会话权限。电脑操作、配置与分次审批六套用例 153/153 通过。

### 有地址的文件拖出

- 输入范围：本机文件、相对位置、远端文件、无法核实来源的旧会话、拒绝读取的文件和独立 Blob。
- 性质：仅允许会话可读的本机原文件。拒绝后不得下载同一资源或用字节副本重试。独立 Blob 保留原行为。
- 属性用例：`app/dsh-desktop-next/tests/upstream-family/file-drag-resource.spec.ts`
- 相关验证：`app/dsh-desktop-next/tests/upstream-family/file-drag-renderer.spec.ts`
- 撤回后失败：旧 Host 在相对路径、远端地址、远端会话及来源未知四类输入上失败。原客户端在两种拒绝以及已加载 Blob 的摘要不匹配时仍然成功拖出，7 项有 3 项失败。
- 恢复后通过：客户端 7/7，真实 Host 原文件核验和操作系统拒读用例通过。异平台路径负例补齐后，桌面拖出与相邻用例合计 147/147。

### 已核准的本机图片名

- 输入范围：已读本机图片、文件名含不支持的字符、请求改名或改扩展名、摘要或大小不符、核验中途取消、原件在拖出前发生变化。
- 性质：只有经核验的本机图片允许清理文件名，保留原扩展名和字节，副本与已有临时文件共用容量限制。读取被拒绝时不创建副本。
- 属性用例：`app/dsh-desktop-next/tests/upstream-family/file-drag.spec.ts`
- 撤回后失败：含竖线的合法本机 PNG 即使核验通过也无法拖出。
- 恢复后通过：导出文件名中的竖线替换为下划线，文件内容和原件未变。桌面拖出相关 8 个测试文件 87 项通过。

### 助手会话回读和记忆

- 输入范围：当前会话和已关闭的会话、有多页历史的任务、隐藏会话、尚未结束的轮次和取消请求。
- 性质：使用官方会话事件接口按序列范围分页，保留调用方的授权和取消信号。助手自己的历史、记忆摘录和投递核对读取同一格式。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/chat-index.test.js`
- 相关验证：`plugins/plugins/omnimux-bots/src/host/memory.test.js`、`app/dsh-desktop-next/e2e/support/bots-m4-flow.ts`
- 撤回后失败：新版宿主移除了旧的分页别名，桌面空闲记忆检查未发出任何摘要请求，指定偏好未写入。只还原旧版回读时，历史搜索用例也未能找到指定消息。
- 恢复后通过：实际桌面连接脚本化网关，空闲记忆写入、敏感条目拒绝、上下文检查点、历史搜索和恢复均通过。同一搜索用例在恢复后通过。补充取消与缺失信号对照后，相关单测 126 项通过，助手全量 857 项通过。

### 只有网址的桌面图片

- 输入范围：无会话文件地址的 HTTP、HTTPS、协议相对、站内绝对、相对、Blob 网址、data 和 file 网址，另对照独立 Blob、经过核验的本机资源和无桌面桥的浏览器。
- 性质：桌面不下载这些网址，不向文件拖出接口提交字节。独立 Blob、本机授权文件和普通浏览器传输不受影响。
- 属性用例：`app/dsh-desktop-next/tests/upstream-family/file-drag-renderer.spec.ts`
- 撤回后失败：原渲染包在 8 类地址上都发起模拟下载，并将响应交给桌面文件接口。
- 恢复后通过：8 类地址均在下载和桌面调用前被拒绝。桌面拖出相关 8 个测试文件 96 项通过。

### 桌面默认图片拖动

- 输入范围：桌面主窗口中携带图片文件的默认拖动、已交给桌面处理的图片、普通链接和应用内的非文件拖动。
- 性质：组件先处理已准备好的拖动。主窗口仅取消图片携带文件的默认动作，保留链接和内部非文件操作。该监听不接管独立网页。
- 属性用例：`app/dsh-desktop-next/tests/native-image-drag.spec.ts`
- 撤回后失败：停用监听时，隔离 Electron 中的跨站图片手势具有 PNG 文件项且默认动作未取消。仅阻止客户端的额外下载无法阻止该行为。
- 恢复后通过：同一鼠标手势的默认文件拖动被取消，已准备好的桌面处理器仍只触发一次，链接和内部文本保留默认动作。桌面拖出相关 98 项通过。
