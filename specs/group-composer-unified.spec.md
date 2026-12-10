# Group Chat Composer Unification (Option A)

- Tracking Issue: `#817`
- Target packages: `plugins/packages/dsh-ui-kit`, `plugins/plugins/omnimux-bots`

## Goal
Replace the legacy full-width boxed form composer in `GroupChatView` (`MentionInput.jsx`) with a shared floating `ComposerCard` primitive in `plugins/packages/dsh-ui-kit`, matching the host conversation `InputBar` appearance and core interaction semantics without touching `app/deepseek-harness/` or group backend attachment routing (`groups.js`).

## Design & Token Contract
1. `plugins/packages/dsh-ui-kit`:
   - Exports `ComposerCard` (`src/composer/ComposerCard.tsx` + `src/composer/ComposerCard.module.css`) and cross-generation icons `IconSendOutline16` / `IconStopFill16` (`src/icons/compat-icons.tsx`).
   - Consumes allowlisted host `--dsw-*` tokens only (`--dsw-radius-panel`, `--dsw-specific-input-major`, `--dsw-elevation-soft`, `--dsw-elevation-stroke-color`, `--dsw-alias-border-l2`, `--dsw-alias-scrollbar-bg-l2`, `--dsw-alias-scrollbar-hover-l2`, `--dsw-alias-button-info-fill`, `--dsw-alias-button-info-hover`, `--dsw-alias-label-on-color`, `--dsw-alias-brand-primary`) with zero raw hex/rgb/rgba colors and zero `!important`.
   - Marks root card element with `data-dsh-ui-kit-composer-card` instead of `[data-composer-card]` so host single-session density overrides do not collide with plugin rooms.
   - Clicks anywhere on non-interactive card surface invoke `onFocusRequest` and prevent blur.
2. `plugins/plugins/omnimux-bots`:
   - `MentionInput.jsx` mounts `ComposerCard` with left `@ 成员` ghost trigger (`leadingTools`), drops the redundant bottom group name (`.omx-room-recipient`), anchors the portaled `body > .omx-mention-popover[role="listbox"]` above the card (`8px` gap), and auto-grows `.omx-room-textarea` between `36px` and `336px` (with single scrollport `overflowY` toggle and `ResizeObserver` card-width sync).
   - `GroupChatView.jsx` wires `running={activeSpeakers.length > 0}`, `stopping={busyKey === 'stop:all'}`, `stopDisabled={busyKey !== undefined}`, and `onStop`.
   - Primary `32px x 32px` circular button state machine:
     - `sending` (sending or stopping in flight): spinner icon (`IconLoadingOutline16`), disabled with `data-sending="true"`.
     - `stop` (`running && !draft.trim()`): square icon (`IconStopFill16`), invokes `stopGroup` (`全部停止`). Typing text dynamically flips back to `send`.
     - `send`: upward arrow icon (`IconSendOutline16`), disabled when empty or read-only.
   - `styles.css` removes the `.omx-room-composer` top border, renders `.omx-room-textarea` borderless with `resize: none`, aligns `.omx-room-messages` and `.omx-room-alerts` onto the same `min(100%, 912px)` centered width axis, preserves `grid-template-columns: minmax(0, 1fr)`, and tightens padding on `<= 480px` narrow viewports.

## Non-Goals (Deferred)
- No synthetic file attachment (`+`) or skill triggers.
- No changes to group backend payload schema (`groups.js`).

## 假设
- 宿主主题样式已向 `document.body` 注入 `--dsw-radius-panel`、`--dsw-specific-input-major`、`--dsw-elevation-soft`、`--dsw-alias-button-info-fill` 等允许清单中的 Token，且通过 `--dsh-*` 局部回退兼容离线/独立探测。
- 现有桌面 E2E 与单元测试继续通过 `.omx-room-compose-actions` 内的 `@ 成员` 与末位主按钮（含 `.srOnly` 文本 `发送` / `Send` / `全部停止` / `Stop all`）完成交互定位。

## 证伪方式
- 若 `ComposerCard` 使用了未收录 `--dsw-*` Token 或与宿主 `[data-composer-card]` 冲突：`verify:dsw-tokens` 或 `ComposerCard.test.js` 将直接失败。
- 若多行自增高、卡片聚焦、停止态切换或 390px 窄屏/暗亮双主题发生回归：`group-chat-ui.e2e.test.js`（JSDOM 状态机与 `runStyleDomProbe` 真实 Chromium 探针）将直接失败。
- 若新增测试触发静态作者规范限制：`verify-test-standard-declarations.mjs` 与 `test-authoring-inspection.mjs` 将明确报错。

## 回归验证

### 停用态与发送中按钮文本唯一性（不与顶栏全部停止按钮冲突）

- 输入范围：`ComposerCard` 在 `"send"`、`"stop"`、`"sending"` 三态渲染，以及 `GroupChatView` 在活跃发言且输入草稿为空时的 `.omx-room-stage` 按钮集合。
- 性质：`"send"` 态保留 `.srOnly` 兼容文本并通过 `aria-label` 与 `title` 暴露无障碍名称；`"stop"` 与 `"sending"` 态仅通过 `aria-label` 与 `title` 暴露标签、不输出 `.srOnly` 文本，保证 `.omx-room-stage` 内顶栏「全部停止」文本匹配唯一。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/group-chat-ui.e2e.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux-bots/src/client/group-chat-ui.e2e.test.js`（撤回 `ComposerCard.tsx` 条件输出仅保留无条件 `.srOnly`），报 `AssertionError: header Stop all button text must remain unique inside .omx-room-stage when ComposerCard shows stop mode: 2 !== 1`（`pass 12, fail 1`）。
- 恢复后通过：恢复条件输出后运行同一命令，13 项全部通过（`pass 13, fail 0`，退出码 0）。

## Verification & Evidence
- Interactive Before/After HTML demo: `ui-demo/group-composer-unified-demo.html`, verified via real Chromium (`ego-browser` isolated TaskSpace, finished cleanly) in Dark/Light `1440x900` and Narrow `390x844` across Idle, Multiline, `@` Popover, Sending, Active Stop, and Read-Only states.
- Automated checks:
  - `corepack pnpm --filter dsh-ui-kit run check` (TypeScript, build, token allowlist, export contract, `ComposerCard` DOM/focus tests).
  - `corepack pnpm --dir plugins run build:all` and lockfile metadata check (`bundle-lock.mjs` + `workspace-check.mjs --check`).
  - `corepack pnpm --filter omnimux-bots test` (including new `ComposerCard` state machine test and `runStyleDomProbe` real-Chromium verification across Dark/Light 1440px, Narrow 390px, and multiline auto-grow/reset).
  - `corepack pnpm --filter omnimux test` (icon compat contract checks).
  - Repo gates: `verify:dsw-tokens`, `guard:popover`, `test:ui`, `doc:lint`, `auto-qa-gate.mjs --diff`, `verify-test-standard-declarations.mjs`, `git diff --check`.
