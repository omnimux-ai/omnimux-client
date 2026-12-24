# 全局输入框会话权限图标按钮（默认工作区内修改）

关联工单：#1154

## 问题与用户旅程

1. **现状问题**：
   - 官方上游 `@deepseek-ai/dsh-client-ui-permission-presets` 已在全局对话输入框（`InputBar.tsx`）的 `conversation.input.permission` 槽位挂载权限选择器 `PermissionSelect`，支持 `仅可查看`、`工作区内修改`、`完全权限` 与可选 `自动审查 EXP` 切换，以及高风险确认弹窗 `RiskConfirmation` 和 `/permission` 命令联动。
   - 但 `plugins/plugins/omnimux/src/client/styles.js` 与 `plugins/plugins/omnimux-market/src/client/css.js` 两处样式同时隐藏了 `button[aria-label*="访问模式"]`、`button[aria-label*="Access mode"]` 与 `[class*="modes"] > button`，导致全局输入框看不到会话权限入口。
   - 全新安装已由随包 `@deepseek-ai/dsh-base` 默认 `workspace-write` + `ask`，但 PR #992 之前的旧版 `preset-profile.ts` 曾在初始化时写入 `permission.defaultPreset: danger-full-access`，可能遗留在存量用户的 `cordis.patch.yml` 或未导入的 `settings.yaml` 中。

2. **目标行为**：
   - 在全局输入框底栏「技能」按钮右侧展示 `28x28` 紧凑会话权限图标按钮（视觉顺序：`+` -> `技能` -> `会话权限图标按钮`）。
   - 默认模式为 `工作区内修改`（`workspace-write`）。
   - 悬停展示模式名称提示（缺失 `title` 时同步 `aria-label` 至 `title`，不覆盖上游 `auto` 模式自带的描述）；`完全权限`（`danger-full-access`）态使用语义危险色 `--dsw-alias-state-error-primary` 与 hover 底 `--dsw-alias-interactive-bg-hover-danger`。
   - 点击弹出上游原生 portaled 高不透明 `<Menu>`，切换 `完全权限` 或 `自动审查 EXP` 时继续复用上游 `RiskConfirmation` 弹窗。
   - 与 `PlanChip`（位于 `conversation.input.plan` 槽位）严格隔离，与 `技能` 弹窗互斥，在亮/暗双主题、分栏紧凑宽度与 `390px` 窄屏下无裁切溢出。
   - 桌面壳启动 `NextProfiles.ensure()` / `create()` 时对每个 Profile 执行一次性、带恢复备份的迁移（`desktopNextPermissionDefault: 1`）：将历史遗留默认 `danger-full-access` 迁回 `workspace-write`；迁移后用户再次显式选择的 `danger-full-access` 不再被覆盖。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：ux-paradigm
- 决策边界：在不修改 `app/deepseek-harness` 子模块且不重复实现权限状态机/弹窗/确认流的前提下，让全局输入框在「技能」按钮右侧暴露 `28x28` 会话权限图标按钮并确保默认值为 `workspace-write`；验收覆盖亮/暗双主题、`390px` 窄屏、菜单开关、风险确认、`PlanChip` 隔离及旧 Profile 一次性迁移。

### 对标 1：@deepseek-ai/dsh-client-ui-permission-presets

- 来源：deepseek-ai/deepseek-harness（仓内子模块 `app/deepseek-harness`）
- 固定版本：0.3.0-rc.4（commit `22a53e17f6b4c38096bfa655da76c46f2f9887b3`）
- 证据引用：`app/deepseek-harness/packages/client/ui-permission-presets/src/client/PermissionSelect.tsx:78-219`、`app/deepseek-harness/packages/client/ui-conversation/src/client/skeleton/InputBar.tsx:534-540`、`app/deepseek-harness/packages/bundle/base/cordis.patch.yml:262-295`
- 证据等级：source-read
- 许可证核验：MIT（仓内随包依赖，直接复用原生运行时槽位与组件，未复制源代码或资产）
- 借鉴点：直接复用上游 `conversation.input.permission` 槽位挂载的 `PermissionSelect`、四档盾牌 SVG 图标、portaled `<Menu>`、`RiskConfirmation` 确认弹窗及 `/permission` 命令写入链路，保持单一真源。
- 不采用及原因：不采用上游默认的文字标签加下拉箭头宽触发器样式，因为 OmniMux 全局输入框工具栏在紧凑分栏与 `390px` 窄屏下已有 `+` 与 `技能` 控件，宽触发器会挤压空间并造成视觉噪音。
- 反面样本或已知限制：上游 `dsh-base/cordis.patch.yml` 未给 `read-only` / `workspace-write` / `danger-full-access` 配置 `description`，导致 `PermissionSelect` 渲染的按钮缺少 `title`；纯图标化后需由 DOM 辅助函数将 `aria-label` 同步至 `title`，同时避免覆盖 `auto` 模式自带的描述。

