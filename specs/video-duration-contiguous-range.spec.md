# Fix Spec: 多变体连续时长区间合并保持滑块控件 (Issue #933)

## 问题背景与根因

1. **连续区间多变体退化为按钮网格**：在受管视频分组下，同一 `operationId` 可能存在多个能力各异的变体（例如 `minimax-h3-video` 标准版 `default` 分组下的 `video_multi_ref` 同时包含 `736p` 的 `1–12s (step 1)` 与 `480p/768p/1088p/1440p` 的 `1–15s (step 1)` 两条变体）。
2. **`effectiveVideoChoices()` 机械展平**：[videoParamAdapter.ts](../plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/videoParamAdapter.ts) 在多变体 `duration.range` 的 JSON 序列化不完全一致时，直接将所有区间逐秒展开为离散 `options` 并置空 `range: undefined`，使 [VideoParamPopover.tsx](../plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/VideoParamPopover.tsx) 退出 `<CustomSlider>` 并渲染 15 个 `<DurationGrid>` 按钮。

## 兄弟路径排查

- `plugins/plugins/omnimux-viewer/src/media-viewer/MediaViewerComposerData.js`（`videoParameterOptions`）：按单一模型+渠道定义计算时长范围，不存在跨操作变体的多段合并分支。
- `plugins/plugins/omnimux-workflow/src/client/projects/appTabWidgets.js`（`resolveModelDurations`）：仅消费单一 `activeModel.parameters.duration`，保留 `range` 优先。
- `plugins/plugins/omnimux-workflow/src/shared/validation/lineConstraints.ts`（`resolveEffectiveVideoOperation` / `transitionEffectiveVideoParams`）：按当前交互选择的单个参数值匹配整条可执行变体，不合并展示 schema。
- `plugins/plugins/omnimux-workflow/src/shared/validation/videoParamNormalization.ts`（`normalizeDuration`）：仅校验单条合并后 schema，未涉及多变体展平。

以上兄弟路径均不执行跨变体区间合并，`effectiveVideoChoices()` 为唯一需修复位置。

## 修复规则

1. **区间与 `-1` 自动哨兵解耦**：先从各变体提取自动标记（`allowAuto === true`、`-1` 离散选项或 `min === -1 && max === -1` 的区间）、正数连续区间（`min > 0 && max >= min && step > 0`）与正数离散选项。
2. **仅离散声明保持按钮网格**：若不存在正数区间，保持纯离散选项并按值去重升序排列（绝不将 `[5s, 10s]` + `[15s]` 擅自转为滑块）。
3. **无断点等步长并集保留 `range`**：
   - 同 `step` 的区间先按 `min` 排序并做步长对齐与邻接/重叠合并（支持超过 120 步的大范围区间），并吸收恰好贴合两端或落在格点上的正数离散选项；
   - 混合 `step` 或异相位区间在有界范围内（每段步数 `<= 120`）展开校验：仅当去重升序集合长度 `>= 2`、相邻差值恒定为正 `step` 且 `step <= minDeclaredStep`（禁止将 `[5..5]` 与 `[10..10]` 伪造为 `step: 5`）时，输出合并后的 `{ min, max, step }` 并清除 `options`；
   - 存在真实断点、单点或无法归约的步长时，退回有序 `options`（清除 `range`），保留既有显式选项标签。

## 回归验证

### 多变体连续时长区间合并保持滑块控件

- 输入范围：受管视频多变体分组的 `duration` 定义，覆盖 `minimax-h3-video / default / video_multi_ref`（`1–12s` + `1–15s`）、相邻同步长区间、超 120 步大范围、缺省 `step` 与显式 `step: 1`、交错同相位区间、带断层/跨步长孤立点、纯离散组合、`allowAuto / -1` 组合，以及 `fast-check` 生成的两段连续/断层区间对。
- 性质：当多变体正数时长区间与选项的数学并集构成至少 2 个点、步长不超过最小声明步长的无断点等差数列时，`VideoParamPopover` 渲染唯一 `<input type="range">` 且无 `.wf-cfg-duration-pill`；当存在真实断层、仅单点或无任何连续区间声明时，不渲染 `<input type="range">` 并按精确有序并集渲染 `.wf-cfg-duration-pill`。
- 属性用例：`plugins/plugins/omnimux-workflow/tests/gateway-catalog-param-popover.e2e.test.mjs`
- 撤回后失败：在临时撤回 `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/videoParamAdapter.ts` 修复后运行 `node --test plugins/plugins/omnimux-workflow/tests/gateway-catalog-param-popover.e2e.test.mjs` 退出码 1（9 项 2 项失败）：`minimax-h3-video default video_multi_ref` 用例在 `choiceSchema.duration.range` 断言失败（`actual: undefined, expected: { min: 1, max: 15, step: 1 }`）；`fast-check` 属性用例（固定 `seed: 20261213`, `numRuns: 60`）在反例 `[{"min":1,"max":1,"step":1},{"min":1,"max":1,"step":1}]`（及多区间对）触发业务断言失败。
- 恢复后通过：恢复 `videoParamAdapter.ts` 后重跑 `node --test plugins/plugins/omnimux-workflow/tests/gateway-catalog-param-popover.e2e.test.mjs`（含固定种子 `seed: 20261213`, `numRuns: 60` 的 `fast-check` 属性用例）全部通过，退出码 0（9/9 通过）。
