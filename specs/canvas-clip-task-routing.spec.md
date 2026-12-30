# 创作画布与视频剪辑器按任务类型自动路由规格

## 假设

1. 当前默认 `omni-agent` 遇到视频任务倾向进入创作画布，根因不是单一提示词，而是四层机制叠加：顶层人设仅做「轻聊 vs 复合创作（画布加剪辑）」粗分；项目新建/打开后默认展示的空白画布未上报节点数，导致 `resolveDomainsForTabId` 无条件预解锁 `workflow` 域；`clip-recreate` 与 `clip-motion-code` 声明了 `disable-model-invocation: true` 且 `clip-recreate` 的技能域映射误含 `workflow`；`surface-follow.js` 对画布工具自动切屏，却将全部 `clip_*` 工具排除在自动跟随之外。
2. 空白或加载中的默认画布在无选区且未打开画布内剪辑 Portal 时，延迟解锁 `workflow` 域直至节点加载完成（`nodeCount > 0`）或用户/Agent 显式触发画布，不会影响已有节点项目的既有体验，也不会破坏向后兼容（缺少 `canvasState` 与 `canvasNodeCount` 的旧快照仍按原语义解锁）。
3. 独立剪辑自动切屏若挂在 `clip_create` 会与紧随其后的无头 `clip_edit` 产生编辑器租约与版本竞争；改挂在独立工程无头 `clip_edit` 实际落盘成功之后，并沿用后台会话、右栏收起、画布剪辑 Portal 活跃、用户本轮接管与同轮防抖守卫，可同时消除竞态并让用户直接看到装配好的时间轴。

## 证伪方式

1. 若 `canvasState: 'loading'` 或 `canvasState: 'empty'`（`canvasNodeCount: 0`、无选区、无画布剪辑 Portal）的视口快照仍激活 `workflow`、`media_gen`、`assets` 或 `products` 域，或画布从 `0 -> 1` 节点跃迁后未激活 `workflow` 域，则「空画布解耦」假设证伪。
2. 若 `clip-recreate` 技能激活后仍解锁 `workflow` 域，或 `verify-global-skills.mjs` 报告 `globalModelInvocable > 4` 或存在未获批技能，则「技能自触发放开」假设证伪。
3. 若只读剪辑查询、`clip_create`、`validateOnly: true`、`draft.stage/inspect/discard`、`compactedNoop: true`、画布绑定 `mode: 'canvas'`、活跃画布剪辑 Portal、后台会话、右栏折叠态或用户接管态中任一场景触发了自动切屏，或独立无头 `clip_edit` 落盘后在展开前台未切至目标 `projectId` 的 `omnimux-clip:studio`，则「受控前台切换」假设证伪。
4. 若 `events-client.js` 在右栏折叠态收到 `auto: true` RPC 后仍展开侧栏，则客户端防打扰双保险证伪。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：调整默认 `omni-agent` 视频任务四路路由与全局三通道生产判据、跨插件视口契约（`canvasState` / `canvasNodeCount`）、随包技能全局自触发白名单（保持硬预算 4/4 不变），以及独立剪辑工程落盘后的受控工作面自动跟随协议；不改变 OpenReel 编辑器协议、画布节点执行引擎、工具注册列表或 `GLOBAL_MODEL_INVOCABLE_BUDGET`。

### 对标 1：ComfyUI / Flora / Krea（节点工作流无限画布范式）

- 来源：https://www.krea.ai/ 与 https://www.florafauna.ai/ 及 ComfyUI 公开节点工作流产品形态
- 固定版本：2026-12-30（公开产品形态调研）
- 证据引用：`docs/benchmarks.yaml` 既有用例与公开节点画布交互实践（DAG 连线、输入输出槽位、多分支生成与局部重跑）
- 证据等级：official-doc
- 许可证核验：闭源/开源仅观察产品形态与职责边界，未复制任何代码或视觉资产
- 借鉴点：节点画布核心价值是「无中生有」与跨镜资产一致性、多版本并行对比及可复用生成图，适合从零构建视觉素材或批量套图，而非线性剪辑与字幕包装。
- 不采用及原因：不把线性时间轴裁切、台本去停顿、节拍卡点或像素级 UI 数据动画强行塞入节点图，避免增加无谓节点膨胀与认知开销。
- 反面样本或已知限制：纯节点画布在处理口播精剪、字幕安全区对齐、音频闪避与多画幅导出时操作繁琐，用户易陷入「为剪 10 秒录屏先建一堆空节点」的反模式。

