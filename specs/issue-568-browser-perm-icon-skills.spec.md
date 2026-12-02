# Issue #568 — 浏览器扩展侧栏权限图标按钮与首消息前技能菜单修复

## 问题根因

1. **首消息前权限按钮不可点击且呈灰底文字胶囊**：
   - 新建空白对话使用 `session-deferral` 生成的临时会话（provisional），发送首条消息前尚未在宿主持久化；先前 `session.permissions` 与 `session.setPermission` 透传到宿主并返回 `routable: false`，导致 `.composer-chip-trigger` 被禁用。
   - 同时 `extension/src/panel/styles.css` 中的 `.composer-actions button:disabled` 未使用 `:not(.composer-chip button)` 排除范围，直接注入了硬编码 `#e8ebf1` 浅灰底色，在深色主题下呈现灰底文字块。
2. **输入 `/` 未显示技能列表**：
   - 首条消息前调用 `skills.list` 仍通过 `SessionSkillCatalog` 按会话 ID 查宿主演算，触发 `session/not-found` 并被静默吞掉，导致仅剩面板内置 `/model` 与「发送首条消息创建会话后可用」。

## 修复设计

- **延迟会话能力补全（`src/session-deferral.ts`、`src/index.ts`）**：
  - `session.permissions` 在临时会话阶段读取真实 `permission.catalog` 并返回 `routable: true, provisional: true` 与已选预设 `current`。
  - `session.setPermission` 校验证实存在该预设后缓存在临时会话记录内，待首条 `session.prompt` 触发 `session.create` 物化后紧接着回放真实 `session.setPermission`（保留幂等与失败重试不重创会话语义）。
  - `commands.list` 对临时会话直接返回 `{ commands: [], provisional: true }`，避免产生无意义的宿主未找到报错；`skills.list` 在临时会话阶段通过 `listProvisionalSkills` 调用宿主真实 `ctx.get('skills')` 能力与可选预设作用域返回可用户调用的技能（`provisional: false`），不提前物化会话。
- **权限图标化与主题隔离（`icons.tsx`、`styles.css`、`App.tsx`、`strings.ts`）**：
  - 将 `.composer-actions button:disabled` 限定到 `:not(.amp-panel button):not(.composer-chip button):disabled`，根除深色模式灰块污染。
  - 为 `read-only`、`workspace-write`、`danger-full-access`、`auto` 与 `custom` 分别提供盾牌家族 SVG 图标，收窄触发器为 `32x32` 紧凑图标按钮（高风险 `danger-full-access` 保留语义危险着色与确认流），下拉列表逐项展示对应图标、标签与选中勾选状态。
  - 打开 `/` 斜杠菜单时自动收起权限下拉；更新临时命令脚注为「会话命令将在首条消息创建会话后可用」，清晰区分已可用的技能与首消息后解锁的会话命令。

## 假设

1. 宿主在零消息临时会话阶段即可通过 `permission.catalog` 返回可选权限预设，并在后续首条消息创建会话后通过 `session.setPermission` 应用同一预设标识。
2. 宿主在未创建正式会话前可以通过工作区或默认目录解析静态/预设作用域下的 `skills` 列表，不需要先落库会话对象。
3. 浏览器面板 `.composer-actions` 内部包含内置图标触发器（如附件、权限触发器），仅对除 `.amp-panel button` 与 `.composer-chip button` 之外的动作按钮应用默认禁用底色。

## 证伪方式

1. 任一临时会话在未触发 `session.create` 前若权限触发器仍呈 `disabled`、或仅能以纯文本胶囊渲染、或切换预设后首条 `session.prompt` 未先回放 `session.setPermission` 均判为失败。
2. 宿主返回 `session.setPermission` `{ ok: true, value: { result: { kind: 'error' } } }` 或延迟等待 `permission.catalog` 期间发生并发 `session.prompt` 物化时，若预设丢失、覆盖较新预设或误发首条消息即判为失败。
3. 未创建会话前在输入栏输入 `/` 若未见真实宿主技能条目，或在 320px/400px 暗/亮主题下菜单裁切、禁用态色块渗漏或出现中点分隔符即判为失败。

## 双向回归验证

- `tests/session-deferral.spec.ts`：覆盖临时会话读写预设、未知预设拒绝、首次发消息后先创建会话再回放 `session.setPermission`、失败重试及 `skills.list` / `commands.list` 临时目录行为。
- `extension/tests/panel-commands-permissions.spec.ts`：覆盖 5 种权限图标互异渲染、`:not(.composer-chip button):disabled` 作用域守卫、空命令态下的 `/skill` 解析与零中点校验。
- 无头 Chromium 实测：加载打包产物接入真实 `BridgeServer` 与 `session-deferral`，在零消息草稿会话下验证图标尺寸/透明背景/5 态切换、`danger-full-access` 确认与 `workspace-write` 回放、`/` 菜单直接呈现并触发宿主技能。
