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