### 对标 2：CapCut / Descript（时间轴与文本驱动剪辑器范式）

- 来源：https://www.capcut.com/ 与 https://www.descript.com/ 公开产品形态，及仓内 `plugins/plugins/omnimux/src/workbench/contract.js` 与 `surface-follow.js`
- 固定版本：2026-12-30（基线提交 3534a36d8）
- 证据引用：`plugins/plugins/omnimux/src/workbench/contract.js`（`omnimux:media-viewer` 空白提示与 `isCanvasClipActive`）、`plugins/plugins/omnimux/src/workbench/surface-follow.js`（`decideSurfaceFollow` 三道防打扰守卫）
- 证据等级：source-read
- 许可证核验：外部产品仅参考品类职责划分，仓内设计完全原创复用现有 `dsh-ui-kit` 与工作台信封契约
- 借鉴点：时间轴剪辑器面向「已有素材精剪、台本与节拍对位、模板包装、配方套拍与精准代码动效成片」，与画布是平级一等工作面而非附属收尾插件；同时复用仓内既有的中性视口提示与防打扰自动跟随模式。
- 不采用及原因：不引入独立后台剪辑引擎或绕过 `omnimux-clip` 的无头 FFmpeg 多轨合成，也不在 `clip_create` 阶段抢先异步打开编辑器（规避与后续无头 `clip_edit` 的版本租约冲突）。
- 反面样本或已知限制：传统时间轴工具不擅长多角色/多商品强一致性的分支抽卡生成，从零多镜商业片仍需「画布定锚生片 -> 剪辑合轨交付」两段接力。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动） | 仅修改 `Agent.md` 提示词文案 | 空白画布仍预先解锁 `workflow` 域，`clip-recreate`/`clip-motion-code` 仍禁模型自触发，独立剪辑仍静默后台运行不切屏 | 用户新建项目后停在空白画布发录屏求快剪时，Agent 依然优先看到画布工具并在后台静默写剪辑工程，用户体感未改善 | 放弃 |
| 方案 B（推荐方案：四路顶层路由 + 空画布去绑定 + 技能放开 + 独立剪辑落盘后受控切屏） | 从提示词、工具域解锁、技能发现与前台呈现四层同步消除画布偏向，且保持 4/4 全局技能预算与零租约竞态 | 需同步修改 `omnimux`、`omnimux-workflow`、`omnimux-clip` 三插件及契约/门禁测试，并验证画布加载态不抢跑 | 若用户在画布加载完成前的数百毫秒内要直接操作老项目画布，需等待 island 上报 `populated` 后解锁 `workflow`（显式 `workbench_open_tab` 与老快照不受影响） | 采用 |

### 证伪条件与最小验证

- 推翻条件：若真实工作树运行态验证出现空画布加载完成后无法在首轮自动解锁 `workflow`、或独立剪辑自动切屏触发 `REVISION_CONFLICT` / 误抢画布内剪辑 Portal / 折叠态误弹右栏，则推翻对应子设计并回退重议。
- 最小实验：通过 `activation.test.js`、`surface-follow.test.js`、`events-client.test.js`、`headlessEdit.test.js`、`verify-global-skills.test.mjs`、`verify-agent-presets.test.mjs` 与 `eval-runner.mjs` 路由回放，再完成工作树浏览器运行态验证。
- 原创与许可证声明：全部设计与实现均为原创，未复制任何第三方代码或视觉资产。

## 旧标准变更

- `plugins/plugins/omnimux-clip/src/clip-skills.test.js` :: `loads clip-craft SKILL.md as core global model-invocable skill`
  - 原断言：`clip-recreate` 与 `clip-motion-code` 为 `invocation: { modelInvocable: false, userInvocable: true }`。
  - 理由：按本规格需求放开 `clip-recreate` 与 `clip-motion-code` 的模型自主触发权限，同时保持 `GLOBAL_MODEL_INVOCABLE_BUDGET = 4`（当前 `4/4`）。
  - 新期望证据：`verify-global-skills.mjs`、`verify-global-skills.test.mjs` 与 `clip-skills.test.js` 均已通过。
