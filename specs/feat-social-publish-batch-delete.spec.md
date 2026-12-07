# feat(omnimux-social): publish records batch operations and batch delete (#770)

## Scope

- **Toolbar Mode Switch (`PublishHubTab.jsx`)**:
  - Place a secondary `批量操作` button (`[data-pub-batch-enter="true"]`) immediately to the left of the primary `新建发布` button inside the Publish Records `FilterBar` (disabled when no filtered records exist).
  - Clicking `批量操作` switches into batch mode (`[data-pub-batch-bar="true"]`), replacing the filter bar in-place with a left-side select-all checkbox (`mixed` / `true` / `false`), live selection counter `已选择 {n} 项内容`, vertical divider, danger ghost `删除` action (`[data-pub-batch-delete="true"]`), and right-side `取消` button (`[data-pub-batch-cancel="true"]`).
  - Support `取消` button click, `Escape` key exit (when no modal/menu/input is active), sub-tab leave reset, and empty-list exit back to the normal button toolbar.
- **List Selection & In-Flight Safety (`AccountCard.jsx`, `PublishRecordList.jsx`)**:
  - Extend `SelectionCheckbox` with an optional `disabled` prop (`aria-disabled="true"`).
  - Prepend a `28px` checkbox column to `PublishRecordList` in batch mode (`data-batch-mode="true"`), hide per-row action buttons, auto-collapse expanded multi-account sub-rows, toggle row selection on checkbox or row click (`Shift+Click` range select), and lock in-flight rows (`queued` / `inject` / `submitting` or active HTTP ops) with disabled checkboxes so they are skipped cleanly by both single clicks and master select-all.
- **Batch Delete Confirmation & Partial Failure Isolation (`PublishHubTab.jsx`, `locales.js`, `styles.js`)**:
  - Open confirmation modal (`删除所选发布记录`) before executing `DELETE /publish/records/:id` (`confirm: true`) across selected IDs, keeping failed items checked and alerting the user on partial failure while automatically reloading settled state and returning cleanly to the normal toolbar once all selected records are removed.
  - Pair Chinese/English copy without middots (`·`), and style batch bar + responsive narrow/container checkbox columns with official DSW semantic tokens.

## Acceptance Criteria

1. Secondary `批量操作` button renders directly to the left of `新建发布` in the Publish Records `FilterBar` and is disabled when filtered records are empty.
2. Entering batch mode displays `[data-pub-batch-bar="true"]` with `已选择 0 项内容`, disabled `删除`, row checkboxes, and right-aligned `取消`, while hiding row action buttons and locking active/queued rows.
3. Selecting/deselecting rows (`Click`, `Shift+Click`, master select-all) updates `已选择 N 项内容` accurately and opens `删除所选发布记录` confirmation when `删除` is clicked; canceling either the modal or batch mode preserves records and exits cleanly back to the normal toolbar when batch mode is canceled.
4. Confirming batch delete sends `DELETE /publish/records/:id` (`confirm: true`), isolates any per-record error by retaining only failed IDs checked with error feedback, and on full success deletes all selected rows and restores normal toolbar buttons.
5. `omnimux-social` tests, `build:all`, `bundle-lock.mjs --check`, `workspace-check.mjs --check`, `verify:dsw-tokens`, `guard:popover`, `copy-lint --kind ui-labels`, `scan-ui-gates.mjs` (`0` violations in `omnimux-social`), and Chromium dark/light/`390px` responsive checks pass (`0` console errors, `0` horizontal overflow).

## 假设

1. 复用既有受 `confirm: true` 与运行中任务冲突保护约束的 `DELETE /publish/records/:id` 接口按条目串行删除，可在无需改动后端契约及无需重启 Host 进程的前提下使前端 `Cmd+R` 刷新即刻生效。
2. 在批量选择模式中冻结运行中/排队中记录的勾选框并用 `selectableRecords` 裁剪全选集与筛选后残留 ID，可避免前后端对在途任务的冲突报错并防止隐藏或不可删条目误触发请求。

## 证伪方式

- 在隔离工作树执行全量 `omnimux-social` 单测（含 `publish-batch-delete.test.js`）、`UI01`~`UI12` 与 Token/文案门禁及真实构建产物 Chromium 深浅双主题与 `390px` 视口验证；若出现 `批量操作` 按钮位置错位、在途任务可被勾选、取消后勾选状态残留、部分删除失败整批丢反馈或 `390px` 出现横向滚动即证伪并修复。
