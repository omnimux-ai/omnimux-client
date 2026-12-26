# 桌面补丁登记（Desktop Patches）

本文件登记由 `scripts/desktop-patch-audit.mjs` 持续审计的 OmniMux 桌面壳本地补丁（`DP-xxx`）。`app/patches/` 中其余上游继承或专项补丁清单以 `app/package.json` 的 `resolutions` 与 [upstream-sync-log.md](../app/docs/contracts/upstream-sync-log.md) 为准。每次升级 dsh（`dsh-version.json` 的 commit 变化）或升级桌面壳后，先运行：

```bash
node scripts/desktop-patch-audit.mjs
```

审计脚本解析本文件并扫描源码里的 `desktop-patch:DP-xxx` 标记与登记的选择器。输出分类：

- `PASS`：补丁存在且 `verified_against` 与当前 `dsh-version.json` 一致。
- `MISSING`：登记的补丁文件或选择器/标记在源码里找不到（升级后被冲掉，需要补回）。
- `ORPHAN`：源码中有 `desktop-patch:DP-xxx` 标记，但本文件没有登记。
- `UPSTREAM_FIXED`：本表标记上游已修复——必须删除本地补丁，以官方实现为准。
- `REVIEW_REQUIRED`：`verified_against` 与当前 dsh commit 不一致，需人工复核。

退出码 0 表示全部 `PASS`；任何其他状态均非 0，可直接接入 CI。

## 登记表

