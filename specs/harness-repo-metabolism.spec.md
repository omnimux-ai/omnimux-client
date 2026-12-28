# 仓库代谢治理、根指令预算与核心门禁变异测试试点（#1365）

## 目标与范围

1. **根 `AGENTS.md` 瘦身与常驻预算门禁**：将低频合并队列、压缩合并树等价核对、`rescue-primary` 四类分流、发布预演及桌面验收细则迁至 `docs/delivery-and-worktree-sop.md`，使根 `AGENTS.md` 维持 ≤ 100 行且 ≤ 16,000 字节并保留全部被引用锚点；在 `plugins/scripts/verify-agents-md.test.mjs` 新增根预算、关键标记与 SOP 断链门禁。
2. **`specs/` 生命周期只读审计**：新增 `plugins/scripts/audit-specs-lifecycle.mjs` 与单测，只读分类 `active`、`completed-archive-candidate`、`stale-candidate`、`missing-status` 与断链统计，不批量删除历史文档。
3. **核心门禁变异测试试点**：新增零依赖 `plugins/scripts/verify-gate-mutations.mjs` 与单测，在 `os.tmpdir()` 隔离副本中对 5 个核心门禁（`silent-catch-core.mjs`、`security-guard.mjs`、`check-pr-body.mjs`、`ssrf.js`、`runtime-guard.js`）分别验证基线通过与语义变异 100% 击杀，并包含弱探针漏杀（`survived > 0`）的 fail-closed 负向测试。
4. **登记与接入**：4 个新脚本登记至 `plugins/scripts/governance-manifest.json` 的 `localRequired`，测试接入 `plugins/package.json` 的 `test:gates`，新增 `audit:specs` 与 `test:gate-mutations` 脚本。

## 验收标准

1. `verify-agents-md.test.mjs` 全部通过，根 `AGENTS.md` ≤ 100 行且 ≤ 16,000 字节，所有历史锚点链接不失效。
2. `audit-specs-lifecycle.test.mjs` 与真实 `specs/` 扫描通过。
3. `verify-gate-mutations.mjs` 与 `verify-gate-mutations.test.mjs` 达到 5/5 击杀（0 存活），且负向测试确认漏杀时 fail-closed 返回非零。
4. `verify-governance-registry.test.mjs` 与 `prepush:check` 全部通过。
