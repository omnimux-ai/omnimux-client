# feat(omnimux-social): redesign publish records as compact list with work thumbnails and detail drawer (#756)

## Scope

- Redesign the Publish Records sub-tab in `PublishHubTab.jsx` using a dedicated `PublishRecordList.jsx` module:
  - Replace verbose stacked cards with a structured 5-column list (`作品` / `账号` / `状态` / `更新时间` / `操作`).
  - Render `56x56` work thumbnails (`<video src="...#t=0.1" preload="metadata" muted playsInline>` + play badge for videos with error fallback glyph, `<img>` + `+N` count badge for images, and crisp monochrome placeholder icon for text-only works).
  - Converge key fields in list rows (title, platform, non-public visibility tag when set, primary account handle + `+N` count tag, status indicator + 1-line truncated error hint only on `failed` / `needs_human_auth` / `uncertain`, `tabular-nums` timestamp, and compact stage actions + expand toggle for multi-account records).
  - Move long captions, media filename/size metadata, raw exit IPs (`exitKey`), routine success logs, and per-task execution details into a right-side `PublishRecordDrawer` (`Drawer` from `dsh-ui-kit`) opened by row click or keyboard `Enter`/`Space`.
  - Rename the record delete button from misleading `删除草稿` (`Delete Draft`) to `删除` (`Delete`), while keeping the confirmation modal explicit (`删除发布记录` / `Delete Publish Record`).

## Acceptance Criteria

1. Publish Records renders `.omnimux-social-pub-list` with `.omnimux-social-pub-row[data-publish-record-id]` rows showing `56x56` work thumbnails for video, image, and text works.
2. Default collapsed rows omit full long captions, raw exit IPs, media filenames/bytes, and routine `published` adapter logs, while preserving 1-line truncated actionable error hints on `failed` / `needs_human_auth` / `uncertain` states.
3. Clicking any record row opens `PublishRecordDrawer` (`[role="dialog"]`) displaying full media previews, caption, tags, timestamps, `exitKey`, and adapter messages.
4. Multi-account records show `@handle +N` and expand/collapse per-account `.omnimux-social-pub-subrow` actions inline.
5. `390px` narrow viewports degrade cleanly without horizontal overflow (`scrollWidth === 390`) and pass light/dark theme checks, `verify:dsw-tokens`, `guard:popover`, `guard-ui-rules`, `copy-lint`, and `omnimux-social` tests (`0` failures, `0` skipped).

## 旧标准变更

- `plugins/plugins/omnimux-social/src/client/ui-simplify.test.js` :: `converges header chrome, StatBar strips, card pills, disclosures, and modals across all 5 workspaces`
  - 原断言：通过 `.omnimux-social-card` 查找 `Single Task Draft` 发布记录卡片。
  - 变更理由：发布记录页按 #756 重构为紧凑列表行 `.omnimux-social-pub-row[data-publish-record-id]`，不再使用 `.omnimux-social-card` 容器。
  - 新期望证据：更新查找选择器为 `[data-publish-record-id]`，继续严格断言单任务记录仅渲染 `1` 个 `运行预检` 按钮并保留其余全部工作区断言。

- `plugins/plugins/omnimux-social/src/client/publish-async-ui.test.js` :: `closes confirm modals immediately while network is pending, displays queued badge with disabled delete, preserves headless on retry, and polls until settled`
  - 原断言：通过 `.omnimux-social-card` 查找 `Ready Single Confirm`、`Visible Retry Record` 与 `Async UI Post` 记录行。
  - 变更理由：发布记录列表重构后记录行使用 `[data-publish-record-id]` 标识，异步锁定、无头重试与后台轮询行为契约保持不变。
  - 新期望证据：更新记录定位选择器为 `[data-publish-record-id]`，同时补齐列表缩略图、细节收敛与详情抽屉专项回归测试 `publish-records-list.test.js`。
