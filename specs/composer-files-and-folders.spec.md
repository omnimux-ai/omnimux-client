# Composer「文件和文件夹」选择与卡片规格

关联工单：`#1490`

将输入框「+」菜单首项从「上传媒体或文件」调整为「文件和文件夹」（英文 `Files and folders`），在 macOS 主窗口支持同一个系统选择窗同时选取多个文件与文件夹，在 Windows / Linux / 旧版桌面壳中通过实底二选一浮层分别选择文件或文件夹，并在附件托盘、已发消息气泡轨、拖拽拖入与提交上下文中完整支持文件夹卡片和 `@path/` 引用，同时保留光栅图片缩略图与原生上传体验不回退。

## 假设

- macOS 下 Electron `dialog.showOpenDialog` 支持同时传入 `openFile`、`openDirectory` 与 `multiSelections`；Windows 与 Linux 同时传入两者会退化为纯文件夹选择器，因此在非 macOS 平台上显式返回 `picker-unsupported` 并由客户端拆成「选择文件」和「选择文件夹」分别触发单语义弹窗。
- 桌面端与纯 Web 宿主均通过已有授权链路把选中的本地文件路径登记为一次性、有容量上限与 TTL 的授权集合，客户端仅对经选择器授权的常规光栅图片调用 `/omnimux/composer/attachments/read-selected` 读回二进制交给 DSH 原生图片上传，其余文件与文件夹只保存元数据与路径引用，避免把任意本地路径暴露给 HTTP 读取接口。
- 文件夹在 OmniMux 附件托盘和已发送气泡轨中以独立 `kind: 'folder'` 卡片呈现，提交给模型的上下文按 DSH 既有语法输出 `@path/`（含空格时使用 `@"path/"`），不污染用户输入正文。

## 证伪方式

- 单元与集成测试验证：① macOS `kind: 'file-or-directory'` 返回按 `file` / `directory` 归类的 `entries`，带 `extensions` 被拒，Windows / Linux 返回 `picker-unsupported`；② `read-selected` 对未经选择器授权的路径返回 `403`，对符号链接、敏感路径、超 20 MB 与 SVG 伪装 `.png` 全部拒绝，合法授权 PNG 返回正确魔数 MIME 与安全响应头且二次重放被拒；③ 客户端在 macOS 混合选、非 macOS / 旧版壳二选一浮层、纯 Web `/pick` 降级、重复 / 超限 / 取消静默无 Toast 与 `AttachmentCard` / `prompt-assembly` / `userMessageAttachmentsEnhancer` 文件夹卡片及 `@path/` 输出上全部通过。
- 在隔离真实浏览器中切换亮 / 暗双主题与窄屏（390px），核验「+」菜单首项文案与图标、二选一浮层实底防透底、文件夹卡片省略截断与悬停移除按钮几何命中、已发消息气泡上方文件夹微卡片；并运行 `corepack pnpm --dir plugins run verify:decision-research`、`audit:specs`、`verify:dsw-tokens`、`guard:popover` 与 `prepush:check`。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：在不破坏 `dshDesktop.filePicker` v1 既有 `'file'` / `'directory'` 消费者契约与不改动 `app/deepseek-harness` 子模块的前提下，将输入框「+」添加入口扩展为「文件和文件夹」，覆盖桌面协议、Host 安全回退读取接口、托盘与气泡文件夹卡片、拖拽目录以及 `@path/` 上下文注入；验收指标为所有单测/安全回归/UI 门禁通过且无双弹窗、无 Windows 退化为纯目录选择器、无未授权任意文件读取漏洞。

### 对标 1：Electron `dialog.showOpenDialog`

