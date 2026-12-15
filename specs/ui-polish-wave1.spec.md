# 规格：Wave 1 桌面壳、社区市场、UI 组件库与 Hub 核心界面精简及 SaaS 术语统一 (Issue #999)

## 背景与目标

基于全仓只读界面与文案审计，本波次聚焦桌面核心入口与共享组件层（`app/dsh-desktop-next`、`app/dsh-community-market`、`plugins/packages/dsh-ui-kit`、`plugins/plugins/omnimux`），在严格遵循现有 `--dsw-alias-*` 语义 Token 与 `dsh-ui-kit` 规范的前提下，系统清理以下问题：
1. **品牌标识污染（P0）**：桌面原生菜单、退出/重启/更新弹窗、首次引导、系统设置、恢复助手及社区市场中仍残留 `DSH NEXT`、`DSH Desktop`、`DSH 终端`、`DeepSeek Harness`、`DeepSeek` 与 `(Next)` 内部代号，须统一收敛为 `OmniMux`。
2. **中点 `·` 与冗余符号/角标（P0/P1）**：移除 `dsh-community-market` 来源标签与 `sandbox-launch` 对话框的 `·`/`•`；清除 `PluginCard` 重复来源角标、伪「安装」胶囊、工具栏纯数字角标、`InstalledView` 与 `<Switch>` 重复的启用角标、设置页选中态重复「已选择」徽标、组件统计数字条、媒体封面角标（`PickerCard`、`AttachmentCard`）、`< 2` 选项的假筛选栏与装饰圆环/紫色钻石图标。
3. **Show-Don't-Tell 冗报与死/错文案修复**：移除引用插入后已在附件栏高亮相对应卡片时的多余成功 Toast；移除插件开关即时生效时的多余 Toast；修正桌面引导第 6 步指向不存在按钮「启动或重试」的文案缺陷（对齐真实按钮「退出并重启」）；移除市场头部内部缓存遥测条与重复副标题；修正 `ProductCreateLinkModal` 按钮双 spinner 缺陷并移除 9 个伪平台字母圆圈装饰。
4. **SaaS 科技化术语与浅暗双主题打磨**：统一英美拼写与 Sentence case 大小写；将 `执行中枢`/`宿主`/`链路`/`加入卡槽`/`新建会话`/`世代`/`这一行没有运行` 收敛为面向用户的标准 SaaS 表达；补齐导航栏与选择器的中英文一致性；修复 `dockStyles.ts` 与 `Divider.module.css` 在浅色主题下破坏对比度的硬编码 `#ffffff`/紫色/裸色。

### 明确范围（In Scope）
- `app/dsh-desktop-next/src/**` 及对应 `app/dsh-desktop-next/tests/**`
- `app/dsh-community-market/src/client/**` 及对应 `app/dsh-community-market/tests/**`
- `plugins/packages/dsh-ui-kit/src/**` 及 `README.md`
- `plugins/plugins/omnimux/src/client/**` 及受影响单元/端到端测试

### 明确例外（Waived / Out of Scope）
- `plugins/plugins/omnimux/src/client/LoginGate.jsx` 及 `LoginGate.test.js` 中锁定的 `LOCKED_ZH` 文案与视图契约保持原样。
- `plugins/plugins/omnimux/src/client/locales.js` 中带「名称逐字，不得改写」注释的 `一键创作带货视频` 及对应快捷指令保持原样。
- `app/deepseek-harness/` 子模块与 `dsh-desktop-next` 产品身份/路径兼容逻辑保持只读/兼容。

## 既有先例与设计对齐
- `app/dsh-desktop-next/src/product-identity.ts` 已确立 `OmniMux` 为唯一面向用户的产品名称。
- `plugins/docs/contracts/ui-copy-naming.md` 与 `plugins/packages/dsh-ui-kit/README.md` 定义了 4 字节律、去 `A与B`、去 `管理/中心/列表` 填充词、零中点 `·` 与 `--dsw-alias-*` 单一 Token 真源。

## 假设
- 清理桌面壳与社区市场中的上游 `DSH NEXT` / `DSH Desktop` / `(Next)` 残留不会破坏 macOS/Windows 打包标识、本地迁移路径或内部 IPC 协议，因为上述品牌文本仅用于面向用户的展示标签与弹窗文案。
- 收敛 `dsh-ui-kit`、`omnimux`、`dsh-community-market` 与 `dsh-desktop-next` 中的冗余副标题、封面角标、`StatBar` 嵌框与 `Show-Don't-Tell` 提示后，用户仍可直接从控件状态、选中边界与内容预览完成全部核心操作，同时浅色主题文本与边框对比度将由原生 `--dsw-alias-*` Token 保证。

