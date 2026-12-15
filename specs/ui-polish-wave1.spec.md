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