### 对标 2：omnimux-browser 侧栏权限图标按钮

- 来源：omnimux-ai/omnimux-client（PR #569）
- 固定版本：`4b62ad418f849ca23884042b42b8082f4a05c3a2`
- 证据引用：`plugins/plugins/omnimux-browser/extension/src/panel/App.tsx:4895-4952`、`plugins/plugins/omnimux-browser/extension/src/panel/styles.css:6725-6835`
- 证据等级：source-read
- 许可证核验：AGPL-3.0（同仓现有插件设计模式参考，仅吸收交互规范，未复制代码或资产）
- 借鉴点：借鉴紧凑图标触发器形态、高风险 `danger-full-access` 语义危险着色（休息态红色图标 + 悬停/展开态淡红底）及下拉项图标+标签+勾选状态。
- 不采用及原因：不在桌面客户端 `conversation.input.left` 槽位仿照浏览器扩展自建 RPC 权限菜单和本地临时态，因为桌面壳已通过上游 `PermissionSelect` 直接连接实时会话投影与风险确认弹窗，另起一套会破坏单一真源。
- 反面样本或已知限制：浏览器扩展需要维护未持久化草稿会话的 `session-deferral` 临时权限回放，而桌面输入框仅在 `sessionId !== undefined` 时渲染上游 `PermissionSelect`，两者生命周期不同，不应混用实现。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅删去两处隐藏规则，保留上游文字加下拉箭头样式且不迁移旧配置） | 改动行数最少，零新增样式或迁移逻辑 | 触发器偏宽且位置仍在「技能」左侧；存量旧 Profile 仍停留在 `danger-full-access`；不满足「技能右侧、图标按钮、默认工作区内修改」需求 | 分栏 `480px` 或 `390px` 窄屏下按钮占位过宽且位于 `+` 与 `技能` 之间；升级老用户默认仍为完全权限 | 放弃 |
| 方案 B（推荐方案：复用上游槽位 + Flex 右置技能旁 + `28x28` 图标化 + Tooltip 与高风险语义增强 + 旧 Profile 一次性默认权限迁移） | 零重复权限状态机，保持单一真源；精确满足位置、尺寸、默认权限与安全确认；不覆盖用户迁移后的显式选择 | 依赖 `[class*="modes"]` 等宿主类名子串匹配与 Flex `order` 重排，需用端到端测试与真实浏览器核验 | 若 `PlanChip` 或非菜单按钮被误匹配会破坏计划模式；若 custom `presets` 表缺少 `workspace-write` 迁移会破坏启动；若 `cordis.patch.yml` 使用非 `permission` id 则无法命中 | 采用 |
| 方案 C（在 `conversation.input.left` 新建独立权限按钮） | DOM 位置天然位于 `技能` 右侧，不依赖 Flex `order` | 违背单一真源，需重复实现目录拉取、投影监听、Menu 浮层、风险确认与多语言文案，后续易与上游漂移 | 上游新增 `auto` 等预设或改动确认文案时出现双端行为不一致 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：若出现任一情况即推翻方案 B：① 移除隐藏规则后权限按钮仍被任一插件或宿主 CSS 隐藏；② Flex `order` 导致权限按钮位于「技能」左侧、与 `activeSkill` 胶囊重叠或破坏上游 `<Menu>` 定位；③ `triggerLabel`/`chevron` 在含图标模式下仍可见，或 `PlanChip` 被错误收敛为 `28x28`；④ 悬停提示缺失或覆盖了 `auto` 模式自带的描述；⑤ 旧 Profile 迁移覆盖了迁移标记已置位后用户显式改回的 `danger-full-access`，或在缺少 `workspace-write` 的自定义 `presets` 表下误改配置；⑥ 新会话或迁移后会话在无人工覆写时仍默认为 `danger-full-access`。
- 最小实验：`node --test plugins/plugins/omnimux/src/client/hide-permission-select.test.js plugins/plugins/omnimux/src/client/composer-compact.test.js plugins/plugins/omnimux/src/client/composer-permission-icon.e2e.test.js`、`corepack pnpm --dir plugins run verify:dsw-tokens`、`corepack pnpm --dir plugins run test:ui`、`corepack pnpm --dir plugins run verify:decision-research`、`cd app && corepack yarn workspace dsh-desktop-next test tests/profile-permission.spec.ts tests/profiles.spec.ts tests/legacy-profile-override.spec.ts`，以及隔离工作树真实浏览器亮/暗双主题、`480px` 与 `390px` 视口截图与交互实测。
- 原创与许可证声明：本改动为原创实现，直接复用随包上游 MIT 组件槽位与既有 `DESIGN.md` 语义 Token，未复制任何第三方代码、图标或视觉资产（无新增 Apache-2.0 第三方片段需要写入 `NOTICE`）。