- 来源：electron/electron
- 固定版本：v44.11.5（本仓 `app/dsh-desktop-next/package.json` 固定版本；官方文档 https://www.electronjs.org/docs/latest/api/dialog#dialogshowopendialogwindow-options ）
- 证据引用：`app/dsh-desktop-next/src/native-file-picker.ts` 中 `parseOpenDialogOptions` 与 `createNativeFilePicker`，以及 Electron 官方 `dialog.showOpenDialog` 文档关于 `properties: ['openFile', 'openDirectory']` 在 Windows/Linux 下的行为说明
- 证据等级：official-doc
- 许可证核验：MIT（仅消费 Electron 公开 API 契约，未复制任何第三方源码或资产）
- 借鉴点：在 macOS 上直接利用原生 `NSOpenPanel` 的 `['openFile', 'openDirectory', 'multiSelections']` 提供单弹窗混合选择，并在返回后立即由主进程异步归类每项为 `'file'` 或 `'directory'`，保持与窗口归属和用户手势同步。
- 不采用及原因：不在 Windows/Linux 上传入 `['openFile', 'openDirectory']`，因为 Electron 在这两个平台上无法同时选文件与文件夹，会静默退化为只能选文件夹；本仓改为在非 macOS 显式返回 `picker-unsupported` 并由客户端提供「选择文件」/「选择文件夹」双选项浮层。
- 反面样本或已知限制：Linux 桌面门户（XDG Desktop Portal）后端版本较旧时可能忽略 `defaultPath`，且 Windows/Linux 的原生打开弹窗在底层操作系统 API 上仍不支持混合选择文件与目录。

### 对标 2：DeepSeek Harness `ui-conversation` / `ui-attachment`

- 来源：app/deepseek-harness（仓内只读子模块）
- 固定版本：a27af8b2726eccfcbdbffc1c79b5100248bb81bc
- 证据引用：`app/deepseek-harness/packages/client/ui-conversation/src/client/apply.ts`（`addFiles` 分支与 `bridge?.pathFor(file)`）、`app/deepseek-harness/packages/client/ui-attachment/src/client/drop-events.ts`（`droppedDirectories` 遍历 `webkitGetAsEntry()?.isDirectory`）与 `app/deepseek-harness/packages/client/ui-reference/src/client/user-text-rules.ts`（尾部斜杠目录引用语法）
- 证据等级：source-read
- 许可证核验：随本仓只读子模块固定引用，仅复用既有协议与公开插槽，未复制或修改子模块源码
- 借鉴点：沿用 `webkitGetAsEntry()?.isDirectory === true` 识别拖入文件夹（规避空 `File` 误判），沿用 `__DSH_HOST_PATHS__.pathFor(file)` 读取桌面端真实路径，并对齐 `@path/`（含空格时 `@"path/"`）的文件夹引用语法；在纯浏览器无宿主路径桥时仍把目录透传给 DSH 显示桌面端专属提示。
- 不采用及原因：不采用 DSH 原生将文件夹直接打散为输入框正文内联 `@path/` 文本 token 的呈现形态，因为产品要求在附件托盘和消息气泡上方展示独立、可移除、带文件夹图标和「文件夹」副标题的视觉卡片，且保持正文干净。
- 反面样本或已知限制：DSH `ui-conversation` 的 `input.file` 仅绑定单个 `<input type="file">`，无法在原生弹窗内同时选择文件与文件夹；同时其 `droppedDirectories` 在无 `webkitGetAsEntry` 能力时只能返回空集。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅改菜单文案并继续调用 `<input type="file">`） | 改动面极小，不涉及桌面 IPC 与附件卡片类型 | 无法在弹窗中选择文件夹；`<input type="file">` 与 `webkitdirectory` 互斥，拖入文件夹仍会被忽略或误传为空文件，无法满足用户核心需求 | 用户点击「文件和文件夹」后根本无法选中任何文件夹，或拖入目录时丢失目录卡片与 `@path/` 引用 | 放弃 |
| 方案 B（推荐方案：扩展 `filePicker` `file-or-directory` + 授权 `read-selected` + 托盘与气泡文件夹卡片 + 拖拽目录 + 跨平台回退） | macOS 单窗混选、Windows/Linux 不退化、图片保持原生上传与 44×44 缩略图、文件夹在托盘/气泡/上下文全链路一致，且零任意文件读取风险 | 跨 `app/` 与 `plugins/` 联动改动，需同步扩展协议、架构文档、单测与安全回归 | 旧版未升级桌面壳返回 `picker-invalid-request`（已通过客户端自动降级为二选一浮层覆盖）；非 macOS 浏览器无 Host 弹窗时回退 `<input type="file">` | 采用 |

### 证伪条件与最小验证

