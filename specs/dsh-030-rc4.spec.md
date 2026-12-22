# DSH 0.3.0-rc.4 compatibility

## 假设

The [RC.4 release](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.4) includes the [RC.3 changes](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.3) to Computer Use and the Chat tool list. Keep the desktop opt-in policy and perform file-tool checks in Agent mode.

[Upstream RC.2](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.2) replaces the standalone Computer Use bundle with a built-in setting and migrates older profiles. The [previous integration](dsh-030-alpha1.spec.md) selected an optional package. A profile rebuild must preserve that selection until the upstream migration consumes it. The desktop lacks an App Cast receiver.

## 验收标准

- Match the official commit, the runtime archives, dependency locks and both Bots release checks. Replay patches, check notices and verify the shared host packages. Keep the existing product tiers and release policy.
- Load the desktop with Better Sidebar and the local product plugins. Confirm the initial screen, sidebar switching and a completed tool call with a scripted gateway. Inspect the packaged runtime and profile migration separately.
- Open Plugins from More. Check the command and permission controls on the Computer Use detail page, then the built-in switch. A fresh profile starts with the switch off. Retain the platform drivers while disabling App Cast. Do not grant OS permissions or operate the user's desktop through Computer Use.

## 证伪方式

Reject a missing or skipped required bundle, profile selection loss, duplicate controls, an unexpected opt-in, an active App Cast child, or version drift across the runtime and plugin workspaces. A successful process exit alone cannot prove a bundle loaded.

## 回归验证

### 升级后丢失已选的电脑操作

- 输入范围：旧组合包未选中、已选中或重复选中，含新配置显式关闭的情况。新桌面依赖不再包含旧包。
- 性质：只为已选用户保留一次迁移标记。首次加载由上游消费标记，保留显式关闭，不重新安装旧包。
- 属性用例：`app/dsh-desktop-next/tests/shared/next-profile-upgrade.spec.ts`
- 撤回后失败：原有重建函数在 RC.2 依赖下将两条相同的已选记录全部过滤，实际返回空列表，断言要求保留一条。
- 恢复后通过：同一输入保留一条，未选中与显式关闭场景保持关闭。普通加载和共享 Dev 重建两条路径均有覆盖。
- 覆盖边界：固定输入检查旧状态迁移。操作系统权限授权、真实设备控制及外部模型服务不在这些用例中。

### Bot 列表先于宿主会话目录恢复时首击失败

