# 首页中的 Bot 与项目会话

在同一个 OmniMux 首页，用户可以继续与「内容运营」的主对话，进入它发起的「开场评审」，也可以打开「新品发布」下的普通项目会话。左树点击只切换阅读和输入的目标。工作区、Bot、任务各有稳定身份，不能用显示名称或文件夹推断消息归属。[离线演示](../ui-demo/bots-projects-demo.html)

## 为什么这样分组

Orca 的 Bots 区把聊天与受派 worker 放在所属 Bot 下。项目区默认按项目列出 Git worktree，worker 的目录仍可用于审查改动。这里借用两种查找方式，项目会话沿用 OmniMux 的 Workspace/Session 关系。Orca 仅作设计参考。已核本地检出的公开 remote `https://github.com/stablyai/orca.git`，HEAD 为 `eacc559c316e85bb5f2a5e7c1e43aaa8f666c688`。[官方 Bots 文档](https://orca.dev/docs/bots) · [官方工作树文档](https://orca.dev/docs/model/worktrees#sidebar-layout) · [固定提交中的会话树](https://github.com/stablyai/orca/blob/eacc559c316e85bb5f2a5e7c1e43aaa8f666c688/src/shared/bots/bot-sidebar-tree.ts#L62-L107)

**OmniMux 现有入口。** Hub 管理首页导航。桌面宿主声明一个 `sidebar.workspaces` 单槽，原生 `WorkspaceBrowser` 在其中展示多个工作区。按工作区树查看时，层级取自已登记目录的规范路径，行下会话来自工作区的 `sessionIds`，名称允许重复。导航轨的「项目」另开 `omnimux-workflow:library` 工作流项目库，右栏文件树浏览当前目录的文件。演示中的项目会话位于首页左树。[导航轨](../plugins/plugins/omnimux/src/client/nav-rail.js#L84-L97) · [宿主槽](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/client/ui-sidebar/src/client/index.ts#L98-L109) · [原生浏览器注册](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/client/ui-workspace/src/client/index.ts#L350-L395) · [工作区层级](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/client/ui-workspace/README.zh.md#L50-L56) · [成员定义](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/workspace/workspace/src/types.ts#L62-L100)

## DS Bot 的来源与行为

| v0.4.3 源码 | 与演示的关系 |
| --- | --- |
| [threads.js](https://github.com/Fei-Craft/DS-Bot/blob/5a9dc8d3dc9e2dc22679a97e7028476ace62640c/ds-bot/src/host/threads.js) | **唯一复用的 DS Bot 执行代码。** `foreground:<botId>` 指主对话，`task:<taskId>` 指后台任务，`room:<roomId>:<botId>` 指群内成员。`pushThreadPart` 只更新所属线程及历史，`resolveLogicalSession` 用稳定地址找到当前 Session。演示调用前两类地址和续段逻辑。 |
| [Bot 后台任务](https://github.com/Fei-Craft/DS-Bot/blob/5a9dc8d3dc9e2dc22679a97e7028476ace62640c/ds-bot/src/host/bot-tasks.js#L1-L18) / [群任务板](https://github.com/Fei-Craft/DS-Bot/blob/5a9dc8d3dc9e2dc22679a97e7028476ace62640c/ds-bot/src/host/tasks.js#L1-L22) | 每项后台任务持有专用 Session 和稳定任务 ID。群任务板另外记录成员目标和进展。演示「开场评审」属于前者。 |
| [roster.js](https://github.com/Fei-Craft/DS-Bot/blob/5a9dc8d3dc9e2dc22679a97e7028476ace62640c/ds-bot/src/host/roster.js#L323-L344) / [groups.js](https://github.com/Fei-Craft/DS-Bot/blob/5a9dc8d3dc9e2dc22679a97e7028476ace62640c/ds-bot/src/host/groups.js#L794-L809) | 已注册的目录可使 Bot 会话加入现有工作区。其他可用目录按 cwd 创建，缺少可用目录时进入团队工作区。群内每个成员绑定自己的 Session。 |
| [store.js](https://github.com/Fei-Craft/DS-Bot/blob/5a9dc8d3dc9e2dc22679a97e7028476ace62640c/ds-bot/src/host/store.js#L1068-L1151) | `isTeamSession` 综合主聊、任务、群成员、群转发与历史分段的归属。将来生成项目树时，先用 Host 归属索引从工作区成员中排除这些 Session，底层工作区登记照常保留。这可避免同一路会话在两棵树重复显示。 |
| [delivery.js](https://github.com/Fei-Craft/DS-Bot/blob/5a9dc8d3dc9e2dc22679a97e7028476ace62640c/ds-bot/src/host/delivery.js#L277-L401) | 上游分别记录 exchange、投递幂等键、Session 入队及落盘。唤醒投递用 `steer` 或 `followup`，静默投递用 note。底层目标选择含主聊兼容回退，接入时必须先解析显式任务或群地址，失效即终止发送。 |
| [Cordis patch](https://github.com/Fei-Craft/DS-Bot/blob/5a9dc8d3dc9e2dc22679a97e7028476ace62640c/ds-bot/cordis.patch.yml#L1-L32) / [能力适配](https://github.com/Fei-Craft/DS-Bot/blob/5a9dc8d3dc9e2dc22679a97e7028476ace62640c/ds-bot/src/host/dsh-adapter.js#L329-L377) | 整包会挂载 Bot 插件、替换 Web 服务选择并关闭宿主通用设置页。演示只加载纯路由模块。桌面接入须按宿主实际版本选择能力，并保持 OmniMux 的设置与插件组合。 |

## 离线演示

「改动前」展示「新品发布」和「素材站」两个目录，每个目录各有两条初始项目会话。「双会话」增加一个 Bot「内容运营」及其唯一的后台任务「开场评审」。项目消息留在原项目，评审选择回到主对话。已结束的任务仍可阅读，发送时保留草稿。

文案、状态、回复和投递回执均为本地样例，保存在当前浏览器。模型、团队数据库、真实文件系统与跨设备投递属于桌面集成范围。[模型](../ui-demo/bots-projects/model.js) · [浏览器入口](../ui-demo/bots-projects/app.js)

从仓库根依次核验来源、运行五项[路由单测](../ui-demo/bots-projects/model.test.mjs)，再生成可单独打开的 HTML。单测覆盖切换与重开后保留项目草稿、任务续段后的投递、重复选择与已结束任务、已移除任务拒收，以及新建会话按项目复用空白草稿。

```sh
node ui-demo/bots-projects/build.mjs --verify-vendor
node --test ui-demo/bots-projects/model.test.mjs
node ui-demo/bots-projects/build.mjs
```

[构建脚本](../ui-demo/bots-projects/build.mjs) 固定 DS Bot v0.4.3 的提交 `5a9dc8d3dc9e2dc22679a97e7028476ace62640c`、三个上游文件的字节数和 SHA-256。HTML 内嵌 DS Bot 的 [Apache-2.0 许可证](../ui-demo/bots-projects/vendor/LICENSE)及[完整 NOTICE](../ui-demo/bots-projects/vendor/NOTICE)、宿主主题的 [MIT 许可证](../ui-demo/bots-projects/vendor/deepseek-harness/LICENSE)和[本仓许可证](../LICENSE)。宿主[主题变量](../ui-demo/bots-projects/vendor/deepseek-harness/design-platform.css)来自本仓[子模块固定提交](../PROVENANCE.json)，亮色取 `body`，暗色取 `body[data-ds-dark-theme]`。页面入口同时设置 html 的 `data-theme` 与 body 的宿主暗色属性。

## 本轮实测

五项路由单测通过。最终 HTML 在 Chromium 中以本地文件直接打开，18 项浏览器断言通过。走过的连续操作包括在项目留草稿、点 Bot 名进主对话、进任务续段后发送、采用开场、向已结任务再次发送、回项目并刷新。A、B 两种选择都验证过。1440 × 900 桌面宽度下检查了亮暗主题，390 × 844 窄屏下检查了左右抽屉、键盘焦点与 Escape 返回；页面资源请求中没有 HTTP 或 HTTPS 依赖。

这里记录离线演示和原生线程函数的验收结果。桌面插件、真实任务队列和重启恢复按下列桌面验收项核验。

## 桌面插件实施范围

独立可启用的 `omnimux-bots` 插件提供 Bot 和任务。首页左栏同时展示 Bots 与项目会话，项目沿用原生工作区树、查找、上下文菜单和新建操作。Bot 通过已登记的工作区选择工作目录，主对话和每项任务使用独立的原生 Session。用户可创建 Bot、开始任务、在原生对话中交互、结束任务并打开历史。分镜和商品样例留在离线演示。实际决策使用任务会话的原生提问和审批。

Bot ID、任务 ID 与所有分段的 Session 归属由宿主存储。视图用该归属投影普通会话和工作区成员，保留宿主原始索引。DS Bot `threads.js` 负责逻辑地址解析与分段切换。投递先提交包含逻辑地址和实际 Session 的请求记录，再使用同一个 DSH 请求 ID 入队。未确认的请求可对原 Session 核对，任务已关闭或目标已变更时拒绝向其他 Session 重发。

当前 DSH 的 `sidebar.workspaces` 是单槽，原生工作区组件没有独立 Factory。Hub 在这个宿主版本的插槽上组合原生工作区组件和 Bot 分组。宿主插槽契约不匹配或插件未启用时保留原生侧栏。核心读写、任务来源验证和收件地址由宿主插件处理。测试环境从同一 DSH 版本启动独立配置，使用合成模型验证创建、投递和刷新，正式启用由产品发布流程决定。

## 桌面接入时要验证什么

1. **首页与会话切换。** 通过系统目录选择器登记工作区，从项目新建会话并留下草稿。从同一工作区创建 Bot，再切回项目。验证 Bot 的空白 Session 可直接输入，项目仍可找到自己的草稿，侧栏折叠与恢复可用。正文查询同时命中超过 20 条 Bot 会话时，项目命中仍会显示。[原生导航](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/client/ui-workspace/src/client/navigation.ts)
2. **归属与权限。** Bot 主对话可委派任务，普通项目和任务会话没有该工具。用户可用原生对话、提问和审批跟进任务。续开后旧段保留在详情，结束后关闭输入，回到主对话仍可发送。同名会话与分段按 Session ID 验证，相关行只在 Bots 下出现。
3. **重复投递与恢复。** 模拟创建任务后回执中断，在原标签页刷新并用原内容重试。核对原请求 ID、任务和消息只出现一次。旧窗口在任务关闭或续段后提交原生草稿时，Host 拒绝写入旧 Session，窗口保留草稿。刷新窗口并重启 Host 后核对任务与分段归属。若有持久化的待处理输入，结束及续开均返回忙碌并保留该队列。使用合成模型与真实 DSH 会话执行链路，真实模型调用另行记录。
4. **版本与界面。** 核对 DSH 的版本及提交。桌面配置中的 beta 插件须显式启用，Profile 升级保留已启用的选择。以真实浏览器检查亮暗主题、目录下拉、窄屏、原生右栏及插件停用后的工作区树。[实现和已知限制](../plugins/plugins/omnimux-bots/README.md)

## 旧标准变更

- `plugins/scripts/sync-release-policy.test.mjs` :: `keeps every Alpha plugin and a development marker in the default Dev target`
  Bots 在从未启用的默认 Dev 配置中保持关闭。测试另核对显式安装和重复同步。
- `plugins/scripts/sync-release-policy.test.mjs` :: `uses the lifecycle registry as the exact Alpha plugin and tool-prefix source`
  精确生命周期断言增加 Bots 的插件 ID 和工具前缀。
- `plugins/scripts/verify-license-consistency.test.mjs` :: `真实仓库：15 个插件全部登记且通过`
  许可证校验纳入新增的 Bots 包，登记数为 16。
