# Orca 自动更新交互流程与界面 1:1 复刻规格

## 假设

1. 将 OmniMux 桌面端（`app/dsh-desktop-next`）现有单一设置页更新卡升级为「右下角可最小化浮卡 + 侧边栏底部带快捷操作和向上弹层的更新胶囊 + 设置页四行更新区」三界面联动，并补齐三档自动更新模式（`off` / `notify` / `auto`）、发布延迟天数（`0 / 1 / 3 / 7 / 14 / 30` 天）与主进程实时状态推送，可在不破坏现有 Ed25519 签名校验、强制更新弹窗及降级安全偏好的前提下，消除轮询延迟与状态割裂。
2. 将新增偏好 `updateMode` 与 `updateDelayDays` 仅持久化到 `desktop-preferences-extra.json`，可保证旧版桌面客户端降级启动时不因未知字段进入恢复模式。
3. 使用 `createPortal` 将侧边栏胶囊向上弹层挂载到 `document.body` 并采用 L2 高不透明背板（`--dsw-alias-bg-layer-2`），可避免被侧边栏底部滚动容器裁切并满足防透底门禁。

## 证伪方式

1. 若 `tests/desktop-state.spec.ts` 显示 `updateMode` 或 `updateDelayDays` 泄漏进 `desktop-preferences.json`，或旧版 `parsePreferences` 拒绝读取导致恢复模式，则偏好分层方案不成立。
2. 若在 `tests/omnimux-updater/manifest.spec.ts` 或 `coordinator.spec.ts` 中，开启发布延迟拦截了 `mandatory` 强制更新、或 `updateMode: 'auto'` 在存在活跃任务时未挂起重启而直接打断任务、或未打包源码模式在 `start()` 时提前创建了缓存目录，则状态机行为不成立。
3. 若 `tests/omnimux-updater/update-ui.spec.ts`、`tests/ui-copy-hygiene.spec.ts` 或亮/暗/弹层/390px 窄屏截图检查出现中点分隔符、裸 Hex/rgba 色值、未登记 `--dsw-*` Token、弹层被侧栏裁切或窄屏溢出，则界面复刻未达标。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：ux-paradigm, contract
- 决策边界：仅重构 `app/dsh-desktop-next` 的桌面端自动更新交互流程、状态机偏好、IPC 推送契约（`desktop-contract.ts` / `ipc.ts` / `preload-app.ts`）与三套原生界面；严禁修改 `app/deepseek-harness` 子模块，严禁替换现有独立 `omnimux-updater` 下载与 Ed25519 校验引擎。

### 对标 1：Orca Desktop

- 来源：stablyai/orca
- 固定版本：v1.4.324
- 证据引用：https://github.com/stablyai/orca/releases 与本仓对应落点 `app/dsh-desktop-next/src/client/update-card.tsx`、`app/dsh-desktop-next/src/client/update-indicator.tsx`、`app/dsh-desktop-next/src/client/updates.tsx`
- 证据等级：local-run
- 许可证核验：闭源桌面产品，仅观察公开交互范式与状态流转，未复制任何代码、文案或视觉资产
- 借鉴点：三套界面共享统一 UI 折叠与用户发起状态，支持角落浮卡最小化到侧栏胶囊及反向展开；提供发布延迟天数与一次性「跳过延迟」按钮；从浮卡点击更新后下载完成可无缝衔接安装重启；错误态提供引导文案、可折叠诊断详情与一键复制。
- 不采用及原因：不采用 `electron-updater` / Squirrel.Mac 原生热换与 Linux `pkexec` 提权安装链（保留 OmniMux 独立 Manifest v2 + Ed25519 校验边界）；不采用中点分隔符拼接文案（符合 `DESIGN.md` 与 `ui-copy-hygiene.spec.ts`）；不采用「更新不会中断当前会话」的绝对表述（重启会中断运行中任务）；不引入团队策略锁定、多台 SSH 批量更新与 GitHub Star 引导组件（超出单机桌面客户端范围）。
- 反面样本或已知限制：Orca 将自动更新进度提示同时分散在 Toast 与折叠浮卡上，且后台静默重启在部分场景存在中断运行中任务的风险；本方案通过 `canAutoInstall` 前置检查与任务锁定守卫把有任务场景收敛为 `automaticInstallHeld` 可见提示。

### 对标 2：Visual Studio Code

- 来源：microsoft/vscode
- 固定版本：2026-12-30（`update.mode` 官方配置规范核查）
- 证据引用：https://code.visualstudio.com/docs/supporting/faq （`update.mode` 与企业策略 `UpdateMode` 说明）
- 证据等级：official-doc
- 许可证核验：MIT 开源项目，此处仅核查公开官方文档中的更新策略语义，未复制任何源码或资产
- 借鉴点：将后台自动更新策略收敛为可枚举、可持久化的显式模式（对应本方案 `off` / `notify` / `auto`），并将策略设置与一次性手动检查动作解耦，确保后台策略与用户主动检查状态可预测。
- 不采用及原因：不采用 `update.mode: "none"` 连同手动检查一并禁用的做法（OmniMux 在 `off` 模式下仍允许用户于设置页手动点击检查更新，便于应急升级）；不单独增设 `start`（仅启动时检查）档位以免与三档分段控件复杂化；不复用 VS Code 自有重启弹窗，而是沿用 Orca 的非打断三界面联动范式。
- 反面样本或已知限制：VS Code 的 `update.mode` 仅控制检查时机，不内置按版本发布时间延迟放行的冷却天数保护，也缺少面向普通用户的错误诊断复制入口；本方案在设置页补充 `updateDelayDays` 延迟保护与一次性「跳过延迟」能力。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动） | 仅在设置页补充更新方式与通道开关，改动文件少 | 无右下角可最小化浮卡与侧栏快捷弹层，无发布延迟保护，状态依赖 2 秒轮询，手动检查缺乏就地反馈 | 后台发现更新或下载出错时，用户不打开设置页就无法直接操作或复制诊断码 | 放弃 |
| 方案 B（推荐方案：三界面联动 + 三档模式 + 发布延迟 + 实时推送） | 对齐 Orca 完整交互体验，同时保留 OmniMux 独立签名校验、强制更新弹窗与降级安全偏好存储 | 涉及主进程状态机、IPC 推送、偏好扩展与三套渲染组件联动，需补齐单测与多视口视觉验收 | 若侧边栏弹层未走 Portal 会被滚动容器裁切；若自动重启未判活任务会中断会话（均已通过 Portal 与 `canAutoInstall` 守卫化解） | 采用 |

### 证伪条件与最小验证

- 推翻条件：若三界面联动引发状态抖动（如后台静默下载反复弹出浮卡或退出/最小化后无法从胶囊展开）、或 `prepush:check` / `update-ui.spec.ts` 无法在零裸色值与白名单 Token 约束下通过，则回退为仅保留设置页增强方案。
- 最小实验：先产出独立交互 HTML 演示完成亮暗双主题、弹层与 390px 窄屏自检，再落地代码并运行 `cd app && corepack yarn typecheck && corepack yarn test && corepack yarn build` 及 `corepack pnpm --dir plugins run verify:decision-research` 与 `corepack pnpm prepush:check`。
- 原创与许可证声明：全部代码、样式、图标与中英文文案均为 OmniMux 原创实现，严格遵循 `DESIGN.md` v3.0 规范，未复制任何第三方代码或视觉资产。