- 推翻条件：若真实隔离运行中 DSH `ui-commands` 点击回调丢失 `navigator.userActivation.isActive` 导致 `dshDesktop.filePicker.open` 恒返回 `picker-gesture-required`，或 `add-file` 仍出现双弹窗，或 `read-selected` 存在任何未授权/软链/SVG 绕过路径，则推翻当前触发或读取实现并回退重设计。
- 最小实验：先在桌面协议与 Host 路由层完成 `native-file-picker.spec.ts`、`native-picker.test.js`、`composer-attachments.test.js`（含未授权 403、软链、敏感路径、SVG 伪装 PNG、超 20MB、二次消费拒绝），再在隔离浏览器中核验亮/暗双主题与窄屏交互。
- 原创与许可证声明：全部新增代码与样式均为本仓原创实现，严格遵循 `DESIGN.md`（v3.0）Token 规范，未复制任何第三方实现代码或视觉资产。

## 旧标准变更

- `plugins/plugins/omnimux/src/client/composer-commands-i18n.test.js` :: `enhanceCommandCandidates binds icons to every candidate`
  - 原断言：输入描述 `上传媒体或文件 / Add files`，断言中文名 `上传媒体或文件`。
  - 变更理由：按 `#1490` 将输入框「+」菜单首项统一调整为「文件和文件夹」（英文 `Files and folders`），同步支持文件与文件夹选择。
  - 新期望证据：改为 `文件和文件夹 / Files and folders` 并断言 `zhList[0].name === '文件和文件夹'`，图标绑定与数量断言保持不变。
- `plugins/plugins/omnimux/src/client/composer-commands-i18n.test.js` :: `resolveCommandDisplayName localizes command names on the left`
  - 原断言：断言 `resolveCommandDisplayName('add-file', zhLocale)` 返回 `上传媒体或文件`。
  - 变更理由：按 `#1490` 更新 `add-file` 中文显示名称。
  - 新期望证据：断言返回 `文件和文件夹`，其余三项与英文分支断言不变。
- `plugins/plugins/omnimux/src/client/composer-commands-i18n.test.js` :: `splitBilingualDescription splits slash copy`
  - 原断言：断言切分 `上传媒体或文件 / Add files` 得到 `上传媒体或文件` 和 `Add files`。
  - 变更理由：按 `#1490` 同步 `add-file` 双语样本。
  - 新期望证据：改为切分 `文件和文件夹 / Files and folders` 得到 `文件和文件夹` 和 `Files and folders`。
- `plugins/plugins/omnimux/src/client/composer-commands-i18n.test.js` :: `wrapCommandUi hooks candidates, dispatch, matchSpace, matchEnter and unwraps names`
  - 原断言：输入 `上传媒体或文件 / Add files`，断言 `res[0].name === '上传媒体或文件'`。
  - 变更理由：按 `#1490` 更新 `add-file` 本地化名称。
  - 新期望证据：输入 `文件和文件夹 / Files and folders` 并断言 `res[0].name === '文件和文件夹'`，`rawName` 与图标不变。
- `plugins/plugins/omnimux/src/client/composer-commands-i18n.test.js` :: `wrapCommandUi keeps the host receiver so dispatch resolves its own dotted services (#1432)`
  - 原断言：断言 `all.map((row) => row.name)` 为 `['上传媒体或文件', '从资产库选择']`。
  - 变更理由：按 `#1490` 更新 `add-file` 本地化名称。
  - 新期望证据：断言为 `['文件和文件夹', '从资产库选择']`，receiver 透传断言不变。
- `plugins/plugins/omnimux/src/client/composer-commands-i18n.test.js` :: `wrapCommandUi leaves compliant contributions and non-contract failures alone`
  - 原断言：断言 `rows.map((row) => row.name)` 为 `['上传媒体或文件', '从资产库选择']`。
  - 变更理由：按 `#1490` 更新 `add-file` 本地化名称。
  - 新期望证据：断言为 `['文件和文件夹', '从资产库选择']`，非契约错误透传断言不变。
