# DeepSeek Harness 0.4.0-alpha.2 for Desktop Next

## 假设

Desktop Next can run the upstream Alpha.2 package family with one copy of the Host services, existing plugin selections and the existing desktop approval boundaries. The new workspace and schedule formats require an upgrade of stored data. A downgrade requires the complete pre-upgrade state, including session logs.

## 验收标准

- Build from the pinned upstream tag. Check the desktop runtime, shared libraries, plugin peers, both lockfiles, bridge artifact, sidebar and applied patches. Check archived runtime names against the official package order.
- Test startup and restart with a fresh Profile and a previous Profile. Check the new workspace environment, existing session membership, scheduled destinations, full-text search and Bot session visibility. A standalone directory must not confer membership of an unrelated workspace.
- Exercise a real local file read through the desktop, observe completion, verify sidebar and composer branding in light and dark mode and ensure cold start does not open an external browser.
- Preserve Computer Use opt-in, explicit choices, first-use approval and the existing system-input defaults. A script may not silently extend an approval to its inner tools.
- Require positive and negative controls for changed scanner paths. Keep the model identifier check scoped to both the repository path and full match.
- Verify Host acknowledgements on first launch and restart using the same Windows installer for three rounds. Exercise native macOS installers and Linux Golden.
- Prepare OmniMux Desktop 2.0.40. Publish only from the reviewed main commit after backing up the previous Dev installation and verifying the upgraded Dev. Check both signed and notarized macOS images, the Windows installer, the in-app update notes and the stable downloads against the same build. Do not publish standalone plugins.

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

- 商品图片持久化验收遵循[商品媒体的单次选择规则](../plugins/plugins/omnimux-products/src/batch2-p1-regressions.test.js)。桌面测试在隔离窗口拖入生成的 PNG，经[桌面文件选择](../app/dsh-desktop-next/src/preload-app.ts)和商品暂存后保存，重启核对图片。禁止为测试放宽外部路径检查，原生系统文件对话框不在这项验收范围。

- `plugins/plugins/omnimux-bots/src/host/index.test.js` :: `the Host entry rejects a same-version DSH build with a different Session append implementation`
- `plugins/plugins/omnimux-bots/src/host/privacy.test.js` :: `DSH 0.3.0-rc.5 non-never approval policy guard rejects never presets and forces ask on real ApprovalService`

The Host guard now requires Alpha.2 at `22f5e5b` instead of RC.5 at `42235f1`. A different commit still fails before session dispatch. The approval test names the current version and still requires the installed service to reject never presets and enforce ask. Workspace fixtures use the default environment's main directory. A real WorkspaceRegistry test changes that directory during Bot creation and requires rejection with no session created. On success the Bot gets the chosen directory without joining the project's sessions.

- `plugins/plugins/omnimux/src/client/bot-workspace/index.test.js` :: `uses the owner route only for the managed Projects search and passes through native search with no Bots`

- `plugins/plugins/omnimux/src/host/bot-http.test.js` :: `Project search excludes Host Bot ownership before the pinned 20-result cap`

- `plugins/plugins/omnimux/src/host/bot-project-search.test.js` :: `a corpus above the SQLite binding limit still uses a Project allowlist and DSH ranking`
- `plugins/plugins/omnimux/src/host/bot-project-search.test.js` :: `does not return a snippet from a session that became Bot-owned during search`
- `plugins/plugins/omnimux/src/host/bot-project-search.test.js` :: `excludes group member sessions (room.sessions & room.segments) listed in ownedSessionIds from project search`
- `plugins/plugins/omnimux/src/host/bot-project-search.test.js` :: `fails at the native provider work budget if pages cannot finish`
- `plugins/plugins/omnimux/src/host/bot-project-search.test.js` :: `handles a smaller provider page size and discards hits from a stale cursor generation`

The default index streams ranked matches and accepts a session allowlist. Tests exercise a large allowlist, group ownership and ownership changes during a live stream. A smaller result window now advances by excluding already processed sessions. This replaces the old provider cursor generation test. An interrupted stream cannot publish its partial result. The work budget now includes per-event verification and searches within a session as well as calls for another ranked window.

