# Refactor Spec: Phase 3 Batch 3.1c — 收敛 `session-guide` Trending/Skills/State 与 `composer-geometry` 跨插件边界

Part of #875

## 1. 背景与目标

1. 将跨束共享客户端叶模块下沉至私有工作区包 `@omnimux/client-shared`（`plugins/packages/client-shared`），新增 12 项子路径导出与严格 `types/**/*.d.ts` 声明，并继续保持零 `peerDependencies` 以确保 pnpm `file:` 实时符号链接生效：
   - `./composer-geometry`：提取 `COMPOSER_COMPACT_ATTR`、`INLINE_DENSITY`、`INLINE_GEOMETRY_PROPERTIES`、`inlineContentWidth`、`restoreInlineCard`、`measureInlineComposerDemand`、`releaseInlineComposerGeometry` 及 `Symbol.for('omnimux.composerInlineCardOverrides')` 共享映射，消除 `omnimux/composer-compact.js` 与 `omnimux-inspiration/useComposerDocking.js` 之间的跨束 `Map` 状态分裂；
   - `./split-compact-layout` 与 `./session-guide-state`：整体迁入 `@omnimux/client-shared` 并完成全部生产/测试/QA 脚本调用方迁移；
   - `./trending-format`、`./replicate-linkage`、`./trending-source`、`./trending-video-card`（含 `TrendingCover.jsx` 与 `TrendingDetailModal.jsx`）：剥离纯格式化与筛选常量至 `trending-format.js`，解除对推荐算法与 Hub 私有目录的反向耦合；
   - `./featured-skills`、`./featured-skills.json`、`./featured-skills-data`、`./aurora-gradients`、`./skill-card`：迁移 `featured-skills.json` 至 `@omnimux/client-shared/src/skills/` 并同步更新 `plugins/scripts/generate-featured-skills.mjs` 生成器目标路径。
2. 将仅服务于灵感探索领域的模块归位至 `plugins/plugins/omnimux-inspiration/src/explore/` 单一所有权：
   - `catalog.js`、`skills/SkillsPanel.jsx`（及所属 `skill-category-no-count.e2e.test.js`、`tests/e2e/{remove-popular-starters-home,creatify-skills-library-refactor}.e2e.test.mjs`）；
   - `trending/trending-data.js`：复用 `@omnimux/client-shared/trending-format` 并直接调用本地 `../../recommendation-engine.js`，删除 `omnimux` 侧冗余转发文件 `recommendation-engine.js` 并将其 5 条推荐单测合并至 `omnimux-inspiration/src/recommendation-engine.test.js`；同步将 `TrendingDetailModal.jsx` 单测迁入 `packages/client-shared/test/trending-detail-bridge.test.mjs`。
3. 清除 `plugins/scripts/plugin-boundaries-baseline.json` 中 22 处跨插件私有导入（`39 -> 17`，其中 `omnimux` 自身跨插件私有导入清零 `1 -> 0`），保持 `verify-dsw-tokens.mjs` 中 `@omnimux/client-shared` 与 `dsh-ui-kit` 均为 `0`。

## 2. 验证与门禁计划

- `@omnimux/client-shared` 严格 `tsc --noEmit` 类型检查与全部单元/桥接测试通过；
- `generate-featured-skills.mjs --check` 与 `generate-featured-skills.test.mjs` 通过；
- `build:all`（15/15）、`bundle-lock.mjs` 二次构建确定性与 `workspace-check.mjs --check` 通过；
- `verify-plugin-boundaries.mjs`（17/17，`omnimux: 0`）、`verify-dsw-tokens.mjs`（387/387，`client-shared: 0`、`dsh-ui-kit: 0`）、`verify-no-cycles.mjs`（0 循环）、`verify-test-standard-declarations.mjs`（0 违规）、`verify-fix-regression-test.mjs`、`auto-qa-gate.mjs --diff`、`release-check.mjs --all --allow-published`、`verify-public-boundaries.mjs`、`gitleaks` 与受影响插件测试套件（`omnimux-assets`、`omnimux-inspiration`、`omnimux-market`、`omnimux`）全绿。

## 旧标准变更

- `plugins/plugins/omnimux-inspiration/src/explore/state.test.js` :: `matches all ten reference actions with localized prompts and adapted protocol slots`
- `plugins/plugins/omnimux-inspiration/src/explore/trending/trending.test.js` :: `trending: 数据只来自真源，代码里不得再有编造样本`
- `plugins/plugins/omnimux-inspiration/src/explore/trending/trending.test.js` :: `trending: 无数据源维度不得回到 UI（营收 / ROAS 下线护栏）`
- `plugins/plugins/omnimux-inspiration/src/explore/trending/trending.test.js` :: `trending: i18n 双语键位齐全`
- `plugins/plugins/omnimux/src/client/session-guide/trending/recommendation-engine.test.js` :: `recommendation: 特征提取防御性兜底与异常值稳健解析`
- `plugins/plugins/omnimux/src/client/session-guide/trending/recommendation-engine.test.js` :: `recommendation: 互动加权（CES）——高收藏与高分享显著优于单薄点赞`
- `plugins/plugins/omnimux/src/client/session-guide/trending/recommendation-engine.test.js` :: `recommendation: 时间衰减——打破远古爆款垄断，近期新爆款优先`
- `plugins/plugins/omnimux/src/client/session-guide/trending/recommendation-engine.test.js` :: `recommendation: 冷启动黑马扶持机制——7天内高互动新视频获提权`
- `plugins/plugins/omnimux/src/client/session-guide/trending/recommendation-engine.test.js` :: `recommendation: 排序函数稳健、降序排列、相同分数由播放量和 id 稳定兜底`

原断言与变更说明：
1. `state.test.js` 与 `trending.test.js` 中的 `guideZh`/`guideEn` 字段查询由动态计算属性改写为等义 `Map.get`，并将 `trending.test.js` 的源码正则巡检路径更新为移动后的 `./trending-data.js`、`../catalog.js` 与 `../../../../packages/client-shared/src/trending/{trending-format,trending-source,TrendingVideoCard}`（同时保留原有无样本、无营收/ROAS 字段及中英键位一致性校验）。
2. `omnimux/src/client/session-guide/trending/recommendation-engine.test.js` 的全部 5 条推荐评分与排序用例已按原文断言完整合并至 `plugins/plugins/omnimux-inspiration/src/recommendation-engine.test.js`，并删除 `omnimux` 侧冗余转发层及重复测试副本。