- `plugins/plugins/omnimux/src/client/composer-commands-i18n.test.js` :: `wrapCommandUi normalizes contributions registered after the wrapper (composer + menu path)`
  - 原断言：断言 `rows.map((row) => row.name)` 为 `['上传媒体或文件', '从资产库选择']` 且 `rows[0].description === '从本地选择文件或图片'`。
  - 变更理由：按 `#1490` 更新 `add-file` 名称和描述文案。
  - 新期望证据：断言名称为 `['文件和文件夹', '从资产库选择']` 且描述为 `从本地选择文件或文件夹`。
- `plugins/plugins/omnimux/src/client/composer-commands-i18n.test.js` :: `wrapCommandUi repairs a contribution registered before the wrapper (load-order safety net)`
  - 原断言：断言 `rows.map((row) => row.name)` 为 `['上传媒体或文件', '从资产库选择']`。
  - 变更理由：按 `#1490` 更新 `add-file` 本地化名称。
  - 新期望证据：断言为 `['文件和文件夹', '从资产库选择']`，前置注册修复断言不变。
- `plugins/plugins/omnimux/src/client/composer-commands-simplification.e2e.test.js` :: `当宿主尚未重启缺少 add-file 时，前端自愈补齐上传媒体或文件`
  - 原断言：用例名含旧文案，断言自愈补齐后 `result[0].name === '上传媒体或文件'`。
  - 变更理由：按 `#1490` 更新前端自愈补齐项文案为 `文件和文件夹`。
  - 新期望证据：用例重命名为 `当宿主尚未重启缺少 add-file 时，前端自愈补齐文件和文件夹`，断言 `result[0].name === '文件和文件夹'` 且 `rawName === 'add-file'`。
- `plugins/plugins/omnimux/src/client/composer-commands-simplification.e2e.test.js` :: `指令菜单仅严格保留加号四项，全量过滤原生底层指令`
  - 原断言：输入 `上传媒体或文件 / Add files`，断言四项名称首项为 `上传媒体或文件`。
  - 变更理由：按 `#1490` 更新 `add-file` 显示名。
  - 新期望证据：输入 `文件和文件夹 / Files and folders`，断言四项名称为 `['文件和文件夹', '从资产库选择', '从商品库选择', '从灵感库选择']`。
- `plugins/plugins/omnimux/src/client/composer-commands-simplification.e2e.test.js` :: `点击「上传媒体或文件」菜单项能直接唤起输入框关联的原生文件选择器`
  - 原断言：用例名引用旧菜单项文案 `上传媒体或文件`。
  - 变更理由：按 `#1490` 更新菜单项名称为 `文件和文件夹`。
  - 新期望证据：用例重命名为 `点击「文件和文件夹」菜单项能直接唤起输入框关联的原生文件选择器`，点击唤起断言不变。
- `plugins/plugins/omnimux/src/client/composer-commands-simplification.e2e.test.js` :: `集成验证：installComposerAddCommands 同时注册上传媒体或文件与资产库两个动作并可调用`
  - 原断言：用例名引用旧动作文案 `上传媒体或文件`。
  - 变更理由：按 `#1490` 更新动作名称为 `文件和文件夹`。
  - 新期望证据：用例重命名为 `集成验证：installComposerAddCommands 同时注册文件和文件夹与资产库两个动作并可调用`，注册与调用断言不变。
- `plugins/plugins/omnimux/src/host/apply.test.js` :: `registers attachment entry commands only when the optional commands service is injected`
  - 原断言：断言 `add-file` 描述为 `上传媒体或文件 / Upload media or files`。
  - 变更理由：按 `#1490` 同步 Host 侧 `add-file` 注册描述为 `文件和文件夹 / Files and folders`。
  - 新期望证据：断言 `{ name: 'add-file', description: '文件和文件夹 / Files and folders' }`，其余三项断言不变（隔离 `DSH_HOME` 运行通过）。
- `plugins/plugins/omnimux/tests/e2e/composer-plus-inspiration-picker.e2e.test.mjs` :: `AC-1 加号菜单仅四项且中文文案对齐图 2`
  - 原断言：断言源码匹配 `name: '上传媒体或文件'`。
  - 变更理由：按 `#1490` 更新 `composer-commands-i18n.js` 中 `add-file` 中文名称。
  - 新期望证据：断言匹配 `name: '文件和文件夹'`，其余三项及 `rawName` 断言不变。