- `plugins/plugins/omnimux-clip/src/clip-skills.test.js` :: `registers via ctx.skills.registerProvider at BUNDLED_SKILL_RANK (600) and supports register() fallback`
  - 原断言：Provider `list()` / `get()` 返回 `clip-recreate` 与 `clip-motion-code` 为 `modelInvocable: false`。
  - 理由：同上，两者已纳入 `ALLOWED_GLOBAL_MODEL_INVOCABLE_SKILLS` 并改为模型可自主触发。
  - 新期望证据：`omnimux-clip test`（600/600 通过）与 `verify:skills`（`4/4`）。
- `plugins/plugins/omnimux-workflow/src/client/projects/canvasTab-session.test.mjs` :: `源码契约：注册 Context Contributor 携带目标 canvas workspaceId`
  - 原断言：用例标题仅描述携带 `workspaceId`，断言未包含 `onGraphSummaryChange` / `canvasState` / `canvasNodeCount`。
  - 理由：保留全部原断言并增量加强画布状态摘要契约校验，同步更新用例标题以准确反映断言范围。
  - 新期望证据：`omnimux-workflow test`（4519/4519 通过）。
- `plugins/plugins/omnimux-market/tests/e2e/promo-dual-channel-gate.spec.js` :: `dual-channel gate: budgets, zero middle dots, zero leaks, links, and tool-domain isolation`
  - 原断言：`cmcFrontmatter.metadata['disable-model-invocation'] === 'true'`。
  - 理由：本规格已批准将 `clip-motion-code` 纳入 `ALLOWED_GLOBAL_MODEL_INVOCABLE_SKILLS`（全局预算保持 `4/4` 不变），改为校验其未设置 `disable-model-invocation: true`、在批准白名单内且白名单规模不超过 `GLOBAL_MODEL_INVOCABLE_BUDGET`。
  - 新期望证据：`corepack pnpm --filter omnimux-market test` 与 `verify:skills`（`4/4`）均须通过。

## 回归验证

### 独立剪辑自动切屏 ack 与 stale 守卫

- 输入范围：独立工程无头 `clip_edit` 落盘后，`sendRpc` 返回 `{ ok: true, applied: false, code: 'panel-collapsed' }`、随后同轮返回 `{ ok: true, applied: true, code: 'opened' }`，以及 `freshView.stale === true` 的过期视口。
- 性质：`sendRpc` 未实际生效时不得提前写入 `followedClipProjects` / `followedTabIds` / `lastAutoTabId`，过期视口不得触发自动切屏。
- 属性用例：`plugins/plugins/omnimux/src/workbench/surface-follow.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux/src/workbench/surface-follow.test.js`，撤回 `freshView.stale !== true` 与 `ack?.applied === true` 门控后，`sendRpc 返回未生效时不写入去重或接管状态，stale 视口跳过独立剪辑自动切换` 报 `AssertionError`（`actual: 1, expected: 2`，26 通过 / 1 失败，退出码 1）。
- 恢复后通过：同一命令和输入全部通过（27/27，退出码 0）。

### 隐藏窗口拦截自动切屏 RPC

- 输入范围：`auto: true` 的 `omnimux:workbench:rpc` 消息到达客户端时，`panelOpen` 为 `true` 但 `document.visibilityState === 'hidden'`。
- 性质：文档隐藏期间不得调用 `workbench.open`，并回执 `{ applied: false, code: 'panel-collapsed' }`。
- 属性用例：`plugins/plugins/omnimux/src/client/events-client.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux/src/client/events-client.test.js`，撤回 `globalThis.document?.visibilityState === 'hidden'` 判断后，`skips automatic switch when document visibilityState is hidden` 报 `AssertionError`（`actual: 1, expected: 0`，14 通过 / 1 失败，退出码 1）。
- 恢复后通过：同一命令和输入全部通过（15/15，退出码 0）。