The Alpha.2 browser reads a stream. When Bots manages Projects, the owner-only route searches the default SessionSearch index for eligible sessions. It verifies each match against the current event surface through SessionQuery without enabling the retired full-text index. The provider ranks candidates. Both the number of candidates checked and the size of a result page are bounded. The managed browser always checks excerpts through the Host, even when the Bot list is empty or unavailable. A change in ownership or service phase restarts search. Without the Bots client, DSH keeps its native browser. Paging uses short-lived references scoped to the same peer, search text and archive filter. They only remember which results to omit. The 32 KiB request limit stays in place. Recompute session visibility for each page and check ownership again before returning excerpts.

- `scripts/verify-docs-dsh-version.test.mjs` :: `fails when any active public document drifts to a stale DSH version`
- `scripts/verify-docs-dsh-version.test.mjs` :: `passes against the current repository active public documentation`

All eight active declarations now require Alpha.2. The negative control still inserts a stale version into each document and checks the reported location and both versions.

### Desktop and catalog checks

The Host emits `agent/request-finish` in place of `agent/request-error`. Error and aborted requests keep their failure details and retry decision. A successful finish must pass through without logging a failure. Native launches exercise the installed detached launcher with the process boundary intercepted. The settings tests now mount the real ModelController in Cordis. The previously unknown model name entered the official catalog, so a distinct unregistered fixture now exercises the original fallback assertion.

The plugin manager now selects a row and presents actions in its detail pane. Tests follow the native list, detail and back controls and continue to verify visibility, persistent selection, Beta status and scrolling. The previous header's variable paint height only applied to the retired layout.

- `plugins/scripts/verify-agent-presets.test.mjs` :: `omni-agent disables extra synchronous compaction retries via compactionRetries: 0 across generator and shipped forms`