## 假设

1. 上游 `@deepseek-ai/dsh-client-ui-permission-presets` 在桌面 Web 组合中已挂载 `conversation.input.permission` 槽位（外层带 `data-slot="conversation.input.permission"` 锚点，内部 `<button>` 带 `aria-label` 与 `[class*="triggerIcon"]` 盾牌 SVG，但不输出 `aria-haspopup="menu"`），在新建空会话（hero）与进行中会话均可渲染并响应切换。
2. 通过 `COMPOSER_COMPACT_CSS` 在 `[data-composer-card] [class*="tools"]` 内设置 Flex `order`（`add` 为 `0`，`conversation.input.left` 为 `1`，`modes` 为 `2`）可将权限按钮视觉排在「技能」右侧，同时保持 `<Menu>` 的 `portal` 浮层定位正常、通过限定 `[data-slot="conversation.input.permission"] button` 不干扰 `PlanChip`（位于 `conversation.input.plan`）且不破坏 `inlineContentWidth` 测量。
3. 新安装由随包 `@deepseek-ai/dsh-base` 默认 `workspace-write` + `ask`；存量旧 Profile 中由 PR #992 之前版本种下的 `danger-full-access` 可通过 `package.json` 的 `desktopNextPermissionDefault: 1`（per-profile `cordis.patch.yml`）与 `home/desktop-next-migrations.json` 的 `permissionDefault: 1`（共享 `home/cordis.patch.yml` 与 `home/settings.yaml`，仅在 `ensure()` 触发）一次性迁移重置为 `workspace-write`，并在写入前分别通过 `NextRecovery.backup` 与 `NextRecovery.backupHomeFiles` 创建恢复备份，之后永不覆盖用户的显式选择。

## 证伪方式

1. 在 `omnimux` 与 `omnimux-market` 两份 CSS 共同加载后，若 `button[aria-label*="访问模式"]` 仍命中 `display: none`，或计算顺序中权限按钮 `left` 小于等于 `技能` 按钮 `right`、宽高非 `28x28`、显示了文字标签或箭头、在 `390px` 下溢出裁切、悬停无 `title` 或覆盖了 `auto` 描述、`PlanChip` 被误压缩、切换 `完全权限` 未弹 `RiskConfirmation` 或未出现高风险语义着色，则判定 UI 假设不成立。
2. 若执行 `NextProfiles.ensure()` 后：① 遗留 `danger-full-access` 未迁回 `workspace-write` 且未备份；② 迁移完成后用户再显式设为 `danger-full-access` 并重启 `ensure()` 时被再次覆盖；③ 自定义 `presets` 缺少 `workspace-write` 时被破坏性重写；④ 损坏 YAML 导致启动崩溃或误写入迁移标记，则判定迁移假设不成立。
3. 可执行验证：上述 `node --test` 单测与 E2E、插件静态门禁、`dsh-desktop-next` Vitest 单测及隔离真实浏览器实测。

## 旧标准变更

- `plugins/plugins/omnimux/src/client/hide-permission-select.test.js` :: `hide-permission-select in composer`
  - 原断言：外层 `describe` 命名为 `hide-permission-select in composer`，断言隐藏输入框权限选择器。
  - 变更理由：Issue #1154 明确要求在全局输入框「技能」按钮右侧重新展示会话权限图标按钮，原有隐藏契约已由「保持可见且不误伤 ContextMeter 隐藏」替代。
  - 新期望证据：外层 `describe` 改为 `permission-select visibility in composer`，分别断言 `HUB_CSS` 与 `omnimux-market` CSS 均不再隐藏权限选择器，且由 `composer-permission-icon.e2e.test.js` 覆盖实际布局与交互。