| ID | 状态 | 问题 | 位置 | 标记/选择器 | 影响状态 | 上游是否已修复 | verified_against | 回归方式 | 删除条件 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| DP-001 | active | macOS 展开态侧栏 brand/logo 行上提到 52px 红绿灯条，避免顶部留白；全屏态改用 padding-left: 44px / margin-right: 0 避让 0.4.0-alpha.2 左移的折叠按钮 | app/dsh-desktop-next/src/client/styles.ts:13-40 | text:html[data-platform='darwin'] [class*='_topStrip']；text:[class*='_topStrip'] + [class*='_logoRow'] | expanded、fullscreen（macOS） | 不适用 | 22f5e5ba5fe4990824a6d5101e75d752763d9ac0 | cd app && corepack yarn workspace dsh-desktop-next verify:window-controls；四态截图 | 官方 AppFrame 自带 52px brand row 且 verify:window-controls 覆盖后删除 |
| DP-002 | active | Settings 左侧导航保持 40×164 并独立滚动 | app/dsh-desktop-next/src/client/styles.ts:42-59 | text:body [data-shortcut-modal='settings'] > nav；text:padding-right: calc(10px - var(--dsh-scrollbar-width, 5px)) | settings 弹窗 | 不适用 | 22f5e5ba5fe4990824a6d5101e75d752763d9ac0 | cd app && corepack yarn workspace dsh-desktop-next verify:window-controls；Settings 导航滚动截图 | 上游设置导航自带宽高/滚动实现后删除 |
| DP-004 | active | 隐藏根级 `[data-shell-leading]`，避免与桌面顶栏的同类入口重叠，保留 OmniMux 注入顶栏 toggle + 多入口新会话菜单并在 `html[data-fullscreen]` 取消红绿灯左偏移以对齐官方 clearance（`156px <= 160px` / `80px <= 84px`） | plugins/plugins/omnimux/src/client/sidebar-toggle-topbar.js | marker:desktop-patch:DP-004；text:export const SIDEBAR_TOGGLE_TOPBAR_ATTR = 'data-omnimux-sidebar-toggle-topbar'；text:export const TOPBAR_NEW_SESSION_ATTR = 'data-omnimux-topbar-new-session'；text:html[data-omnimux-sidebar-toggle-topbar] [data-shell-leading]；text:hasAttribute?.('data-fullscreen') | collapsed、hidden、fullscreen（980/1280/1800） | 否 | 22f5e5ba5fe4990824a6d5101e75d752763d9ac0 | node --test plugins/plugins/omnimux/src/client/sidebar-toggle-topbar.test.js；cd app && corepack yarn workspace dsh-desktop-next verify:window-controls；四态截图 | 官方 AppFrame 在 topbar 提供高于工作台/全屏右栏且支持 OmniMux 收起态多入口新会话菜单与分栏协调的稳定原生槽位后删除 |
| DP-005 | active | DSH 技能发现遇到单个技能文件或软链的 OS 权限错误时记警告并保留同目录可读项（#198）。根目录不可读、沙箱拒绝及其他 I/O 错误仍按上游失败处理 | app/patches/dsh-skill-filesystem@0.4.0-alpha.2.patch | marker:desktop-patch:DP-005；text:function isPermissionSkillPathError(error)；text:listDirForSkillDiscovery；text:ignored: permission denied: | dsh-desktop-next 技能发现（含 LocalFileSystem 与原生 Node 路径）。本地权限回退由同版 dsh-fs-local 与 dsh-util-file-operations 补丁提供 | 否 | 22f5e5ba5fe4990824a6d5101e75d752763d9ac0 | cd app && corepack yarn workspace dsh-desktop-next vitest run tests/skill-filesystem-permission.spec.ts | 上游原生支持单条目权限错误告警与 TCC 软链隔离，且移除所有三个相关补丁后回归通过 |
| DP-007 | active | 为 DSH 布局增加快照和右栏宽度控制。右栏首次打开的 45% 默认值不持久化，显式拖动或恢复的宽度可识别。中窄窗口三栏并排时保留右栏的最小可用宽度 | app/patches/dsh-client-ui-layout@0.4.0-alpha.2.patch | marker:desktop-patch:DP-007；text:getSnapshot()；text:setRightbar(px,viewport)；text:rightbarAuthored；text:exports.computeColumns=computeColumns | dsh-desktop-next 三栏工作台与右栏手柄同步 | 否 | 22f5e5ba5fe4990824a6d5101e75d752763d9ac0 | cd app && corepack yarn workspace dsh-desktop-next vitest run tests/ui-layout-contract.spec.ts | 上游原生提供布局快照、按实时视口调整宽度、三栏宽度限制以及显式宽度持久化，且撤掉该补丁后回归通过 |
| DP-008 | active | 保留已选电脑操作的旧配置和显式关闭，预览和系统输入表达式由 Loader 校验，拒绝通过链接写入其他配置 | app/patches/dsh-app-boot@0.4.0-alpha.2.patch | text:omnimuxLegacyCuaSelection；text:migrationFile(path)；text:computerUseConfigMap | 桌面首启与配置重读 | 否 | 22f5e5ba5fe4990824a6d5101e75d752763d9ac0 | cd app && corepack yarn workspace dsh-desktop-next vitest run tests/profiles.spec.ts | 上游在别名、分层覆盖和链接文件场景保留选择且不改全局文件，移除本地迁移后回归通过 |
| DP-009 | active | 首个会话目录就绪时，工作区自动恢复可能取消先前的 Bot 点击 | app/patches/dsh-client-ui-workspace@0.4.0-alpha.2.patch | text:openSessionAfterCatalogRefresh；text:catalogOpening | 首次点击、连续切换和工作区默认恢复 | 否 | 22f5e5ba5fe4990824a6d5101e75d752763d9ac0 | cd app && corepack yarn workspace dsh-desktop-next vitest run tests/workspace-cold-navigation.spec.ts | 上游允许明确选择优先于首次恢复，目标缺失仍可恢复，移除补丁并更新调用后回归通过 |
| DP-010 | active | 切换电脑操作仅保存本 Profile 的选择和原有偏好，避免复制共享预览设置 | app/patches/dsh-config-editor@0.4.0-alpha.2.patch | text:profileComputerUse(entry)；text:omnimuxProfileCuaSelection | 电脑操作的配置编辑与重读 | 否 | 22f5e5ba5fe4990824a6d5101e75d752763d9ac0 | cd app && corepack yarn workspace dsh-desktop-next vitest run tests/profiles.spec.ts | 上游按字段区分迁移选择与预览设置的归属，移除补丁后仍可关闭且不改全局文件 |
| DP-011 | active | 电脑操作默认关闭，未显式选用系统输入时禁止申请，保留显式选择和首次使用审批 | app/patches/dsh-cua@0.4.0-alpha.2.patch | text:enabled: Schema.boolean().default(false).volatile()；text:const DEFAULT_BLOCK_SYSTEM_INPUT = true | 电脑操作的初始注册与重读 | 否 | 22f5e5ba5fe4990824a6d5101e75d752763d9ac0 | cd app && corepack yarn workspace dsh-desktop-next vitest run tests/profiles.spec.ts | 上游默认关闭或为宿主提供等效开关，移除补丁后新用户和仅有预览偏好的用户均不自动启用 |
| DP-012 | active | Host 插件 teardown 后按 `cancelPendingHttpOnShutdown` 释放仍在途的 HTTP 请求，避免关停阶段挂起超时（#1115） | app/patches/dsh@0.4.0-alpha.2.patch | text:disposeProxy(options.cancelPendingHttpOnShutdown)；text:cancelPendingHttpOnShutdown?: boolean | dsh-desktop-next 关停与更新交接 | 否 | 22f5e5ba5fe4990824a6d5101e75d752763d9ac0 | cd app && corepack yarn workspace dsh-desktop-next vitest run tests/shared/system-proxy-egress.spec.ts tests/shared/packaged-windows-exit.spec.ts | 上游 `runProfile` 原生支持在 `fiber.dispose()` 后按选项中止在途 HTTP 请求且撤除补丁后上述回归通过 |
| DP-013 | active | 在代理与直连路径统一安装 `undici` 8 dispatcher，默认将 `connectTimeout` 与 `keepAliveTimeout` 提升至 30s 并支持可选覆盖，关停 `cancelPending=true` 时主动销毁连接释放挂起请求（#1115 / #1121） | app/patches/dsh-http-proxy@0.4.0-alpha.2.patch | text:DEFAULT_CONNECT_TIMEOUT_MS = 30_000；text:DEFAULT_KEEP_ALIVE_TIMEOUT_MS = 30_000；text:function dispatcherOptions(options = {})；text:cancelPending === true ? direct.destroy() : direct.close()；text:cancelPending === true ? agent.destroy() : agent.close() | dsh-desktop-next 代理与直连出站请求及关停释放 | 否 | 22f5e5ba5fe4990824a6d5101e75d752763d9ac0 | cd app && corepack yarn workspace dsh-desktop-next vitest run tests/shared/system-proxy-egress.spec.ts | 上游 `dsh-http-proxy` 原生配置 30s 建连与保活默认超时、直连路径装配及关停 `destroy()` 且撤除补丁后回归通过 |
| DP-014 | active | 外层脚本获批后，内部工具仍须各自遵循原有审批。远端脚本不能整体申请提权 | app/patches/dsh-tool-registry-ptc@0.4.0-alpha.2.patch | text:Each binding keeps its per-call escalation parameters and approval scope.；text:Remote-bound programs cannot request a program-wide sandbox escalation. | 脚本调用文件与命令工具 | 否 | 22f5e5ba5fe4990824a6d5101e75d752763d9ac0 | cd app && corepack yarn workspace dsh-desktop-next vitest run tests/upstream-family/ptc-tool-approval.spec.ts | 官方支持脚本与每次工具调用分别审批，并通过原有拒绝和撤销用例后移除 |

