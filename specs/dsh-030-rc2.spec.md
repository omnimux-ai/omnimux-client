# DSH 0.3.0-rc.2 compatibility

## 假设

[Upstream RC.2](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.2) replaces the standalone Computer Use bundle with a built-in setting and migrates older profiles. The [previous integration](dsh-030-alpha1.spec.md) selected an optional package. A profile rebuild must preserve that selection until the upstream migration consumes it. The desktop lacks an App Cast receiver.

## 验收标准

- Match the official commit, the runtime archives, dependency locks and both Bots release checks. Replay patches, check notices and verify the shared host packages. Keep the existing product tiers and release policy.
- Load the desktop with Better Sidebar and the local product plugins. Confirm the initial screen, sidebar switching and a completed tool call with a scripted gateway. Inspect the packaged runtime and profile migration separately.
- Open Plugins from More. Check the Next command and permission controls, then the built-in Computer Use switch. A fresh profile starts with the switch off. Retain the platform drivers while disabling App Cast. Do not grant OS permissions or operate the user's desktop through Computer Use.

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
- 性质：这四个字段存在时必须为布尔值。整个配置为空仍按旧默认值迁移。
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

### 配置锚点被首次手动开启覆盖

- 输入范围：当前 Profile 在电脑操作配置映射或预览字段定义 YAML 锚点，其他配置通过别名引用。全局仅设置预览。
- 性质：切换只改变当前 Profile 的启用位。引用原配置的其他行不继承开关。后续切换复用独立行。
- 属性用例：`app/dsh-desktop-next/tests/profiles.spec.ts`
- 撤回后失败：配置编辑器替换锚点所在节点，两种位置均报别名无法解析。
- 恢复后通过：手动开启和再次关闭后，原引用仍只有预览偏好，开关有独立的配置行。
- 兄弟路径：与无锚点的常规编辑、旧选择迁移和高层显式关闭一起验证。

## 旧标准变更

- `app/dsh-desktop-next/tests/upstream-family/official-computer-use-row.spec.ts` :: `*`

旧测试针对在 Next 详情页嵌入的可选包安装行。RC.2 由 Web 提供内置项，旧行和安装操作均已移除。平台和助手程序可用性继续由 `official-computer-use.spec.ts` 检查。`plugin-detail-navigation.spec.ts` 验证内置入口只有一个、能够进入和返回，且查看不会触发启用。旧包选择、显式关闭及无效配置由 `profiles.spec.ts` 覆盖。

- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `M5 navigate preserves session rotation and BotInspector reveal when archiveSession unmounts from -> undefined, while blocking hijack of another mounted session`

把初始化和插槽断言提取到共享夹具，供冷启动导航测试使用。原有会话轮换、打开详情和不劫持另一会话的业务断言均保留。

- `plugins/plugins/omnimux-bots/src/host/index.test.js` :: `the Host entry rejects a same-version DSH build with a different Session append implementation`
- `plugins/plugins/omnimux-bots/src/host/privacy.test.js` :: `DSH 0.3.0-alpha.1 non-never approval policy guard rejects never presets and forces ask on real ApprovalService`

将同版异提交夹具的版本及预期报错改为 RC.2 和对应提交。错误提交仍被拒绝，不得打开存储或注册派发入口。审批用例名称和宿主夹具同步到 RC.2，仍用真实 ApprovalService 断言拒绝 never 预设并强制 ask。

- `scripts/verify-docs-dsh-version.test.mjs` :: `fails when any active public document drifts to a stale DSH version`
- `scripts/verify-docs-dsh-version.test.mjs` :: `passes against the current repository active public documentation`

预期版本从 alpha.1 改为 RC.2。历史段落可能先于现行声明出现，改为精确替换每个目标的现行声明。先验证匹配版本，再断言每一处漂移都报告对应路径、错误版本和期望版本。