## 证伪方式
- 若在 `app/` 运行 `corepack yarn check`、在 `plugins/` 运行 `build:all`、`test:ui`、`lint:i18n`、`verify:dsw-tokens`、`guard:popover`、`verify:stages`、`verify:anti-slop`、`workspace-check` 与受影响插件/端到端测试时出现任何类型错误、Token 未定义、布局溢出或品牌/本地化回归失败，即证伪上述假设。
- 在桌面与 390px 窄屏、浅色与深色双主题下运行 HTML 对比演示门禁（`ui-gate.mjs`）及插件端到端真实浏览器测试并查验截图，若出现对比度不足、控件遮挡或状态缺失，即证伪简化不影响核心任务完成的假设。

## 旧标准变更

以下既有测试仅因 Wave 1 界面精简、去中点/去内部术语、品牌收敛与设计系统 Token 迁移导致预期展示文案或旧视觉节点选择器变化而同步调整断言，原有功能路径与行为校验均完整保留并转为断言新期望输出：

- `app/dsh-desktop-next/tests/shared/recovery-native-ui.spec.ts` :: `orders Quick recovery guidance and adds data management before diagnostics`
  原断言匹配带旧内部标签及 `(Next)` 文案顺序的恢复引导文本；理由：`recovery-copy.ts` 与 `recovery/App.tsx` 按本规格移除内部工程术语与上游代号；新期望验证清理后的有序引导与数据入口文案。
- `app/dsh-desktop-next/tests/shared/recovery-native-ui.spec.ts` :: `places the optional contact action before Terminal without attaching logs`
  原断言匹配更新前的联系人操作按钮文案；理由：恢复界面按 SaaS 文案规范重写操作标签；新期望验证同一前置位置顺序及无日志附加行为。
- `app/dsh-desktop-next/tests/shared/recovery-native-ui.spec.ts` :: `renders a labelled pill opposite each platform native-control group`
  原断言匹配 `(Host)` 平台标签前缀；理由：`Recovery App` 移除内部代号与多余括号后缀；新期望验证平台原生控件组对应清晰标签呈现。
- `plugins/packages/dsh-ui-kit/src/stage/Stage.test.js` :: `createWorkbenchSidebarEntry mounts entry with extraDatasetKeys, titleAttr and workbench activation`
  原断言检查导航条目标题 `'技能/专家'`；理由：Wave 1 统一去除导航标题斜杠并命名规范化为 `'技能专家'`；新期望断言 `'技能专家'` 完整挂载与 workbench 激活行为。
- `plugins/plugins/omnimux/src/client/NativeRuntimeSetup.behavior.test.mjs` :: `Route 1: allows selecting uninstalled Codex and drives browser OAuth + manual code submit`
  原断言点击裸动词 `'提交'`；理由：`runtime.oauthManualSubmit` 遵循禁止裸确认/提交原则改为 `'验证授权'`；新期望断言点击 `'验证授权'` 并验证同一 OAuth submit 请求。
- `plugins/plugins/omnimux/src/client/agent-presets-i18n.test.js` :: `AGENT_PRESETS_I18N exports accurate specification texts for zh and en`
  原断言期待无空格 `'创建Agent'`；理由：补齐中英文空格规范为 `'创建 Agent'`；新期望校验 `'创建 Agent'`。
- `plugins/plugins/omnimux/src/client/agent-presets-i18n.test.js` :: `getPresetFallbackCopy returns localized fallback copy for all presets`
  原断言期待 `'创建Agent'` 与 `'TikTok运营专家团'`；理由：统一中英混排空格规范为 `'创建 Agent'` 与 `'TikTok 运营专家团'`；新期望校验对应规范名称与描述。
- `plugins/plugins/omnimux/src/client/agent-presets-i18n.test.js` :: `installAgentPresetsI18n intercepts late register calls and applies patch immediately`
  原断言期待 `'创建Agent'`；理由：统一中英混排空格规范为 `'创建 Agent'`；新期望校验 `'创建 Agent'`。
- `plugins/plugins/omnimux/src/client/agent-presets-i18n.test.js` :: `patchAgentPresetsLocaleDicts handles region variants like zh-CN and en-US`
  原断言期待 `'创建Agent'`；理由：统一中英混排空格规范为 `'创建 Agent'`；新期望校验 `'创建 Agent'`。