> 已退役记录：
> - `DP-003`（`plugins/plugins/omnimux/src/client/conversation-box.js` 的收起态 conversation header `padding-left: !important`）已随 `DSH 0.2.2-rc.5`（`9c2670d3bce5275e0d1610272958121af87787bb`）正式退役——上游 `AppFrame` 与 `ConversationRoot` 已原生发布并消费 `--dsh-frame-leading-clearance`（macOS 窗口态 `160px` / 全屏态 `84px`）。
> - `DP-006`（`app/patches/dsh-skill-filesystem@0.2.1-rc.3.patch`，隔离 `0.2.1-rc.3` 技能目录权限错误）已随旧版桌面壳 `app/dsh-plugin-desktop/` 与 `0.2.1-rc.3` 运行时物理移除而正式退役；`dsh-desktop-next`（当前 `0.4.0-alpha.2`）的等价修复继续由 `DP-005` 承担。

## 升级流程

1. 更新 dsh pin（`dsh-version.json` / `PROVENANCE.json`）后运行 `node scripts/desktop-patch-audit.mjs`，确认没有 `MISSING` / `ORPHAN` / `UPSTREAM_FIXED` / `REVIEW_REQUIRED`。
2. `REVIEW_REQUIRED`：逐条核对 `verified_against` 与新 commit 的差异；确认补丁仍必要后更新本表 `verified_against`。
3. `UPSTREAM_FIXED`：删除对应本地补丁与登记行，以官方实现为准；删除前必须跑对应回归。
4. 每次桌面发版前跑四态检查：expanded / collapsed / hidden / fullscreen × 窗口宽度 980 / 1280 / 1800；至少保留 header padding、titleCluster 与 topbar 两按钮 rect 不相交的截图与 DOM 数值。
5. 插件侧改动按根 `AGENTS.md` 验证：根 `corepack pnpm install --frozen-lockfile && corepack pnpm --dir plugins run build:all`；相关包 `pnpm --filter <pkg> test`。