Alpha.2 rejects the retired key and performs [one compaction per pressure check](https://github.com/deepseek-ai/deepseek-harness/blob/22f5e5ba5fe4990824a6d5101e75d752763d9ac0/docs/upgrade-guide/v0.3.0-rc.4/compaction-basic-retain-keys/guide.md). Preserve the original message tail and both existing budgets. Remove only the [retired workflow and Ralph tools](https://github.com/deepseek-ai/deepseek-harness/blob/22f5e5ba5fe4990824a6d5101e75d752763d9ac0/docs/upgrade-guide/v0.3.0-rc.3/workflow-ralph-removal/guide.md) and their obsolete configuration. Keep the existing subagent providers and the separate product canvas tools. A rollback restores the RC.5 application, bundled presets and data together.

### 群聊验收

群聊验收在现有成员弹窗核对待批准人、在输入区核对批准卡，写入前先核对目标文件不存在。英文桌面的弹窗名称为 `Members`。Linux 失败现场已显示目标成员的 `Needs confirmation`，旧测试因查找 `Group members` 未匹配到弹窗。按真实名称定位，保留中英文状态、单次批准、落盘与汇报检查。两条跳过记录如被折叠，展开后仍逐人核对。模型按钮用父级蒙版显示图标，保留原始图标引用检查并核验替代图案能解码、可见且可以点击。独立移除蒙版时检查失败，恢复后通过。桌面群聊的委派、逐次批准、会话搜索隔离和重启恢复均在脚本化网关上验证。项目正文检索使用官方默认搜索服务。桌面测试不再另行开启旧的内存索引。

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

### 网络共享文件拖出

- 输入范围：正斜线和反斜线共享地址、设备命名空间、解析后指向共享地址的文件。
- 性质：共享地址不能作为本机绝对路径使用，Windows 必须包含明确的本机盘符。地址和解析结果均须核实。按官方会话主机判定来源。已由操作系统挂载且具有本机绝对路径的文件仍可按原审批读取，读取期间的版本变化仍会阻止拖出。
- 属性用例：`app/dsh-desktop-next/tests/upstream-family/file-drag-resource.spec.ts`
- 撤回后失败：在模拟文件系统边界，三类共享地址均发起了本机文件检查，断言 3 项失败。测试没有连接真实共享。
- 恢复后通过：三类共享地址均在文件检查前被拒绝，重映射到网络地址的请求也没有读取文件内容，相关 23 项通过。

### 默认配置下的项目搜索

- 输入范围：有助手的工作区、普通项目正文、私聊、已替换的消息、归档会话、分页和查询期间归属发生变化的会话。
- 性质：沿用官方默认全文索引。先排除不属于该次搜索的会话，再用当前消息核验每个片段，返回前复核助手归属。拒绝不属于本次请求的续页信息。
- 属性用例：`plugins/plugins/omnimux/src/host/bot-http.test.js`
- 相关验证：`app/dsh-desktop-next/e2e/support/bots-m1-flow.ts`
- 撤回后失败：恢复默认配置后，旧全文索引关闭，桌面项目检索请求返回 503。临时开启旧索引的测试不能覆盖用户默认安装。
- 恢复后通过：使用默认服务和真实桌面创建助手后，项目搜索准确找到目标项目会话且未返回助手专有消息。桌面上按区别于标题的正文检索并打开目标会话。真实服务对照确认已替换的消息被排除，新内容可搜到。默认配置下通过 HTTP 分 13 次查完 1,050 个会话，无重复。

### 创建助手期间切换工作目录

- 输入范围：工作区默认目录在创建会话、命名、应用模型设置或提交期间发生变化，重试时已有失效的请求预留。
- 性质：未完成创建时发现目录变更，拒绝绑定旧目录。失效的请求不可复用。只处理本次新建且仍未被接管的空会话。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/index.test.js`
- 撤回后失败：分别在等待原生创建、等待模型设置生效时切换目录，缺少对应复核的版本仍返回成功，预期拒绝的断言失败。
- 恢复后通过：创建期间及应用模型设置后提交前的对照均拒绝绑定，旧请求重试发生冲突，不保留本次临时模型选择。新建且未使用的会话停止并归档，不删除原生日志。

### 项目换目录后的助手隔离

- 输入范围：项目主目录改到私密目录、已归档私密目录或新的普通目录。普通助手仍在使用修改前的目录。包含重启后可查询或缺失的会话头。
- 性质：普通任务、续部和后台任务新建会话前核对实际使用的目录。设置私密目录须核查其他普通助手现有会话的真实目录。拒绝重叠或无法核实的绑定，不迁移文件、已有会话和权限。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/index.test.js`
- 相关验证：`plugins/plugins/omnimux-bots/src/host/bot-tasks.test.js`
- 相关验证：`plugins/plugins/omnimux-bots/src/host/privacy.test.js`
- 撤回后失败：相同三个场景在未修复版本全部失败。普通任务和反向私密绑定进入了原生会话创建流程，后台委派进入运行状态。
- 恢复后通过：工作区服务与合成目录对照均拒绝冲突。冷会话缺失时拒绝，头部可查后允许无冲突目录，原会话保留。后台委派失败仅通知发起方。另以官方 Query 与 JSONL 持久化服务核验未加载的会话。拒绝重叠、允许独立目录、未唤醒旧助手，没有持久化会话头时拒绝新绑定。

### 后台任务绑定与重启恢复

- 输入范围：任务已创建尚未登记时，另一个助手先将目标目录设为私密。已保存但尚未恢复投递的后台任务对应私密归档。项目在请求预留或未加载会话查询期间换目录。
- 性质：登记任务时复核实际会话目录。恢复投递前遇到冲突须继续暂停，不得把旧任务换绑到新会话。失效的创建请求不可在新目录重试。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/bot-tasks.test.js`
- 相关验证：`plugins/plugins/omnimux-bots/src/host/index.test.js`
- 撤回后失败：并发绑定未被拒绝，待核查任务被绑定，目录变化后的原请求重试成功。三个场景的业务断言均失败。
- 恢复后通过：并发目录冲突拒绝登记，旧任务维持待核查且未投递，失效请求被拒绝。重新选择目录并使用新请求可创建。三项与真实工作区服务用例合计 4/4。

### 创建请求已保存而原生会话尚未创建时重启

- 输入范围：创建助手、新任务、续部时在预留请求后中断。重启后项目目录已变或保持不变。旧预留可能没有目录摘要，原生会话可能已写入。
- 性质：重启仍须核实原目录。变更或缺少依据时拒绝创建，原请求失效。重选后新请求可用。目录未变时可继续，已存在且会话头吻合的旧会话按原编号恢复。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/index.test.js`
- 撤回后失败：缺少目录摘要校验时，助手、任务、续部均在新目录创建，缺少依据的旧请求也成功创建。四项拒绝断言全部失败。
- 恢复后通过：四种情况均拒绝且没有原生创建。另验证原目录重试、旧版和新版部分创建的恢复、保存期间切换目录，共 8/8。

### 项目搜索中的会话来源

- 输入范围：普通项目、已归档来源、回溯、私密助手、多级派生、历史分支、子代理、旁支、缺失或循环的父会话及查询期间改变的归属。
- 依据：官方 [项目搜索入口](https://github.com/deepseek-ai/deepseek-harness/blob/22f5e5ba5fe4990824a6d5101e75d752763d9ac0/packages/api/session-controller/src/list.ts#L170-L179) 只搜索普通会话和回溯会话。[会话头](https://github.com/deepseek-ai/deepseek-harness/blob/22f5e5ba5fe4990824a6d5101e75d752763d9ac0/packages/core/session/src/types.ts#L114-L135) 记录回溯来源和部分历史分支的父会话。
- 性质：排名和分页前排除助手及其能追溯来源的派生会话。返回摘要前复核归属。保留来源可核实的普通项目回溯，不改动会话、索引或权限。
- 属性用例：`plugins/plugins/omnimux/src/host/bot-http.test.js`
- 相关验证：`plugins/plugins/omnimux/src/host/bot-project-search.test.js`
- 撤回后失败：旧查询未传官方来源条件，25 个子会话占满首屏并返回摘要。排名时原会话转为助手所有，回溯摘要仍可返回。三项断言失败。
- 恢复后通过：原始响应仅含普通项目与其回溯，归属变化时拒绝过期结果。路由和项目搜索 27 项全部通过。另用真实 JSONL 存储和 SQLite 搜索，通过 HTTP 读取返回值。首屏与下一页共 23 个普通项目和可验证的回溯会话，搜索仅私密内容含有的文字无命中。归档范围和旧版请求的返回结果符合相同约束。

### 项目正文搜索与助手列表加载

- 输入范围：助手列表尚未挂载、加载中、加载失败、空列表、移除后与服务恢复。
- 性质：列表展示和正文查询分别处理，挂载状态不改变摘要检查，服务恢复后重新查询。
- 属性用例：`plugins/plugins/omnimux/src/client/bot-workspace/index.test.js`
- 撤回后失败：列表挂载前返回了助手摘要。只改查询入口时，空列表从错误恢复到就绪没有触发重新查询。
- 恢复后通过：已启用助手时一律通过宿主核对正文，服务不可用时不回退，归属变化或服务恢复时重新查询。卸载助手后保留原生浏览器。侧栏、路由和项目搜索共 33 项通过。

### 翻页期间恢复助手服务

- 输入范围：桌面浏览器已加载 720 个结果，助手列表从不可用恢复到空列表，随后会话归属改变。另核对正文服务暂不可用和明确禁止访问的响应。
- 性质：同一浏览器重新查询时保留当前页的短引用，引用只用于排除已显示的结果。每次查询仍由宿主检查归属。服务暂不可用时使用原生仅搜索标题等信息的状态，访问被拒时不重试。
- 属性用例：`plugins/plugins/omnimux/src/client/bot-workspace/index.test.js`
- 相关验证：`plugins/plugins/omnimux/src/host/bot-http.test.js`
- 撤回后失败：重新绑定时丢失当前页引用，请求重新携带超过 32 KiB 的会话编号。服务暂不可用时抛错，未返回原生不可用状态。两项断言失败。
- 恢复后通过：挂载后的组件连续请求 11 次，每次小于 256 字节。恢复前后延续同一页引用，区分服务暂不可用和拒绝访问。宿主端上限不变。

### 普通分支复制的历史消息

- 依据：官方[普通分支命令](https://github.com/deepseek-ai/deepseek-harness/blob/22f5e5ba5fe4990824a6d5101e75d752763d9ac0/packages/api/session-controller/src/commands.ts#L235-L259)复制历史后省略来源。[会话观察](https://github.com/deepseek-ai/deepseek-harness/blob/22f5e5ba5fe4990824a6d5101e75d752763d9ac0/packages/session-query/session-query/src/observation.ts#L18-L23)给出复制的事件数。
- 输入范围：助手和普通项目的无来源分支、再次分支、可核实的回溯、提前截断的回溯、复制和新消息同时命中、无法核实的复制范围。
- 性质：按授权仅排除来源无法核实的复制消息。官方索引对会话排序后，按每个候选的复制范围核对消息。用同一会话中新写的匹配消息替代旧摘要，不让被排除的摘要占据结果名额。明确的回溯只继承实际复制到的排除范围。查询结束释放观察记录，不改动会话或索引。
- 属性用例：`plugins/plugins/omnimux/src/host/bot-project-search.test.js`
- 撤回后失败：返回复制消息，且无法核实范围时仍返回结果。官方分支命令、JSONL、SQLite 和 HTTP 联测复现助手正文出现在分支、再次分支和从分支回溯的三条摘要中。
- 恢复后通过：相同查询中助手旧消息零命中。普通项目在原会话和明确回溯中可搜到旧消息，在未记录来源的分支中搜不到旧消息。两类分支的新消息均可查。复制范围无效时拒绝结果。

### 移到后台时接替前台的会话

- 输入范围：复制当前历史或创建空会话，期间目录变成私密目录、项目切换目录、会话被接管，另覆盖目录缺失、命名或保存失败和未指定项目的普通助手。
- 性质：复制前检查来源，登记前在状态锁中核对原生会话、实际目录、归属和适用的项目选择。冲突时不切换前台，不改变原任务或已有权限。未选项目的普通助手按普通后台任务规则使用团队目录，不对缺失的指定项目回退。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/bot-tasks.test.js`
- 相关验证：`plugins/plugins/omnimux-bots/src/host/index.test.js`
- 撤回后失败：6 个拒绝场景未按预期阻止登记或未在正确阶段拒绝，另有 3 项暴露命名和保存失败后空会话未清理及无项目普通助手缺少目录。未登记会话的清理对照中，可清理会话未被取消。
- 恢复后通过：交接相关 11 个场景通过。未登记候选被接管时保留，取消期间被接管时不归档。重复清理只对无人使用的新空会话执行一次。上游原生分支及来源测试 38 项通过。

### 群聊会话登记和轮换

- 输入范围：群成员或转发会话首次创建、替换会话、同时发起两次准备和登记前私密目录发生变化。
- 性质：在当前成员与会话归属、最终目录和项目选择均核实后再登记。轮换失败时保留原会话、历史和可写目录。被拒的新会话不能影响无关目录选择。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/groups.test.js`
- 撤回后失败：成员和转发会话的首次创建或轮换被拒时均留下无效会话编号，另有两项在准备尚未完成时提前公布新编号。
- 恢复后通过：6 个对照均通过。合法并发请求共用新会话，冲突时仅清理本次新建且未被接管的空会话，原有会话并发恢复和停止仍可用。

### 取消安装的测试隔离

- 输入范围：模拟安装子进程，进程组退出成功、进程组不存在及按单个子进程退出。
- 性质：单测不向真实系统进程组发送信号。保留取消失败回执和子进程退出断言，区分进程组已退出和需要单独终止子进程的分支。
- 属性用例：`app/dsh-desktop-next/tests/shared/profile-materializer.spec.ts`
- 撤回后失败：旧测试对固定模拟编号调用系统进程组退出操作。实际运行时未触发期望的子进程终止，取消安装的断言失败。
- 覆盖边界：是否存在同号真实进程组取决于系统调度，不以真实进程重放。
- 恢复后通过：9 项通过。模拟进程组不存在时仍发送子进程退出信号，进程组已成功退出时不重复发送。产品取消行为未变。

### 会话归属保存结果不确定

- 输入范围：助手交接、群成员和群转发的新会话已写入文件，后续同步失败，进程内仍保留旧记录。
- 性质：写入开始后，不能只按旧记录清理可能已经登记的新会话。登记前拒绝的未使用空会话仍可清理。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/bot-tasks.test.js`
- 相关验证：`plugins/plugins/omnimux-bots/src/host/groups.test.js`
- 撤回后失败：交接回执已落盘的新前台会话被误归档。群成员和转发两例均错误取消了已登记的会话。
- 恢复后通过：三例均保留新会话，群聊重启后可打开同一会话。交接相关测试 70 项和群聊相关测试串行 131 项通过。

### 助手按当次请求更新上下文上限

- 输入范围：会话头仍指向旧模型，当次请求使用其他模型和独立输出预算。覆盖正常完成、一般中止以及模型明确报告的输入过长错误和中止。
- 性质：沿用 Alpha.2 请求结束通知和当次调用配置。只有确认为上下文超限时才收紧对应模型的上限，分开记录默认与指定输出预算，保留下游决定。本地会话丢失的恢复仍只处理错误，最多重试两次。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/ds-bot-v0416-sync.test.js`
- 相关验证：`plugins/plugins/omnimux-bots/src/host/local-agents/local-agents.test.js`
- 撤回后失败：固定相同请求和监听器，移除超限记录后，当次模型仍使用原声明的窗口，未按返回的 200000 上限更新。
- 恢复后通过：当次模型按实报上限收紧，指定预算下的输入上限为 134464。旧路由和默认预算保留，正常结束及一般中止不误记，明确报告超限的中止按 128000 收紧。

### 默认输出预算与同值手动选择

- 输入范围：Alpha.2 适配器填入的默认输出上限与调用方明确传入的数值相同，或结束通知与会话头的模型、输出预算不同。
- 性质：按请求头记录的默认来源区分两种预算。核对服务商、模型和预算后才使用来源标记。会话和按模型读取的默认额度保持一致，单独指定相同数值的请求不继承默认额度的限制。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/ds-bot-v0416-sync.test.js`
- 撤回后失败：模拟适配器在真实 Alpha.2 请求流程补入 32000 后，模型报告组合超限。按模型读取默认额度得到 168000，同值显式请求得到 134464，二者与预期相反。
- 恢复后通过：默认路由和同一会话均按 134464 计算，同值手动请求保持 168000。模型或预算不符时不复用会话头的默认标记。上下文和本地会话测试 27 项、真实内核请求流程与模拟适配器测试 16 项通过。

### 已结束的私密委派与辅助模型

- 输入范围：普通助手和普通群聊接收的委派、普通用户消息、私密助手或继承私密范围的委派，缺少工作编号、工作已不存在、工作属于其他会话的历史，以及只保留收件任务的便签、追问答复、只记录末位发件人的批量转发和携带近期发言的群聊邀请。使用原生 Alpha.2 已结束回合、结算后重开的协调数据库和模拟模型。
- 性质：在压缩决策中，跨供应商选择辅助模型前核对本次所读历史中的委派和会话归属。已结束的私密委派和无法核实来源的委派只使用当前会话模型。保留可核实的普通委派、同供应商选择和普通辅助模型无效响应的原有处理。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/ds-bot-v0416-batch2-sync.test.js`
- 撤回后失败：只检查普通助手与群聊归属时，私密委派、继承私密范围的委派以及三种记录无法核实的情形均调用了另一供应商的模拟模型。仅检查收件任务的版本也错误发送了便签、批量转发和单条追问答复。通过群聊登记入口创建普通成员邀请，重开数据库后即使标记为用户发起，仍无法核实每一条随附群聊记录的来源，原实现会发给辅助供应商。将原生工作目录提示误作委派会错误拒绝普通历史，三个普通路径对照失败。
- 恢复后通过：不能确认普通来源的情形均仅调用当前会话模型。保留普通委派、来源明确的普通群聊用户输入、同供应商选择及无效响应的处理。原生目录提示不计入委派，也不送给辅助模型。相关历史测试 12 项通过。未使用真实内容或真实模型。

### Windows 退出前的进程清单

- 输入范围：安装包退出检查开始时，系统进程查询首次超时、连续超时、拒绝访问，以及退出后查询超时。两次托管环境首启在约 10 秒处报告进程清单失败和测试清理，均未取得宿主退出确认。时间与查询超时相符，原记录未包含系统错误码。
- 性质：仅首次查询明确超时且尚未发出退出指令时，记录并重新获取一次完整清单。不得使用部分或旧结果。退出指令至多一次，保留 18 秒退出时限、宿主确认、退出码、残留进程和强制清理判定。再次超时、非超时错误或退出后查询失败均不能通过。
- 属性用例：`app/dsh-desktop-next/tests/shared/packaged-windows-exit.spec.ts`
- 撤回后失败：固定模拟系统调用，首次超时立即清理应用，未发送退出指令。连续超时也未能在清理前再次获取完整清单。两项断言失败。
- 恢复后通过：模拟首次超时后完整识别主进程和辅助进程，仅发出一次退出，未触发强制清理。持续失败和权限拒绝仍拒绝通过，退出后不重试。18 项通过。
- 覆盖边界：用模拟进程固定超时时序，原生安装包验证检查实际三轮退出结果，不能由正常退出推断原生超时已经触发。

### Windows 控制台辅助进程与主程序共用退出时限

- 输入范围：安装包的主程序和 Host 正常退出后，控制台辅助进程仍在。固定主程序在退出指令后 805 毫秒或 17650 毫秒退出，辅助进程在最后一次身份核对前退出或仍存活。
- 性质：自然退出等待共用原 18 秒时限，扣除主程序退出和已用的清点时间。保留主程序实测退出耗时。终止前复查进程身份，实际发起终止时即使随后清点归零也必须记为强制清理。
- 属性用例：`app/dsh-desktop-next/tests/shared/packaged-windows-exit.spec.ts`
- 撤回后失败：模拟时钟下固定等待一秒，主程序早退时在第 1805 毫秒就进入最后核对，晚退时等待到第 18650 毫秒。两项时限断言失败。
- 恢复后通过：两种情形均在第 18000 毫秒核对目标，已退出时不干预，仍在时保留强制清理记录。20 项通过。
- 覆盖边界：模拟清点不耗时。原生安装包第二轮重启后曾对控制台进程发起终止，当时未记录父进程链，无法据此确定其自行退出所需时间。实际验收仍要求同一安装包连续三轮均无强制清理。

### 升级前群聊委派的原回执

- 输入范围：使用旧版参数顺序记录的已送达和待核实群聊委派。固定调用助手、群、请求编号、接收人、任务正文、执行时机和追问引用，分别变更其中一项。对照普通私聊、当前版本新建记录和重复请求。
- 性质：先查现行记录。仅群聊请求发生冲突时，按旧版规则核对原调用助手在原群的同一编号及完整规范化内容。只有确实存在可重放的旧回执才返回。缺失、待核实、旧投递选项不符或内容变动仍遵循原冲突处理。不写回、不补发，不变更新请求和审批。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/handoffs.test.js`
- 撤回后失败：重开协调数据库后，原请求与显式传入旧默认值的请求都被误判为不同任务。旧版在请求摘要中包含群内返回方式和执行时机，新版群聊省略这两项。
- 恢复后通过：相同请求取得原回执，改变接收人、正文、执行时机、追问引用或传入无效选项均不能取回。换调用助手、群或编号按独立新请求处理。另用旧入口创建立即与排队两种委派，关闭数据库再用新入口各并发重试五次，原账本不变，各只有一次投递和一次收件人执行。
- 覆盖边界：使用实际群聊派发和 SQLite，收件人的模型响应使用合成内容。未调用外部服务。

### 商品图片选择和重启

- 输入范围：在隔离桌面生成一张 8×8 的 PNG，分别保存为资产和商品图片。用外部路径直接新建商品作为拒绝对照。
- 性质：商品入口仅接受已选择的本地文件或受管副本。拖入文件后使用商品暂存接口，再保存商品。重启后的两份预览都必须能解码，尺寸与输入相同。
- 原回归：`app/dsh-desktop-next/e2e/golden/core-preview-stages.spec.ts`
- 覆盖边界：固定图片验证桌面实际拖入、两种媒体保存和重启后的预览。模拟数据无法覆盖不同系统的文件对话框、跨进程选择到达顺序。未选取的外部路径和重复使用由[商品文件选择用例](../plugins/plugins/omnimux-products/src/batch2-p1-regressions.test.js)另行验证。
- 旧测试结果：主线更新商品文件选择要求后，旧测试连续两次在未选择图片的情况下创建商品，均收到 403。
- 复测结果：隔离桌面拖入图片、暂存、保存和重启验证连续三次通过。商品插件五项测试通过，包括未经选择、重复使用和暂存失败后的拒绝。桌面测试不重试被拒绝的选择。
