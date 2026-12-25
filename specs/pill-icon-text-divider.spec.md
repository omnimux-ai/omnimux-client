# 悬浮工具栏文字按钮与纯图标按钮分割线（Issue #1196）

## 回归验证

### 悬浮工具栏文字按钮与纯图标按钮间分割线分组缺失（#1196）

- 输入范围：全部 `FloatingTopPill` 节点形态（视频、文本、表格、音频、导入图、提取视频、ComfyPage、合成视频、生成图、空态导入），以及长度 `1..4`、分区 `primary`/`secondary`、标签有无与 `hasOverflow` 的笛卡尔组合。
- 性质：混排文字按钮与纯图标按钮时，渲染段按标签可见性连续切分，确保同一段内不混放文字与纯图标按钮（溢出「更多」带文字同样独立成段）；同构时保持既有主/次分区；全部动作按 `primary ++ secondary` 顺序不丢不重；350px 视频节点在真实分割线外宽 9px 下仍容纳 6 个动作不溢出。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/utils/nodeToolbarLogic.test.mjs`
- 撤回后失败：在未修改基线 `d917ff768` 上运行 `node --import ./test-setup.mjs --test src/canvas/editor/utils/nodeToolbarLogic.test.mjs src/canvas/editor/components/CanvasNodeShell.test.mjs`，`nodeToolbarLogic.test.mjs` 报错 `The requested module './nodeToolbarLogic.ts' does not provide an export named 'buildFloatingPillSegments'`（exit 1）。
- 恢复后通过：应用修复后运行 `node --import ./test-setup.mjs --test src/canvas/editor/utils/nodeToolbarLogic.test.mjs src/canvas/editor/components/CanvasNodeShell.test.mjs`，`47/47` 通过（0 失败，0 跳过）；真实浏览器 `canvas-harness` 实测 350px 视频节点（`groupWidth: 395px`）与文本节点（`groupWidth: 253px`）在亮/暗双主题下均渲染唯一 `role="separator"` 精准分隔文字按钮与纯图标按钮，纯图标生成图节点（`70px`）保持 0 根分割线。

### 悬浮工具栏分割线对比度过低与缺少外宽测量及 separator 语义（#1196）

- 输入范围：`.wf-floating-top-pill__divider` CSS 规则以及 `FloatingTopPill.tsx` 渲染与测量逻辑。
- 性质：分割线消费 `var(--dsw-alias-border-l4, var(--wb-border-strong))`、`height: 14px`、`margin: 0 4px`；渲染节点包含 `role="separator"` 与 `aria-orientation="vertical"`；宽度测量调用 `measureOuterWidth` 计入水平 margin。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/CanvasNodeShell.test.mjs`
- 撤回后失败：在未修改基线 `d917ff768` 上运行 `node --import ./test-setup.mjs --test src/canvas/editor/components/CanvasNodeShell.test.mjs`，断言失败：`.wf-floating-top-pill__divider` 仍为 `background: var(--dsw-alias-border-l1); height: 12px; margin: 0 2px;`（exit 1）。
- 恢复后通过：应用修复后运行 `corepack pnpm --dir plugins/plugins/omnimux-workflow run typecheck && corepack pnpm --dir plugins/plugins/omnimux-workflow run build` 与 `node --import ./test-setup.mjs --test src/canvas/editor/utils/nodeToolbarLogic.test.mjs src/canvas/editor/components/CanvasNodeShell.test.mjs`，`47/47` 通过（0 失败，0 跳过）。
