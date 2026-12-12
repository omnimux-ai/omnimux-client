# DSH 0.3.0-alpha.1 and plugin compatibility

Tracks [#845](https://github.com/omnimux-ai/omnimux-client/issues/845). Baseline [#485](https://github.com/omnimux-ai/omnimux-client/pull/485) pinned 0.2.3-alpha.2. Use the official [0.3.0-alpha.1 release](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-alpha.1) and its [upgrade guides](https://github.com/deepseek-ai/deepseek-harness/tree/741a7ae1a55f760398cf93ae3fd9dbd97cb07e90/docs/upgrade-guide). The [AA change](https://github.com/anywhere-labs/Agents-Anywhere/pull/1029) covers the new projection format. The [sidebar release](https://github.com/omdsh-dev/DSH-better-sidebar/blob/168ac3443194e1e65f6e84fa17e489455cdd1b95/package.json) targets an older host and requires a verified local build.

## 假设

The 0.3 host needs a single shared React 19 renderer per tree, SessionStore and SessionData providers, a native tool registry, matching Cordis peers, and compatible desktop patches. The two Bots release guards depend on the actual workspace slots. Plain package discovery cannot show whether lazy services or real UI actions work.

## 验收标准

Build from the exact official tag and verify package digests, patch coverage, plugin layers, documentation and lockfiles. Check all 15 local bundles plus Better Sidebar in isolated Electron, including launch, tool execution, restart with old data, layout, settings, onboarding, permissions, and a user action per plugin. Keep the normal release tier composition. Use synthetic data and local service fixtures only.

| Group | Required observations |
| --- | --- |
| Core, sidebar, Bots | session with a completed file tool, panel state across switches and restart, task dispatch and isolation |
| Assets, products, inspiration, workflow, Clip | import, persisted product and collection, save and reopen canvas, mock node execution, local edit and export |
| Browser, viewer, video | extension round trip to a local page, display a file, inspect a generated thumbnail |
| Market, analytics | local fixture install, disable and remove, opt-in event delivery to a loopback receiver |
| Influencer, social, TikTok selection | persisted character, offline account draft, sample selection import, filtering and deduplication |

## 证伪方式

Reject missing bundles, wrong release hashes, duplicate host modules, inactive required rows, stale session state, hidden runtime errors, unexpected skips, or use of a different host. Verify the committed build in isolated Desktop before merge and the merged build in Dev before accepting a recoverable upgrade. No production rollout.

## 回归验证

### 创建项目发出无效的重命名请求

- 输入范围：从项目库创建本地项目，经过建目录、创建工作区、创建会话和打开画布。项目接口只接受标题修改，工作区负责会话归属。
- 性质：创建项目和会话后不再发送只有会话 ID 的项目 PATCH 请求，原会话与项目路径仍传给画布。
- 属性用例：`plugins/plugins/omnimux-workflow/src/client/projects/newProject.test.mjs`
- 撤回后失败：原客户端在相同输入下多发一次 PATCH，空请求列表断言失败。真实隔离桌面也报告该请求 400，服务端要求 title。旧绑定入口只有创建流程调用，项目重命名仍独立发送标题。
- 恢复后通过：同一文件 21 项通过。桌面用例 `app/dsh-desktop-next/e2e/golden/core-preview-stages.spec.ts` 保存并执行模拟节点，重启后从项目库进入创作页并看见原节点。

### 启动日志包含私有链接参数

- 输入范围：合成的本地启动链接，单段或分段写入，随后输出普通诊断。
- 性质：控制台及日志回调均应隐藏敏感参数，保留普通诊断。私有 IPC 消息保持原样。
- 属性用例：`app/dsh-desktop-next/tests/host-process.spec.ts`
- 撤回后失败：原始转发方式导致输出仍含合成标识，预期 false 的断言失败。
- 恢复后通过：按行过滤后 Host 进程及脱敏套件共 58 项通过，含真实子进程分片写入。

### 桌面载荷中未交付的可选功能

- 输入范围：DSH 0.3 的五个未启用的可选包，桌面根清单、内嵌 CLI 清单和传递依赖。
- 性质：构建产物与两份运行清单都不能声明未交付功能。保留已支持的核心依赖。
- 属性用例：`app/dsh-desktop-next/tests/prepare-payload.spec.ts`
- 撤回后失败：分别撤回依赖排除、内嵌 CLI 清单清理，前者意外带入 Office 扩展，后者额外声明五个未交付依赖。
- 恢复后通过：相同输入通过，载荷、Host 和日志定向套件共 75 项通过。

### 首次运行与市场开关

- 输入范围：DSH 0.3.0-alpha.1 的登录引导、重试、账户选择、社区市场切换与电脑操作设置。
- 性质：登录浮层在可交互的文档区域，切换后重新读取宿主的最新插件状态。
- 原回归：`app/dsh-desktop-next/tests/ui-layout-contract.spec.ts`
- 覆盖边界：实际点击原先被 inert 父节点阻止，改用官方 Portal 后两组引导场景通过。远程插件清单查询补充必填空参数后，市场与电脑操作两组测试 19 项通过。外部登录仅走本地模拟服务。

### 右侧栏把视图退出时的会话取消记为错误

- 输入范围：正在打开的右侧栏会话视图卸载，正在打开的会话实际失败，以及会话引用在视图仍在线时被释放。夹具执行桌面依赖中安装的 DSH 0.3.0-alpha.1 SidebarSessionView。
- 性质：视图释放自身引用时只结束该次打开，不写错误。真正的打开失败仍应记录，包括失败与卸载发生在同一次事件循环时。
- 属性用例：`app/dsh-desktop-next/tests/upstream-family/sidebar-session-view.spec.ts`
- 撤回后失败：未打补丁的安装包在最后一个挂载卸载时多记录一次 `Sidebar Session opening failed`，对应断言失败。另两项通过。真实隔离桌面的 Bots 任务派发流程也捕获了该日志。
- 恢复后通过：安装补丁后用同一夹具复跑，三项均通过。待打开的引用仍在最后一个挂载卸载时释放一次，另两种错误仍记录。

### 共享依赖在第二个嵌套位置缺少子依赖

- 输入范围：两个插件经不同路径解析到同一份物理安装，根级已有不同版本，子依赖也发生版本冲突，且存在回边。
- 性质：每个实际装入的位置都必须能解析自己的依赖。同一条链上的循环引用复用可见的祖先，兄弟目录不能相互借用依赖。
- 属性用例：`app/dsh-desktop-next/tests/prepare-payload.spec.ts`
- 撤回后失败：原遍历仅按物理路径去重，第二处缺少 child。实际 arm64 构建在检查 zustand 时找不到 use-sync-external-store。
- 恢复后通过：两个载荷测试文件共 33 项通过。重新收集 1,048 个包，检查 62,301 个归档文件并从归档启动 Host 成功。

### macOS 电脑操作组件的构建输入

- 输入范围：没有预编译组件的 macOS 安装，Yarn 在嵌套目录安装官方 App Cast 包，构建器按上游源码相邻目录查找它。
- 性质：从同一安装解析官方构建输入，保留签名检查，已有签名产物不重编译。
- 属性用例：`app/dsh-desktop-next/tests/upstream-family/cua-native.spec.ts`
- 撤回后失败：嵌套安装夹具复现 ENOENT，实际 macOS 构建因找不到 App Cast 构建器退出。
- 恢复后通过：使用临时构建目录组织两个官方输入后，电脑操作和载荷套件 26 项通过，macOS arm64 成功生成归档。

### 单个视频的消息预览

- 输入范围：工具返回单个 MP4、单张图片和多项媒体，含折叠工具消息。
- 性质：视频以暂停的首帧显示，卡片仍用原地址打开，图片保持原渲染路径。
- 属性用例：`plugins/plugins/omnimux/src/client/attachments/assistantMessageMediaEnhancer.test.ts`
- 撤回后失败：单视频卡片错误使用图片元素，缺少视频元素的断言失败。在桌面中观察到破图。
- 恢复后通过：两套媒体测试共 20 项通过。真实桌面的播放器能播放，附加卡片能解码 64 像素宽的首帧，同一视频没有错误的图片节点。

### 分析插件启动后停止投递

- 输入范围：使用真实 Cordis 上下文加载分析插件，覆盖激活和插件卸载。在隔离桌面启用回环采集器，并通过 Host 入口提交合成的页面关闭事件。
- 性质：已启用的队列在插件存活期间能接收事件，只有释放作用域时才停止。
- 属性用例：`app/dsh-desktop-next/tests/analytics-cordis.spec.ts`
- 撤回后失败：旧逻辑在注册 effect 时已经调用 dispose，真实 Cordis 用例未收到 plugin-load。
- 恢复后通过：让 effect 返回清理函数后，Cordis 用例和插件 73 项测试通过。隔离桌面的回环采集器收到测试经 Host 接口提交的 stage-close，退出后可重启。
- 桌面操作：在隔离桌面启用回环采集，往返剪辑与资产标签页，从首页对话发起本地资产读取。模拟模型只选择工具，Host 执行 `assets_list` 后，采集器自动收到一条工具名匹配、`isError=false` 的 `tool-call`。
- 覆盖边界：合成的 stage-close 断言只验证事件投递。按[分析插件的数据口径](../plugins/plugins/omnimux-analytics/README.md#看数据)，只有声明占用产品舞台的页面才产生 stage-open 和 stage-close。普通工作台标签页不在统计范围内。

### Windows 电脑操作组件的依赖检查

- 输入范围：Windows x64 与 arm64 的发布目录、缓存和打包目录，包括缺少程序集、错误 CPU 和启动失败的情形。上游已将该组件切换到 .NET Framework 4.8。
- 性质：发布、复用和归档均要求程序与 CuaProtocol、System.CommandLine 程序集。缺件不能复用缓存。保留逐项 PE 架构检查和程序启动检查。
- 属性用例：`app/dsh-desktop-next/tests/upstream-family/cua-windows-native.spec.ts`
- 撤回后失败：Windows 构建错误要求 .NET Framework 不生成的 runtimeconfig 和 deps 文件。按实际发布目录重放，原逻辑的 16 项测试有 9 项失败。
- 恢复后通过：电脑操作组件与相邻套件 28 项本地测试通过。实际 Windows 环境的打包和程序启动由同提交构建检查验证。

### 灵感卡片更新后丢失收藏按钮

- 输入范围：本地条目、合集成员的收藏与取消收藏，以及保存创作草稿后返回的条目。
- 性质：修改结果和重新读取时的本地身份与合集关系一致，关系由合集表决定，派生属性不写入原始条目。
- 属性用例：`plugins/plugins/omnimux-inspiration/src/http-entry.test.js`
- 撤回后失败：两个 HTTP 用例分别缺失 is_local 与 collection_id。桌面在同一合集内点击星标后，接口成功但该卡的收藏按钮消失，重启后已收藏。
- 恢复后通过：固定的两条用例与含它们的 1,065 项离线服务端回归通过，核对了修改、详情、列表和底层存储。

### 从全屏返回首页时重复切换会话栏

- 输入范围：用户在全屏业务页点击首页，宿主在同步处理期间或事件入队后停顿 440 毫秒，分栏先于会话栏提交或宿主始终未退出全屏。
- 性质：从同步处理结束后开始计算等待时长，返回分栏只展开一次。若仍停留在业务页，以原超时回调实际到达为准恢复折叠。已经结束的切换不能清除新的切换。
- 属性用例：`plugins/plugins/omnimux/src/client/nav-rail.test.js`
- 撤回后失败：固定时钟的两个用例失败。实际阻塞另使原分栏用例和种子 1511 的延迟提交用例各发出两次展开请求。
- 恢复后通过：固定时钟的两个用例、实际阻塞 440 毫秒的两个原用例和导航套件 44 项均通过。同步处理完成前保留展开意图，保留原超时恢复和首次进入分栏的断言。

### 模型适配器逐个卸载导致 Host 退出清理超时

- 输入范围：同一轮中一个或多个适配器变化、随后轮次的变化，以及适配器先于主插件卸载的情形。恢复配置后立即关闭真实 Host。
- 性质：同一轮只读取一次最新提供商状态。主插件卸载时取消尚未执行的刷新，不在拆除期间重复计算目录或请求写入。保留应用退出期限和清理完成确认两个约束。
- 属性用例：`plugins/plugins/omnimux/src/host/apply.test.js`
- 撤回后失败：两条用例分别观察到十二次读取而非三次、卸载前两次读取而非零次。两次 Linux 运行在恢复配置后未获得退出确认。受控降速亦观察到 HMR 在等待配置事务，上游触发强制退出。
- 恢复后通过：两条固定回归与相邻配置同步共 33 项通过。重复运行同一 Host 校验，七次关停均完成。CPU 采样中，修复前适配器变更回调占约七成样本，修复后不再居于主要调用栈。保留原恢复测试立即关停的次序。

### 配置恢复完成后立即退出与重载事务重叠

- 输入范围：运行中或已排队的热重载、无 HMR 的配置、排队时或排队前父进程断开、迟到的队列回调、排队和清理失败。
- 性质：桌面请求退出时，已提交的配置操作完成后才在事务内开始 DSH 清理。父进程断开后不等待停滞的队列，迟到的回调既不重复执行清理也不导致提前完成。保留 DSH 五秒清理期限、桌面十秒更新期限和明确的完成确认，错误不得上报为成功。
- 属性用例：`app/dsh-desktop-next/tests/host-entry.spec.ts`
- 撤回后失败：原始关停顺序下三个固定断言失败，另一个断连用例捕获了迟到回调提前完成的竞态。合并适配器刷新后 Linux 恢复配置的进程仍缺少关停确认。在隔离 Host 把真实配置事务保持到关停请求后 5.9 秒，旧逻辑在约 5 秒时退出，未收到确认。
- 恢复后通过：Host 入口和父进程套件共 56 项通过。相同事务时序的两次对照运行分别在约 7.2 秒、6.9 秒收到明确确认，保留恢复后立即关停的原测试步骤。

### 恢复后的普通退出过早中断配置重载

- 输入范围：恢复后立即退出，子进程在接到关停请求 3178 毫秒后完成清理。邻近用例涵盖已确认但有活动句柄的进程、无确认退出和更新交接。
- 性质：普通退出允许上述恢复操作完成并留下清理结果，卡死的子进程仍须在 Electron 五秒退出期限内结束。更新交接继续要求成功退出和显式清理确认。
- 属性用例：`app/dsh-desktop-next/tests/host-process.spec.ts`
- 撤回后失败：修复前的固定用例读不到清理结果。另在真实 Host 中将重载事务保持 3178 毫秒，普通退出在三秒时送出 SIGTERM，DSH 抢先处置 HMR，记录关停失败。相同时序下严格更新交接收到完成确认。
- 恢复后通过：调整普通退出的等待分配，保留 Host 的 4500 毫秒总预算，先留 3900 毫秒给有序清理，之后两次信号各等待 300 毫秒。固定用例和相邻 Host 入口、进程套件共 57 项通过。超过预算仍会升级终止，不保证未完成写入。

### 高负载下强制退出后只恢复部分草稿

- 输入范围：同一项目会话的连续键入、项目和 Bot 之间切换、按文档隔离的可信与合成输入、冷启动后首次打开原会话。真实 Electron 用本地模拟网关。
- 性质：连续编辑每 1.5 秒至多请求一次写盘，空闲时停止，通知不携带输入内容。按会话 ID 分别核对输入、热切换、强制退出前、冷启动后尚未选中项目和选中项目后的全文。保留 SIGKILL 和原有恢复断言。
- 属性用例：`app/dsh-desktop-next/tests/preload-app.spec.ts`
- 固定用例：`app/dsh-desktop-next/e2e/support/bots-m1-flow.ts`
- 撤回后失败：Linux Golden 曾只恢复 27 个字符中的 25 个。本机在输入和切换时将渲染器降速 4 倍后恢复正常，旧运行时在强制退出前能读回 27 个字符，重启后同一键为空，新断言在打开项目前失败。单测未能找到处理输入的监听器。
- 恢复后通过：可信输入合并单测通过。相同降速、未在测试侧请求写盘的真实桌面流程在冷启动后读回 27 个字符，点开同一项目后全文一致。
- 覆盖边界：[Electron 写盘请求](https://github.com/electron/electron/blob/v44.11.5/shell/browser/api/electron_api_session.cc#L699-L701)是异步操作。保留 [Chromium 的存储调度](https://github.com/chromium/chromium/blob/152.0.7977.169/components/services/storage/dom_storage/storage_area_impl.cc#L637-L664)，只由应用主页面在实际编辑时请求提前写盘。刚输入就杀进程或存储故障时，最后一批编辑仍可能丢失。

### 群聊恢复后输入框一直等待会话目录

- 输入范围：同一个 DSH 会话服务，群聊先于目录到达、首次刷新后目录仍在等待、目录先发布无关会话、目标会话加入并同步更新引用计数、首次连接失败后手动重试、会话未列出但已驻留，随后切换群聊并卸载。
- 性质：优先保留已可用的会话。未取得引用时随目标会话到达恢复原生输入，每个群仅持有一个有效引用。已知连接失败可重试，切换和卸载释放引用与订阅。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/group-chat-ui.e2e.test.js`
- 撤回后失败：群聊记录已到但目录稍后补齐时，原生会话没有挂载，输入控件为空。仅监听目录时，首次刷新结束后仍等待且没有重试入口。另在一次高负载强制重启后观察到群消息已恢复而输入框仍显示连接中，该次未捕获具体异常。
- 恢复后通过：使用相同的目录顺序和会话 ID，输入框自动恢复，后续目录通知不替换控件，失败后可手动重试。切群和卸载后均未遗留引用，群聊界面回归通过。

### 群聊取得引用后没有显示历史流打开失败

- 输入范围：已取得群会话引用，打开请求正常完成但会话状态为 error、打开请求被拒、成功打开后流中断又恢复，以及在等待期间切换群聊。
- 性质：仅在当前会话的历史流已打开时挂载原生输入框。已知错误保留群消息并提供重试，过期请求不能改变当前群状态。重试和卸载释放上一次引用及状态订阅。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/group-chat-ui.e2e.test.js`
- 撤回后失败：引用就绪但历史流返回 error 时，原生输入区仍在，找不到重试按钮。上游 Session.doOpen 对远端失败记录状态后正常返回，不能只捕获同步异常。
- 恢复后通过：相同的失败状态和拒绝请求均显示重试。再次打开后显示原生输入框，流中断时再次提示，恢复后无需重复申请引用。切群后上一条请求的延迟回执不替换新群的输入框，卸载无残留订阅。

### 社媒运行环境误报 MCP 挂载数为零

- 输入范围：DSH 0.3 原生注册表的注册、移除、同前缀的其他服务、旧版枚举方法、注册表暂不可用和恢复。
- 性质：以当前根注册表的 `getAll()` 为准，按完整服务前缀列出名称并据此计数。保留旧版查询路径，查询失败不改变已有注册或阻止下次刷新。不会因观察状态而调用任何工具。
- 属性用例：`plugins/plugins/omnimux-social/src/engine/mcp-bridge.test.js`
- 固定用例：`app/dsh-desktop-next/tests/social-mcp-tools.spec.ts`
- 撤回后失败：固定种子 845 的混合命名空间输入首次失败。真实 Cordis 和 DSH ToolsService 已注册合成社媒工具，原桥接只查询旧接口，返回 0 项而预期 1 项。
- 恢复后通过：同样的 50 组输入通过，暂不可用及恢复测试通过。真实注册表从仅有其他服务到注册、再移除社媒工具，状态计数依次为 0、1、0。
- 覆盖边界：外部社媒账号、真实浏览器服务与发布未调用。工具枚举不代表账号已授权执行。

### 社媒注册表暂不可用时误报零挂载

- 输入范围：侧车运行时注册表暂时缺失或抛错，随后恢复并返回空列表或有效工具。检查中英文摘要和展开详情，再刷新同一面板。
- 性质：不可统计时返回不可用状态，界面不编造工具数量或暴露原始错误。恢复后只有当前服务的实际空列表显示零挂载。
- 属性用例：`plugins/plugins/omnimux-social/src/client/runtime-bootstrap.e2e.test.js`
- 固定用例：`plugins/plugins/omnimux-social/src/engine/mcp-bridge.test.js`
- 撤回后失败：缺少工具服务时仍返回 connected。界面收到 unavailable 时摘要和详情均误报 0 / 19。
- 恢复后通过：桥接与组件回归共 8 项通过，摘要和详情使用既有错误状态，刷新后正确显示真实空列表。

### 原生抽屉收起后固定侧栏菜单消失

- 输入范围：桌面宽度 800 与 1280，原生侧栏为普通列、折叠抽屉或展开抽屉，设置插槽可能位于导航对话框或嵌套的业务对话框。
- 性质：从固定栏打开原生菜单时以当前可见的按钮为焦点返回目标。导航抽屉内的设置入口可转发，其他对话框里的同名按钮不能接收转发。
- 属性用例：`plugins/plugins/omnimux/src/client/nav-rail.test.js`
- 撤回后失败：三种设置插槽都被导航抽屉的 dialog 角色排除，两个原生菜单缺少固定栏焦点目标。升级前和初版候选在 800×580 折叠抽屉下均无法直接打开这两个菜单。
- 恢复后通过：三种设置插槽保留正确的触发目标，原生菜单能重新查找已替换的固定栏按钮，未挂载固定栏时退回原生触发器。另由 `app/dsh-desktop-next/tests/official-rail.spec.ts` 验证两个安装产物对焦点目标的查找。隔离桌面在两种主题下直接打开更多菜单，按 Esc 后焦点回到固定栏，按回车重新打开。

### 账号菜单未读取产品登录状态

- 输入范围：初次读取和主动核验，包含成功、未登录、缺失字段和错误响应。
- 性质：向产品桥接传递布尔核验标志，只接受成功响应正文中的布尔登录态。桥接不可用或响应不符合契约时向本地 Host 核实。
- 属性用例：`app/dsh-desktop-next/tests/official-rail.spec.ts`
- 撤回后失败：原生菜单把响应外层当成状态正文，两个布尔用例及错误、缺字段用例共四项失败。
- 恢复后通过：安装产物中的读取函数正确处理登录、登出和异常响应。使用模拟状态，不涉及真实账号。

### 账号菜单退出时误用原生账号并回放旧状态

- 输入范围：OmniMux 账号已登录，点击侧栏退出。覆盖 HTTP 失败、连接异常、已确认退出、退出前或退出中请求的登录状态迟到，以及旧头像最后返回。用独立菜单动作检查原生退出。
- 性质：退出只作用于选中的账号。失败提供本地化提示且不调用原生退出。通过 Hub 的同一个退出方法在发出请求前清除缓存，旧状态和旧头像都不能覆盖新身份。
- 属性用例：`app/dsh-desktop-next/tests/official-rail.spec.ts`
- 固定用例：`plugins/plugins/omnimux/src/client/auth-gate.test.js`
- 撤回后失败：两个失败分支都调用了原生退出，旧头像重新写入已登录状态，Hub 未暴露退出方法。仅清除本地缓存时，失败用例只读了一次状态，成功重试未清除之前的错误提示。隔离桌面中模拟 503 时菜单静默关闭。放行下一次退出后，旧头像使已退出的菜单再次显示退出入口。
- 恢复后通过：桌面菜单十项、Hub 认证与登录门控五十项通过，故障分支不切换原生账号，重新读取 Host 状态，重试成功后清除前次提示，旧响应不恢复登录。真实双账号及外部身份提供方未测。

### 从剪辑返回首页后缩窄窗口又打开剪辑

- 输入范围：工作台存储已附着或未附着，首页、切换会话和新会话，原生面板为全屏、并排或已收起。
- 性质：强制返回首页要关闭对应原生面板。工作台焦点操作成功不能证明原生面板已关闭。切换会话时保留原会话的普通并排面板。
- 属性用例：`plugins/plugins/omnimux/src/client/workbench/ensure-conversation-visible.test.js`
- 撤回后失败：固定种子 683 产生已附着工作台的反例，返回值表示已收起但面板实际仍展开。隔离桌面在宽屏回首页后仍有展开的并排面板，缩到 800 后剪辑重新全屏。
- 恢复后通过：显式核对原生收起状态，退出全屏与原生收起按顺序执行，保留重复调用保护。

### 市场安装弹窗在浅色下标题难辨

- 输入范围：两种主题下的安装弹窗、技能选择器、分类菜单、工作台菜单和封面背景。
- 性质：背景来自宿主已定义的浮层语义色，随主题更新。
- 属性用例：`plugins/plugins/omnimux-market/src/client/market-surface-theme.e2e.test.js`
- 撤回后失败：五处使用未定义的背景变量，退回固定深色。旧版和初版候选的浅色安装弹窗标题对比度均为 1.09∶1。
- 恢复后通过：五处使用与原生弹窗相同的背景变量，亮暗主题的渲染检查通过。隔离桌面在常规和最小窗口中读到的背景分别跟随浅色和深色主题，输入框及关闭按钮中心均可点击。

### 首页标题缩放反复触发布局通知

- 输入范围：旧版直接标题与 DSH 0.3 带标题组的布局，行宽 244 至 600 像素、显示或隐藏预览标记，以及一帧内多次变宽或变窄。
- 性质：可用宽度取整行，扣除图标、间距和可见徽标。文字自身的宽度不作为可用空间。尺寸变化合并到下一帧处理，卸载后不再写入。
- 属性用例：`plugins/plugins/omnimux/src/brand/hero-headline-fit.test.js`
- 撤回后失败：两个新用例失败。隔离桌面从项目和资产返回首页时，标题组的宽度随字号从 22 降到 18 再降到 16 而变化，浏览器报告 ResizeObserver 通知未交付，原始导航回归连续两次失败。
- 恢复后通过：相同输入的 16 项标题测试通过。仅将标题回调移到下一帧的对照实验也不再触发布局错误，保留桌面导航用例的原始诊断断言。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/tests/canvas-island-boundary.test.mjs` :: `host, shared and React 18 source have no imports into the React 19 canvas island`

仅将用例名改为按宿主、共享模块和客户端标明边界。桌面端与画布使用相同版本的独立 React 运行时，原用例名中的版本已过期。仍要求所有受检源文件直接导入画布的数量为零，遍历范围和断言不变。

原先经 ToolSet 直接执行删除操作。新版由原生注册表校验参数。改用 tools.execute 验证缺省确认和字符串确认都返回错误，建群前管理工具不可见，建群后才可用。

- `plugins/plugins/omnimux-bots/src/host/groups.test.js` :: `M3 group_delete schema/busy guard, resolveRoomWorkDirs privacy/dshHome guard, optional name, add/remove_members, and HTTP contracts`

旧构建号不再对应当前的会话追加实现。用同版异提交验证仍然拒绝加载，并在真实 SessionStore 中确认关闭后拒绝写入，序号不前进。

- `plugins/plugins/omnimux-bots/src/host/index.test.js` :: `the Host entry rejects a same-version DSH build with a different Session append implementation`

旧用例名中的主机版本和 ToolExecutionPipeline 已过时。改为 0.3 的原生工具注册与实际 ApprovalService，仍检查外部工作目录、禁止永不询问和审批恢复，保留原有隐私断言。

- `plugins/plugins/omnimux-bots/src/host/privacy.test.js` :: `DSH 0.2.3-alpha.2 non-never approval policy guard rejects never presets and forces ask on real ApprovalService`
- `plugins/plugins/omnimux-bots/src/host/privacy.test.js` :: `SM2 remediation: real DSH ToolExecutionPipeline + ApprovalService allow bash({ workdir }) & terminal_send external cwd and enforce privacyScoped non-never policy with restore`

旧的 resolve 和 schema 入口已移除。使用 ToolStep 检查五个工具的前台归属，无 Agent 时不可见，非前台执行返回 UNKNOWN_TOOL，并覆盖声明之后撤回权限。

- `plugins/plugins/omnimux-bots/src/host/scope.test.js` :: `Harness step admission exposes the 5 task tools only to the foreground owner`

原先读取模拟注册项的可见条件。现在对真实 getAll(agent) 逐角色比对工具集合，保留执行时二次校验、审批和输出断言。

- `plugins/plugins/omnimux-bots/src/host/tools.test.js` :: `5 M1 tools enforce when gating, execute double-checks, approval requests, and output.render`
- `plugins/plugins/omnimux-bots/src/host/tools.test.js` :: `all 28 omnimux_bot_* tools enforce exact when-gating across Project, Member, Group Member, Group Admin, Main Bot, and Local CLI`

旧工具运行时提供 schemas()。新版通过原生注册表 getAll() 和 projectToolSchema 投影，仍逐项比对所有预期的 Clip 工具名。

- `plugins/plugins/omnimux-clip/src/tools.test.js` :: `Clip activates with the pinned DSH tool runtime and exposes supported schemas`

旧 React DOM 固定版本为 18.3.1，侧栏由已移除的 Studio 目录读取。新夹具按工作区解析 19.3.1 和它的 React peer，保持私有安装且不注册为插件。侧栏用桌面实际安装清单及补丁来源校验，测试共享的清单读取函数检查物理文件并拒绝未打补丁的同版包。所有原有豁免、载荷完整性和拒绝情形仍检查。

- `plugins/scripts/task-runtime-install.test.mjs` :: `a declaration for another host generation or an expired review refuses instead of granting`
- `plugins/scripts/task-runtime-install.test.mjs` :: `a declared exemption is written exactly as the host reads it, keyed by package and host`
- `plugins/scripts/task-runtime-install.test.mjs` :: `a peer exemption never touches the admitted package payload or archive checks`
- `plugins/scripts/task-runtime-install.test.mjs` :: `an existing compatibility file is never overwritten by the installer`
- `plugins/scripts/task-runtime-install.test.mjs` :: `an undeclared support package is reported loudly and gets no exemption file`
- `plugins/scripts/task-runtime-install.test.mjs` :: `fixed react-dom support stays private, preserves its own React peer and never becomes a bundle`
- `plugins/scripts/task-runtime-install.test.mjs` :: `peer exemptions never relax the support identity, and cannot be minted for another package`
- `plugins/scripts/task-runtime-install.test.mjs` :: `sidebar support identity is the single source the studio peer must agree with`
- `plugins/scripts/task-runtime-install.test.mjs` :: `the shipped support package needs no peer exemption on the running host`

旧精确 peer 与旧清单结构已换代。以 0.3.0-alpha.1 和 packages 清单验证版本，收窄旧兼容范围、缺包、清单缺失或错误提交均应失败。

- `plugins/scripts/verify-dsh-declaration-range.test.mjs` :: `Bots 的精确 peer 必须等于当前桌面宿主版本`
- `plugins/scripts/verify-dsh-declaration-range.test.mjs` :: `底座清单缺该引用名时失败；设置清单后生效`

侧栏由正式版本号改为包含先行版本的精确版本号。仍拒绝版本范围，额外校验完整上游提交和锁文件哈希。

- `plugins/scripts/verify-profile-dependency-snapshots.test.mjs` :: `真身份文件可读，且版本是精确 semver（单一真源不得缺声明）`

公开文档的有效基线从 0.2.3-alpha.2 升为 0.3.0-alpha.1。逐个替换为陈旧版本时仍须报告文件名、错误版本与正确版本。

- `scripts/verify-docs-dsh-version.test.mjs` :: `fails when any active public document drifts to a stale DSH version`
- `scripts/verify-docs-dsh-version.test.mjs` :: `passes against the current repository active public documentation`
