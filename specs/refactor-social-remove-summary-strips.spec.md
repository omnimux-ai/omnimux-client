# refactor(omnimux-social): remove summary stat strips from accounts and publish tabs (#754)

## Scope

- Remove the `.omnimux-social-summary-strip` header row from `AccountsMatrixTab.jsx` (`账号总数 / 会话在线 / AI 已授权 / 关联告警`) and `PublishHubTab.jsx` Records sub-tab (`记录总数 / 草稿 / 待确认 / 待验证 / 需核实 / 已发布`), along with their unused local stat derivations.
- Keep `FilterBar` directly below the subtab navigation bar.
- Preserve `RiskGuardTab.jsx`'s summary strip and shared CSS rules in `styles.js`.
- Update `plugins/plugins/omnimux-social/src/client/ui-simplify.test.js` to assert `.omnimux-social-summary-strip` is absent in both the Accounts and Publish Records views.

## Acceptance Criteria

1. `AccountsMatrixTab` renders no `.omnimux-social-summary-strip` element while preserving all filters, batch multi-select controls, card/table views, and action triggers.
2. `PublishHubTab` Records sub-tab renders no `.omnimux-social-summary-strip` element when 0 or more records exist while preserving search/status filters and record cards.
3. `RiskGuardTab` continues rendering `.omnimux-social-summary-strip` unchanged.
4. `corepack pnpm --filter omnimux-social run build` and `corepack pnpm --filter omnimux-social test` pass with zero failures, and built UI verification confirms clean spacing across light/dark themes and 390px narrow viewports.

## 旧标准变更

- `plugins/plugins/omnimux-social/src/client/ui-simplify.test.js` :: `converges header chrome, StatBar strips, card pills, disclosures, and modals across all 5 workspaces`
  - 原断言：分别在账号矩阵与内容发布记录视图断言 `assert.ok(host.querySelector('.omnimux-social-summary-strip'))`。
  - 变更理由：需求 #754 明确要求移除账号矩阵与内容发布记录页顶部冗余统计条，仅保留筛选工具栏直出，原有「必须渲染 `.omnimux-social-summary-strip`」断言必须随产品预期同步更新。
  - 新期望证据：改为 `assert.equal(host.querySelector('.omnimux-social-summary-strip'), null, ...)` 验证两处视图不再渲染统计条；`RiskGuardTab` 统计条保持不变，并已通过 `111/111` 单元测试与 `ego-browser` 实测。
