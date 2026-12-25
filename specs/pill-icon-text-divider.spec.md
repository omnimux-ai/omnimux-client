# 悬浮工具栏文字按钮与纯图标按钮分割线（Issue #1196）

## 回归验证

### 悬浮工具栏文字按钮与纯图标按钮间分割线分组缺失及计费不足（#1196）

- 输入范围：全部 `FloatingTopPill` 节点形态（视频、文本、表格、音频、导入图、提取视频、ComfyPage、合成视频、生成图、空态导入），以及长度 `1..4`、分区 `primary`/`secondary`、标签有无与 `hasOverflow` 的笛卡尔组合；并覆盖 `hasVisiblePillLabel` 与 `PillButton` 渲染真值对齐及 `partitionToolbarActions` 传入 `hasLabel` 时的真实分割线数量计费。
- 性质：混排文字按钮（含带文字溢出「更多」）与纯图标按钮时，渲染段按标签可见性连续切分，确保同一段内不混放文字与纯图标按钮；同构（全文字或全纯图标无溢出）时保持既有主/次分区；全部动作按 `primary ++ secondary` 顺序不丢不重；`partitionToolbarActions` 按实际渲染分割线数量扣减宽度预算。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/utils/nodeToolbarLogic.test.mjs`
- 撤回后失败：在 `nodeToolbarLogic.ts` 保留导出签名不变并临时撤回 `buildFloatingPillSegments` 混排切分分支（回落为旧版仅按 `primary`/`secondary` 分区），运行 `node --import ./test-setup.mjs --test src/canvas/editor/utils/nodeToolbarLogic.test.mjs`，实测 `30 pass / 3 fail`（exit 1）：① 文本节点返回 `[edit]` 与 `[copy, split, save-file, add-to-conversation]` 而非预期 `[edit, copy, split]` 与 `[save-file, add-to-conversation]`；② 属性测试报 `AssertionError: segment mixed labeled/icon-only: {"items":[{"key":"k0","section":"secondary"}],"appendMore":true}`；③ 分割线计费测试在纯图标次区（`30+30+70=130`）+ overflow 预算 `126px` 下误放行 `[save, chat]`（漏算 `9px` 分割线，118<=126）而非预期折叠为 `[]`。
- 恢复后通过：恢复 `if (hasLabeled && hasIconOnly)` 分支后运行 `corepack pnpm --dir plugins/plugins/omnimux-workflow run typecheck && corepack pnpm --dir plugins/plugins/omnimux-workflow run build` 及 8 个测试文件（含 `nodeToolbarLogic.test.mjs`、`CanvasNodeShell.test.mjs`、`GroupNode.styles.test.mjs`），全量通过（0 失败，0 跳过）。

### 悬浮工具栏分割线对比度过低与缺少外宽测量及 separator 语义（#1196）

- 输入范围：`.wf-floating-top-pill__divider` CSS 规则以及 `FloatingTopPill.tsx` 渲染与测量逻辑。
- 性质：分割线消费 `var(--dsw-alias-border-l4, var(--wb-border-strong))`、`height: 14px`、`margin: 0 4px`；渲染节点包含 `role="separator"` 与 `aria-orientation="vertical"`；宽度测量调用 `measureOuterWidth` 计入水平 margin。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/CanvasNodeShell.test.mjs`
- 撤回后失败：在未修改基线 `d917ff768` 上运行 `node --import ./test-setup.mjs --test src/canvas/editor/components/CanvasNodeShell.test.mjs`，断言失败：`.wf-floating-top-pill__divider` 仍为 `background: var(--dsw-alias-border-l1); height: 12px; margin: 0 2px;`（exit 1）。
- 恢复后通过：应用修复后运行 `corepack pnpm --dir plugins/plugins/omnimux-workflow run typecheck && corepack pnpm --dir plugins/plugins/omnimux-workflow run build` 与 `node --import ./test-setup.mjs --test src/canvas/editor/utils/nodeToolbarLogic.test.mjs src/canvas/editor/components/CanvasNodeShell.test.mjs`，全部通过（0 失败，0 跳过）。
