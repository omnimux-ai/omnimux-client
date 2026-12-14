# Spec: 账号卡片头部仅保留平台图标标识

## 背景与研究依据
- 当前 [AccountCard.jsx](../plugins/plugins/omnimux-social/src/client/AccountCard.jsx) 已在卡片左上角展示 20px 高识别度平台品牌图标（`PlatformBadge`，含 TikTok/抖音差异化表面与 10 大平台品牌底色/字标），但同行右侧又额外渲染了 `<span className="omnimux-social-muted-tag">{plat.label}</span>` 纯文字标签。
- 同行冗余平台文字会在卡片宽度有限时挤压账号昵称与 `@handle` 的可见长度，形成视觉重复（遵循 `Show, Don't Tell` 及 UI 精简原则）。
- 本次改动严格限定为仅在账号卡片视图移除冗余平台文字标签，通过 `role="img" aria-label={plat.label} title={plat.label}` 保留图标悬停提示与读屏可访问名称；表格视图（`AccountTable.jsx`）和账号详情抽屉（`AccountInspectorDrawer.jsx`）保持不变。

## 假设
1. 移除 `AccountCard.jsx` 行内的 `<span className="omnimux-social-muted-tag">{plat.label}</span>` 后，用户在卡片视图仍能通过 20px 品牌图标直接识别平台，并在悬停时通过 `title` 查看完整平台名称。
2. 卡片头部 `.omnimux-social-acc-identity` 不再包含 `.omnimux-social-muted-tag`，`styles.js` 中对应的 `.omnimux-social-acc-identity .omnimux-social-muted-tag` 规则可安全移除且不影响其他视图。
3. 内层 `<PlatformBadge>` 维持 `aria-hidden="true"`，由外层 `.omnimux-social-acc-lead-glyph` 统一承载 `role="img" aria-label={plat.label} title={plat.label}`，避免重复播报或破坏 SVG 文本校验。

## 证伪方式
- 在隔离 Worktree 构建后通过真实 Chromium 检验卡片亮/暗双主题及 390px 窄屏渲染：若 `.omnimux-social-acc-card .omnimux-social-acc-identity .omnimux-social-muted-tag` 仍存在，或 `.omnimux-social-acc-lead-glyph` 缺失 `role="img"` / `aria-label` / `title`，或出现徽标缺失、错位或横向溢出，即判定失败。
- `omnimux-social` 全量测试（含新增 E2E 断言与 `account-card-menu.test.js`、`table-single-line.e2e.test.js`）若有任何失败即停下修复。

## 验收标准
1. 所有账号卡片头部仅展示左侧 20px 平台品牌图标（`PlatformBadge`），不再展示冗余平台文字标签（`.omnimux-social-acc-identity .omnimux-social-muted-tag` 数量为 0）。
2. 每个账号卡片的 `.omnimux-social-acc-lead-glyph` 具有 `role="img"`、`aria-label={plat.label}` 与 `title={plat.label}`，悬停提示与可访问名称完整，且批量勾选交互区域与防抖占位保持正常。
3. `AccountTable.jsx` 与 `AccountInspectorDrawer.jsx` 中的平台名称与图标展示保持不变。
4. 亮/暗双主题与 390px 窄屏实测无横向溢出、无元素遮挡，`omnimux-social` 全量单测及仓内静态/UI/Token 门禁全部通过。