- `plugins/plugins/omnimux/src/client/agent-presets-i18n.test.js` :: `patchAgentPresetsLocaleDicts immediately patches existing zh and en dictionaries`
  原断言期待 `'创建Agent'`；理由：统一中英混排空格规范为 `'创建 Agent'`；新期望校验 `'创建 Agent'`。
- `plugins/plugins/omnimux/src/client/attachments/VideoLinkPopover.test.js` :: `VideoLinkPopover renders a body portal with video/product copy and disables empty input`
  原断言检查输入弹窗中非报错解释副文案 `'添加参考视频，用于拆解或复刻。'` 与 `'添加商品页面，用于介绍产品或制作带货视频。'`；理由：Wave 1 删除非错误场景的冗余引导副文案以保持弹窗简洁；新期望反向断言两段解释文案不再渲染且仅错误时展示 `role="alert"`。
- `plugins/plugins/omnimux/src/client/attachments/native-attachment-card.test.js` :: `renders a <video> thumbnail with #t=0.001 and duration badge for video stream URLs`
  原断言检查视频封面悬浮角标 `.omx-att-card__duration-badge`；理由：依媒体封面去贴纸规范移除 `AttachmentCard`/`NativeAttachmentCard` 封面角标；新期望校验无封面角标同时保留视频帧预览与点击预览行为。
- `plugins/plugins/omnimux/src/client/attachments/promptSlotStyles.test.ts` :: `DOCK_STYLES: provides subtle black/white theme slot capsule styles and brand purple selection`
  原断言匹配硬编码 `rgba(121, 97, 242,`；理由：`dockStyles.ts` 迁移至宿主的 `--dsw-alias-brand-primary` 语义 Token 以修复浅色主题对比度；新期望断言使用 `var(--dsw-alias-brand-primary)`。
- `plugins/plugins/omnimux/src/client/components/product-picker/ProductPicker.test.js` :: `ProductPicker: supports custom product name fallback when search query is entered`
  原断言期待 `'使用自定义产品："便携小风扇"'`；理由：商品域全量统一用语「商品」替代「产品」；新期望校验 `'使用自定义商品："便携小风扇"'`。
- `plugins/plugins/omnimux/src/client/components/product-picker/ProductPicker.test.js` :: `ProductPicker: 列表首位创建产品 + 链接弹窗回流契约`
  原断言期待旧文案 `'创建产品'`、`'商品链接'`（`heroEm`）、`'分析链接'` 与 `'请输入合法的网页链接'`；理由：`ProductCreateLinkModal` 与 `picker-model.js` 简化弹窗标题结构并统一商品术语；新期望校验 `'新建商品'`、`'商品链接'`（`linkLabel`）、`'解析链接'` 与 `'请输入有效的网页链接'`。
- `plugins/plugins/omnimux/src/client/components/product-picker/ProductPicker.test.js` :: `createSafeT: fallbacks to DEFAULT_STRINGS when custom t returns raw key or empty`
  原断言期待 `'确认选择'`；理由：`productPicker.confirm` 依按钮去冗余与简洁原则收敛为 `'选择'`；新期望校验 `'选择'`。
- `plugins/plugins/omnimux/src/client/composer-quick-shortcuts/isTikTokAgentPreset.test.js` :: `白名单严格包含 12 种默认及历史兼容别名定义`
  原用例名称与断言限定 12 个旧别名；理由：新增带空格标准名 `'TikTok 运营专家团'` 与历史 `'TikTok运营专家团'` 并存兼容；新用例重命名为 13 种兼容别名并校验完整白名单。
- `plugins/plugins/omnimux/src/client/nav-rail.test.js` :: `固定栏与探索/固定快捷入口点击已注册条目时强制注入 focus=gui，覆盖 createWorkbenchSidebarStore 默认缺省`
  原断言匹配标题 `'技能/专家'`；理由：一级导航名统一改为 `'技能专家'`；新期望断言 `'技能专家'` 与 `focus: 'gui'` 注入契约。
- `plugins/plugins/omnimux/src/client/omni-agent-presets.e2e.test.js` :: `E2E: omni-agent, marketing-agent, drama-agent 预设头像与本地化文案`
  原断言匹配 `'TikTok运营专家团'`；理由：预设展示名补齐中英空格为 `'TikTok 运营专家团'`；新期望断言 `'TikTok 运营专家团'`。
- `plugins/plugins/omnimux/src/client/sidebar-rc5-layout.e2e.test.js` :: `展开态 280px：顶距 12px、更多左右齐边与图标对齐、灵感社区到更多 2px 且外层 panelEntry 隐藏`
  原断言测试夹具使用 `'技能/专家'` 标签；理由：同步导航常量 `'技能专家'`；新期望断言相同像素间距且使用 `'技能专家'`。
