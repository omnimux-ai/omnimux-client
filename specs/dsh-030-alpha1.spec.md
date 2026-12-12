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

- 输入范围：使用真实 Cordis 上下文加载分析插件，以本地采集器接收合成事件，分别覆盖激活、工作台关闭和插件卸载。
- 性质：已启用的队列在插件存活期间能接收事件，只有释放作用域时才停止。
- 属性用例：`app/dsh-desktop-next/tests/analytics-cordis.spec.ts`、`plugins/plugins/omnimux-analytics/src/index.test.js`
- 撤回后失败：旧逻辑在注册 effect 时已经调用 dispose，真实 Cordis 用例始终未收到 plugin-load。桌面关闭工作台也没有向本地采集器发送 stage-close。
- 恢复后通过：让 effect 返回清理函数后，Cordis 用例和插件 73 项测试通过。隔离桌面在关闭工作台时收到 stage-close，退出后可重启。