- 输入范围：首次点击早于目录到达，已有保留引用，等待期间切换会话或面板、快速连点，刷新失败及目标在刷新后仍不存在。
- 性质：允许已知会话立即打开。仅对宿主明确报告的未知会话复用目录刷新，确认目标存在且导航仍有效后再打开。不得回跳、伪造会话或隐藏其他错误。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js`
- 撤回后失败：在原有导航函数上运行 Bot navigation waits，第一次点击抛出 `sessions.retain: unknown session cold`。隔离桌面 Golden 05 在中断重启后点击主助理也记录了同类页面异常。
- 恢复后通过：同一用例按顺序只打开 cold、retained 和 last，失效及刷新失败均反馈不可用。BotInspector 轮换回归同时通过。
- 兄弟路径：树、详情页和工具卡共用导航入口，群聊视图已单独处理会话目录延迟。

### 旧版共享 YAML 配置导致电脑操作迁移失败

- 输入范围：已选组合包的 Profile 使用指向映射的 YAML 别名、默认空值、显式关闭、无效标量、列表或未解析的别名。
- 性质：迁移只处理有效配置，保留别名的其他使用者和显式关闭。无效输入应报错并保留旧选择，重复读取不重复迁移。
- 属性用例：`app/dsh-desktop-next/tests/profiles.spec.ts`
- 撤回后失败：RC.2 原逻辑遇到有效映射别名、别名中的显式关闭和空配置时，首次加载均抛出 expected a mapping。
- 恢复后通过：有效别名和空配置均可首启和重读，共用配置未改变。无效标量、列表和缺失锚点均被拒绝。

### 全局预览设置覆盖已迁移的电脑操作选择

- 输入范围：已选与未选的 Profile 共用全局配置，叠加仅包含预览设置的配置层，或者在 Profile、全局、启动参数中显式关闭。
- 性质：只对已迁移或用户主动选择的项继承启用位，保留显式关闭和其他字段。迁移不得改写全局文件或其他 Profile。
- 属性用例：`app/dsh-desktop-next/tests/profiles.spec.ts`
- 撤回后失败：旧实现中全局或启动配置整体替换 Profile 配置，合成后缺少已迁移的 enabled 字段。
- 恢复后通过：首启和重读得到预期布尔值，其他 Profile 保持原配置，全局和启动文件内容保持一致。
- 覆盖边界：真实 Loader 和配置编辑器使用隔离配置及无设备访问的测试插件。未授予系统权限。

### 旧选择迁移写入链接目标

- 输入范围：已选用户的配置是普通文件、指向全局文件的符号链接、悬空链接或与全局文件同源的硬链接。
- 性质：迁移只写当前 Profile 的目录项。拒绝符号链接时保留旧选择，硬链接迁移不影响另一个目录项。
- 属性用例：`app/dsh-desktop-next/tests/profiles.spec.ts`
- 撤回后失败：旧实现沿链接找到实际路径并写入。两个符号链接用例均未抛出预期的错误。
- 恢复后通过：拒绝链接和悬空链接，原选择与全局文件保留。硬链接情形下全局文件字节不变，Profile 单独承载迁移结果。
- 覆盖边界：文件系统用例在 macOS 验证，Windows 的文件符号链接依赖系统特权。
- 兄弟路径：迁移时同时核查 Profile 清单和配置文件，二者均使用同目录临时文件进行替换。

### 后续配置层重新启用 App Cast

- 输入范围：Profile、全局或启动层显式恢复 App Cast，一并启用普通电脑操作。
- 性质：桌面没有接收器。首次启动和重读均须保持 App Cast 关闭，保留电脑操作开关和其余驱动。
- 属性用例：`app/dsh-desktop-next/tests/profiles.spec.ts`
- 撤回后失败：三种输入都能覆盖原组合包层的禁用位，实际得到 disabled 为 false。
- 恢复后通过：合成配置的内置组中 App Cast 为 disabled，电脑操作仍按原值启用，输入文件字节未变。
- 兄弟路径：同时覆盖首次载入的待应用补丁和运行时配置重读。

### 首次会话列表到达时自动恢复抢占 Bot 导航

- 输入范围：工作区已就绪、首次会话列表仍在加载，期间点击单个或多个 Bot、选择面板、切换工作区，或者目录缺项、刷新失败。
- 性质：最后一次明确导航优先。有效目标只打开一次，默认恢复不得取消它。目标缺失或刷新失败时仍可正常恢复工作区。
- 属性用例：`app/dsh-desktop-next/tests/workspace-cold-navigation.spec.ts`
- 撤回后失败：用 RC.2 实际会话管理器、工作区和布局服务重现。首份列表发布就绪通知时，自动恢复先取消在途导航，调用返回 false，选中列表为空。
- 恢复后通过：同一通知顺序下只打开明确选中的会话。缺项时仍建立默认会话，重复选择面板、连续点击和切换工作区不会回跳，刷新失败后再次成功时恢复工作区。
- 覆盖边界：测试执行安装包内客户端服务，目录传输与历史记录使用隔离夹具。
- 兄弟路径：树、详情和工具卡通过统一入口请求工作区打开会话。已有会话仍走同步路径。

### 已迁移的开关无法从设置关闭

- 输入范围：已选旧组合包，全局仅设置预览，或者全局与启动层之一明确关闭。尝试修改当前 Profile 的开关。
- 性质：预览设置不阻止关闭。高层明确关闭时不能通过低层重新开启。全局、启动文件和其他 Profile 保持原样。
- 属性用例：`app/dsh-desktop-next/tests/profiles.spec.ts`
- 撤回后失败：已迁移用户关闭时，编辑器将全局预览行识别为整项配置的写入目标，随后误判启动层覆盖而拒绝保存。
- 恢复后通过：关闭仅改写当前 Profile，重读仍为关闭。两种显式关闭均拒绝重新开启。
- 覆盖边界：使用安装的 RC.2 Loader 和 ConfigEditor，电脑操作插件用无设备访问的夹具替代。
- 兄弟路径：同时验证加载、配置编辑、重读和拒绝写入路径。

### 布尔字段无效时提前消耗旧选择

- 输入范围：旧配置的启用、系统输入、预览或动画字段包含字符串、数组、数字或空值。
- 性质：这些字段的字面值必须是布尔值。整个配置为空仍按旧默认值迁移。预览和系统输入的官方表达式由 Loader 求值并校验。
- 属性用例：`app/dsh-desktop-next/tests/profiles.spec.ts`
- 撤回后失败：四个非法字段用例均未在写入前抛错。
- 恢复后通过：先拒绝非法字段，旧选择和配置文件均逐字不变。
- 兄弟路径：与配置整体为空、映射别名和显式关闭的既有用例一起验证。

### 默认会话创建期间遇到缺失的 Bot

- 输入范围：首次加载目录已经完成，默认会话或工作区还在建立。点击缺失的目标，刷新和默认创建按两种顺序完成。
- 性质：目标缺失或刷新失败时复用已准备的会话。后续有效导航优先。
- 属性用例：`app/dsh-desktop-next/tests/workspace-cold-navigation.spec.ts`
- 撤回后失败：两个完成顺序均已创建默认会话但没有选中任何会话。
- 恢复后通过：两种顺序都只选中一次默认会话。之后选面板或有效目标时没有回跳。
- 兄弟路径：同时覆盖没有工作区时的首次初始化和已就绪工作区。

### 共用全局预览设置时无法首次手动开启

- 输入范围：从未选择旧组合包的另一个 Profile 共用仅设置预览的全局配置，分别叠加全局或启动层明确关闭的情况。
- 性质：默认保持关闭。用户主动切换才保存到本 Profile。全局或启动层明确关闭时拒绝开启。不得改写全局、启动文件或其他 Profile。
- 属性用例：`app/dsh-desktop-next/tests/profiles.spec.ts`
- 撤回后失败：已有全局预览行时，配置编辑器错误地将手动开启归入全局配置并拒绝保存。
- 恢复后通过：首次开启、关闭和重读得到预期结果，高层显式关闭仍拒绝开启，其他配置逐字不变。
- 覆盖边界：实际 Loader 和 ConfigEditor 配合无设备访问的插件夹具。未授予操作系统权限。
- 兄弟路径：同测已有迁移选择的 Profile 和从未选择过的 Profile。

### 切换电脑操作时把共享预览偏好固化到 Profile

- 输入范围：已迁移和未选择的 Profile 共用预览偏好。本地预览为空、布尔值或 YAML 表达式，另测锚点引用和仅设置禁用状态的后续行。
- 性质：切换只保存本地已有的配置和用户选择的启用位。移除共享预览设置后，应恢复本地原值或字段缺失状态。
- 属性用例：`app/dsh-desktop-next/tests/profiles.spec.ts`
- 撤回后失败：关闭后移除共享预览，四组输入均错误保留共享值，覆盖了本地缺省值、布尔值或表达式。
- 恢复后通过：相同十组编辑器用例通过。共享配置保持不变，移除共享设置后恢复本地偏好，启用位仍为关闭。
- 兄弟路径：重读实际配置层，同时验证 Profile 首次开启、旧选择关闭、锚点引用和高层明确关闭。

### 配置锚点被首次手动开启覆盖

- 输入范围：当前 Profile 在电脑操作配置映射或预览字段定义 YAML 锚点，其他配置通过别名引用。全局仅设置预览。
- 性质：切换只改变当前 Profile 的启用位。引用原配置的其他行不继承开关。后续切换复用独立行。
- 属性用例：`app/dsh-desktop-next/tests/profiles.spec.ts`
- 撤回后失败：配置编辑器替换锚点所在节点，两种位置均报别名无法解析。
- 恢复后通过：手动开启和再次关闭后，原引用仍只有预览偏好，开关有独立的配置行。
- 兄弟路径：与无锚点的常规编辑、旧选择迁移和高层显式关闭一起验证。

### 旧版电脑操作偏好表达式被迁移误拒

- 输入范围：选用旧组合包的 Profile，预览和系统输入使用官方 YAML 表达式，另测启用位、动画字段和普通字符串。
- 性质：只保留预览和系统输入表达式，由原 Loader 求值及校验。迁移不执行表达式，启用位只接受布尔值。
- 属性用例：`app/dsh-desktop-next/tests/profiles.spec.ts`
- 撤回后失败：旧版有效表达式在迁移时被误判为非布尔值，导致启动失败。
- 恢复后通过：旧版预览和系统输入表达式在合成、重载后保留原值，启用位表达式和非布尔字面量仍被拒绝。
- 覆盖边界：动态表达式返回非法值时，Loader 会拒绝，旧选择可能已经迁移。
- 兄弟路径：同时检查合成和重读结果，拒绝将启用位或动画字段解释为表达式。

### RC.4 默认启用电脑操作

- 输入范围：新 Profile、仅继承共享预览偏好的 Profile、已选旧组合包并继承共享预览偏好的 Profile，以及已选旧组合包但启动层明确关闭的 Profile。
- 性质：只有保留了旧选择的 Profile 启用。首次启动和重读均保留预览与系统输入偏好，共享和启动配置保持原样。
- 属性用例：`app/dsh-desktop-next/tests/profiles.spec.ts`
- 撤回后失败：RC.4 原始配置在新 Profile 和仅设置预览时错误挂载 `cuaEnabled`，载入回调从预期的 0 次变为 1 次。旧选择和显式关闭两项通过。
- 恢复后通过：仅将 `dsh-cua` 的 `enabled` 默认值改为 `false`。在 `app/` 运行 `corepack yarn workspace dsh-desktop-next vitest run tests/profiles.spec.ts -t "mounts the real Computer Use"`，4 项全部通过，另有 99 项未匹配此筛选。
- 覆盖边界：实际 DSH Loader 载入内置设置入口，不启动原生设备驱动。系统权限和真实设备操作不属于这组用例。

### 插件详情在窄屏中被裁切

- 输入范围：同一中间栏依次显示聊天、插件管理器中的内置电脑操作详情、再返回聊天。390px 视口扣除 52px 导航轨，可用宽度为 338px。
- 性质：插件管理器按可用空间收缩，开关完整可见且可点击，调整大小不改变选择。退出插件页后聊天栏恢复 360px 下限。
- 属性用例：`plugins/plugins/omnimux/src/client/composer-compact-modules.test.js`
- 撤回后失败：运行未修复版本的样式用例，插件页最小宽度期望 0px，实际 360px。在 390px 桌面渲染视口，面板右边缘为 412px，开关右边缘为 392px。外层网格裁切了内容，根元素的滚动宽度没有增加。
- 恢复后通过：在 Hub 中使用网络隔离预载运行 composer-compact-modules 和 composer-compact 两个测试文件，32 项通过。最小宽度依次为 360px、0px、360px。桌面 390px 亮暗主题下，面板右边缘均为 390px，详情与开关右边缘均为 370px，开关仍为关闭。
- 兄弟路径：目录、独立驱动、内置电脑操作及其他插件详情共用插件面板。群聊已有单独的窄屏规则，聊天拖拽的最小宽度不变。

### 桌面验收仍依赖旧的插件和设置名称

- 输入范围：桌面「更多」下的插件目录、社区市场、远程控制、电脑操作、设置与恢复页，包括同一页面上两个电脑操作入口。
- 性质：以当前真实名称和所在区域区分控件。两张卡片占用相同横向范围，操作区按右边缘对齐，允许按钮按文案使用不同宽度。
- 属性用例：`app/dsh-desktop-next/e2e/golden/03-nav-rail-fullscreen-and-drag.spec.ts`
- 撤回后失败：原脚本等不到旧社区市场说明和恢复页的「插件管理」。远控按钮文字变长后，两组操作左缘分别为 1094px 和 1118px。旧导航用例等待带 Next 后缀的标题超时。
- 恢复后通过：窗口控件冒烟覆盖市场切换、失败回退、卡片几何、电脑操作详情、权限及恢复页面。双语名称按当前桌面控件核对，权限 IPC 使用隔离夹具。导航用例从桌面插件卡片进入独立驱动详情，再从内置项进入官方详情，在 390px 下校验开关可见、可命中且默认关闭。
- 兄弟路径：`app/dsh-desktop-next/scripts/verify-window-controls.mjs` 同时核对主界面、恢复页面和浏览器回退入口。初次授权与实际设备操作不在该测试的覆盖范围内。

### 冷启动时引导页尚未挂载

- 输入范围：初次加载、Host 异常退出后从恢复页重启、经设备码登录后访问插件设置。
- 性质：独立等待引导插件挂载，再执行原有的登录、跳过和 Host 状态断言。
- 原回归：`app/dsh-desktop-next/e2e/golden/host-crash-recovery.spec.ts`
- 覆盖边界：实际插件装载速度受并发构建影响，静态页面不能重放进程重启。冷启动仍显示插件加载画面时，跳过和登录操作分别超时。等待挂载后，两条 Electron 用例通过，重启后核对相同 Profile、新 Host 进程与原进程退出。

## 旧标准变更

- `app/dsh-desktop-next/tests/upstream-family/official-computer-use-row.spec.ts` :: `*`

旧测试针对在「电脑操作」详情页嵌入的可选包安装行。RC.2 由 Web 提供内置项，旧行和安装操作均已移除。平台和助手程序可用性继续由 `official-computer-use.spec.ts` 检查。`plugin-detail-navigation.spec.ts` 验证内置入口只有一个、能够进入和返回，且查看不会触发启用。旧包选择、显式关闭及无效配置由 `profiles.spec.ts` 覆盖。

- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `M5 navigate preserves session rotation and BotInspector reveal when archiveSession unmounts from -> undefined, while blocking hijack of another mounted session`

把初始化和插槽断言提取到共享夹具，供冷启动导航测试使用。原有会话轮换、打开详情和不劫持另一会话的业务断言均保留。

- `plugins/plugins/omnimux-bots/src/host/index.test.js` :: `the Host entry rejects a same-version DSH build with a different Session append implementation`
- `plugins/plugins/omnimux-bots/src/host/privacy.test.js` :: `DSH 0.3.0-alpha.1 non-never approval policy guard rejects never presets and forces ask on real ApprovalService`

将同版异提交夹具的版本及预期报错更新到 RC.4 和对应提交。错误提交仍被拒绝，不得打开存储或注册派发入口。审批用例名称和宿主夹具同步到 RC.4，仍用真实 ApprovalService 断言拒绝 never 预设并强制 ask。

- `scripts/verify-docs-dsh-version.test.mjs` :: `fails when any active public document drifts to a stale DSH version`
- `scripts/verify-docs-dsh-version.test.mjs` :: `passes against the current repository active public documentation`

预期版本使用当前 DSH RC.4 pin。历史段落可能先于现行声明出现，改为精确替换每个目标的现行声明。先验证匹配版本，再断言每一处漂移都报告对应路径、错误版本和期望版本。

- `app/scripts/omnimux-volatile-and-catalog-compat.test.mjs` :: `mountHubHttp serves Codex composer models through real DSH 0.3.0-alpha.1 ModelController without sessionController.modelCatalog`
- `plugins/plugins/omnimux/src/host/http-composer-catalog.test.js` :: `host/http composer catalog resolution on DSH 0.3.0-alpha.1`

两处名称改为测试实际安装的 DSH。原用例、执行入口和断言均保留。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：dependency
- 决策边界：桌面与插件同步到同一份 0.3.0-rc.4 发行源码。保留已有电脑操作选择、未选默认关闭、权限审批、工具可用范围和正式发布边界。逐项校验归档、补丁、安装树与桌面重启。

### 对标 1：DeepSeek Harness

- 来源：deepseek-ai/deepseek-harness
- 固定版本：22a53e17f6b4c38096bfa655da76c46f2f9887b3
- 证据引用：[migrateCuaBundle](https://github.com/deepseek-ai/deepseek-harness/blob/22a53e17f6b4c38096bfa655da76c46f2f9887b3/packages/boot/app-boot/src/migrate-cua.ts) 与 [Config](https://github.com/deepseek-ai/deepseek-harness/blob/22a53e17f6b4c38096bfa655da76c46f2f9887b3/packages/computer-use/cua/src/index.ts#L636-L641)
- 证据等级：source-read
- 许可证核验：MIT，许可及来源见根目录 NOTICE 和桌面第三方通知。
- 借鉴点：使用 Web 内置设置及原生 Loader。复用上游首次使用提示、平台判断和权限确认。
- 不采用及原因：RC.3 起缺省启用会改变旧版未选择用户的工具集。桌面须保持原选择。
- 反面样本或已知限制：单看末尾配置行无法区分明确关闭和只设预览的覆盖层。YAML 别名也不能直接当作字面映射写回。

### 对标 2：Yarn Berry

- 来源：yarnpkg/berry
- 固定版本：195744d1cae6ff97a12374f0d8c1694f6b7ef8a5
- 证据引用：[PatchFetcher.applyPatchFile](https://github.com/yarnpkg/berry/blob/195744d1cae6ff97a12374f0d8c1694f6b7ef8a5/packages/plugin-patch/sources/PatchFetcher.ts#L85)
- 证据等级：source-read
- 许可证核验：BSD-2-Clause，仅使用既有工具链，未复制代码。
- 借鉴点：将兼容差异放在包级补丁，在安装时针对固定归档重放，验证安装后的实际入口。
- 不采用及原因：仅凭补丁文本可应用无法验证上游结构和语义。须以真实宿主包和桌面交互复验。
- 反面样本或已知限制：构建生成的文件名、类名和压缩代码可因版本变更而改变，旧补丁不能直接改名后认定生效。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 直接采用新的内置默认值 | 无额外维护 | 改变旧用户选择 | 新建和只设置预览的 Profile 会启用电脑操作 | 放弃 |
| 同步上游并保持桌面的缺省值和迁移规则 | 保留既有设置并共享官方审批实现 | 每次升级核对包级差异 | 在首次启动、显式关闭、切换和重启时验证实际生效值 | 采用 |

### 证伪条件与最小验证

- 推翻条件：未选择的用户自动启用、显式关闭失效、全局文件被改写、工具在错误的会话模式出现，或 Host 不能正常恢复时停止合并。
- 最小实验：对照真实运行时加载空配置、已有选择和分层预览配置，验证启用位及重读结果。使用隔离桌面和脚本网关验证会话、工具及恢复流程。
- 原创与许可证声明：客户端适配为本项目实现。上游运行时来源和许可记录在 NOTICE 与 app/dsh-desktop-next/THIRD_PARTY_NOTICES.md。