- `plugins/plugins/omnimux/src/client/sidebar-toggle-topbar.test.js` :: `injects new-session when collapsed and removes when expanded`
  原断言检验注入按钮的 `aria-label` 为 `'新建会话'`；理由：Wave 1 按 SaaS 终端用语统一为 `'新建对话'`；新期望检验注入按钮 `aria-label` 为 `'新建对话'`（原生宿主夹具断言仍保留不变）。
- `plugins/plugins/omnimux/src/client/ux-overhaul-hub.test.js` :: `H-15: ClipContextChip omits revision/project IDs and middle dot separators`
  原断言检验已冗余的 `'已锁定'` 角标文案；理由：Wave 1 删除 `ClipContextChip` 上多余的静态状态角标，保留锁定按钮本身状态；新期望校验 `'已锁定'` 角标不再渲染且零中点分隔。
- `plugins/plugins/omnimux/src/client/welcome-greeting.test.js` :: `createWelcomeHeaderElement creates well-formed header element`
  原断言校验 `.omnimux-welcome-subtitle` 包含营销副标题；理由：首页按去副标题规范移除营销宣传语；新期望断言 `.omnimux-welcome-subtitle` 不存在而主问候标题保持完整。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `resolveWorkbenchTabTitle prefers opts, then getTab, then human fallback (#345)`
  原断言校验标题兜底为 `'技能/专家'`；理由：`workbench/focus-store.js` 同步更名为 `'技能专家'`；新期望校验 `'技能专家'`。
- `plugins/plugins/omnimux/src/client/workbench/non-session-open.test.js` :: `同会话干净首页（右栏关闭）点击「技能/专家」仍等待异步挂载的全屏按钮并稳定进入全屏`
  原用例标题与断言使用 `'技能/专家'`；理由：导航栏更名为 `'技能专家'`，用例名同步更新；新期望完整验证异步挂载全屏入口行为。
- `plugins/plugins/omnimux/tests/e2e/session-compact-welcome.spec.js` :: `e2e: session compact welcome header mounts on split mode and unmounts on exit`
  原断言检查 `.omnimux-welcome-subtitle` 营销副标题存在；理由：首页分屏紧凑问候头移除营销副标题；新期望断言 `.omnimux-welcome-subtitle` 节点不存在并保留主问候渲染。

## 回归验证

### 更多菜单英文契约标签对齐

- 输入范围：语言标识覆盖 `'en'`、`'en-US'`、`'en-GB'`、`'EN'`、`'zh-CN'`、`'zh'` 与空串，菜单条目覆盖 `image-generation`（图像生成）、`clip`（视频剪辑）、`device`（移动设备）与未知自定义条目。
- 性质：任意 `en` 前缀语言下，官方「更多」菜单注册项将 `image-generation` 与 `clip` 分别映射为 `'Image Generation'` 与 `'Video Editing'` 并满足桌面 Golden E2E 契约正则；非英文语言保持真源中文文案。
- 属性用例：`plugins/plugins/omnimux/src/client/explore-more-menu.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux/src/client/explore-more-menu.test.js plugins/plugins/omnimux/src/client/nav-rail.test.js`，`localizeMoreLabel 属性测试` 在 `lang='en'` 反例上返回 `ERR_ASSERTION`（`actual: 'Image studio'` vs `expected: 'Image Generation'`），退出码 1。
- 恢复后通过：同一命令在全部 60 条相关断言下全部通过，退出码 0。

### 导航轨兜底更多菜单英文契约标签对齐

- 输入范围：宿主不提供官方锚点时，导航轨宿主文档 `lang` 覆盖 `'en'`、`'en-US'`、`'en-GB'`、`'zh-CN'`。
- 性质：点击导航轨「更多」按钮展开兜底菜单时，`en` 前缀语言下「图像生成」与「视频剪辑」按钮文本严格等于 `'Image Generation'` 与 `'Video Editing'` 并匹配桌面 Golden E2E 选择器。
- 属性用例：`plugins/plugins/omnimux/src/client/nav-rail.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux/src/client/explore-more-menu.test.js plugins/plugins/omnimux/src/client/nav-rail.test.js`，`en 语言下兜底更多菜单与固定快捷项保持 Golden E2E 英文契约标签` 在 `["en"]` 反例上失败（实际输出 `'Image studio, , Video clip, , DevicesAlpha'`），退出码 1。
- 恢复后通过：同一命令下该属性用例（16 runs）及全部 60 项测试全部通过，退出码 0。