- `plugins/plugins/omnimux/src/client/hide-permission-select.test.js` :: `HUB_CSS contains rules to hide the permission preset selector in input bar`
  - 原断言：断言 `HUB_CSS` 包含隐藏 `button[aria-label*="访问模式"]`、`button[aria-label*="Access mode"]` 与 `[data-composer-card] ... display: none !important` 的规则。
  - 变更理由：移除 `omnimux` 与 `omnimux-market` 中两处重复的权限选择器隐藏规则是本次需求的核心功能目标。
  - 新期望证据：改为 `HUB_CSS does not hide the permission preset selector in input bar` 与 `omnimux-market CSS does not hide the permission preset selector in input bar`，双向断言两份样式表均不再命中上述隐藏规则。
- `plugins/plugins/omnimux/src/client/hide-permission-select.test.js` :: `HUB_CSS contains defensive rules to hide ContextMeter token usage progress ring in composer`
  - 原断言：原 `describe` 下断言 `HUB_CSS` 仍包含隐藏 `ContextMeter` token 环形进度条的规则。
  - 变更理由：随外层 `describe` 更名归属调整，断言本体未削弱，完整保留全部 3 条正则校验（`上下文已用`、`context used`、`.JdJrwG_root`）。
  - 新期望证据：新用例 `HUB_CSS still contains defensive rules to hide ContextMeter token usage progress ring in composer` 保持同等严格断言并通过。

## 回归验证

### 全局权限迁移跨 Profile 幂等与空补丁跳过

- 输入范围：包含 `permission.defaultPreset: danger-full-access` 的 `home/cordis.patch.yml` 与 `home/settings.yaml`（含大于 1 MiB 且小于 4 MiB 的 `settings.yaml`）、空/纯注释 `cordis.patch.yml`，以及在迁移完成后再次修改全局配置并调用 `create('work')` 与 `ensure('other')` 的多 Profile 序列。
- 性质：共享全局文件仅在 `home/desktop-next-migrations.json` 未置位时迁移一次且修改前备份原始全文到 `home/recovery/home-*/`；空或纯注释 YAML 补丁不抛错且正常推进标记；迁移后用户显式改回的 `danger-full-access` 不被其他 Profile 覆盖。
- 属性用例：`app/dsh-desktop-next/tests/profile-permission.spec.ts`
- 撤回后失败：临时撤回 `profiles.ts` 的 `if (state.permissionDefault === 1) return` 守卫与 `profile-permission.ts` 的 `if (document.contents === null) return undefined` 空文档分支，运行 `corepack yarn workspace dsh-desktop-next test tests/profile-permission.spec.ts`，3 条用例失败（空/纯注释 patch 抛错导致 `desktopNextPermissionDefault` 为 `undefined`；多 Profile 复核时全局配置被再次改写，断言 `expected '- id: permission...' to be '- id: permission...'` 失败；`3 failed | 5 passed (8)`）。
- 恢复后通过：恢复两处修复后运行同一命令，8/8 用例全部通过（`Test Files 1 passed (1), Tests 8 passed (8)`），退出码为 0。

### 德语高风险标签与过期提示属主清理

- 输入范围：全局输入框权限按钮的德语 `aria-label`（`Zugriffsmodus, aktuell: Voller Zugriff`）及从 OmniMux 写入的 `title` 切换至上游自带 `title`（例如 `auto` 模式描述）的状态序列。
- 性质：缺少 `M8 4.5V10` 路径签名时德语标签 `Voller Zugriff` 仍正确标记 `data-omnimux-permission-risk="high"`；上游自带 `title` 时保留上游描述并移除过期的 `data-omnimux-perm-title` 属主标记。
- 属性用例：`plugins/plugins/omnimux/src/client/composer-compact.test.js`
- 撤回后失败：临时撤回 `composer-density-layout.js` 中的 `Voller Zugriff` 分支及 `else if (ownedTitle !== null)` 属主清理分支，运行 `node --test plugins/plugins/omnimux/src/client/composer-compact.test.js`，用例 `syncPermissionTriggerChrome fills missing title, preserves upstream title, toggles high-risk attr, and skips PlanChip` 在德语高风险断言处失败（`AssertionError: null !== 'high'`，`26 pass, 1 fail`）。
- 恢复后通过：恢复两处修复后运行同一命令，27/27 用例全部通过，退出码为 0。
