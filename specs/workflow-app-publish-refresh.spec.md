# 发布后即时刷新项目应用列表

## 目标与依据

从项目库打开已有 1.0 应用，再从同一工作区的已验证分组发布 1.1 应用。新应用必须在原有项目库组件内出现，即使发布期间该列表被画布或应用标签页覆盖。切回项目库时，新旧卡片都可打开。

在 `49216ae6` 隔离环境复现。新版向导成功写入本地清单后派发了带冒号的事件，项目库与 Hub 侧栏使用带连字符的事件。项目库隐藏时还会解除订阅。复用既有事件，用已保存的清单刷新挂载中的 AI 应用列表。首次加载仍由列表可见性触发。

## 验收

1. 从项目的 AI 应用卡片打开已有 1.0 应用，确认旧表单和输入可读。
2. 从已验证画布分组打开新版两步向导，确认名称、分类和输出，发布后保存有效的 1.1 清单并打开应用标签页。
3. 从发布成功起，在任何返回项目库的操作之前，检查同一个仍处于隐藏态的列表组件出现新卡。切回项目库，打开新卡并核对表单。
4. 发布写入失败时保留旧清单，当前向导仍可重试。
5. 第 1 至 3 项实测通过后，删除旧向导及独用实现。保留 1.0 清单的读取与打开、`computeWorkflowHash` 及画布和新版发布分析中的现有调用。再次验证浏览器路径，合入后从实际 Dev 运行实例复验。

## 回归验证

### 保存成功后通知应用列表

- 输入范围：实际新版向导从已验证的链接输入与视频输出分组生成清单。存储中已有 1.0 应用。本次写入分别遇到配额异常和恢复后的成功。
- 性质：写入失败保留旧清单、向导和重试按钮。写入成功后只发出一次现有事件，订阅方当时即可按新 ID 读到完整 1.1 清单，并打开新标签页。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/publishWizardV2.test.mjs`
- 撤回后失败：只恢复发布端的旧事件名，同一向导测试在实际通知数组为 `[]`、预期为一条 1.1 通知处失败。
- 恢复后通过：恢复发布端后，同一用例通过写入失败、重试、事件及旧清单保留断言。

### 列表隐藏时持续接收发布通知

- 输入范围：已打开 AI 应用分类，穷举列表可见和隐藏、有和没有旧 1.0 卡片，分别连续写入两个 1.1 清单。
- 性质：每次通知后，同一个列表元素保留当前可见性并按新到旧展示新旧卡片。
- 属性用例：`plugins/plugins/omnimux-workflow/src/client/projects/projectLibraryPage.apps.test.mjs`
- 撤回后失败：只恢复订阅端的旧可见性条件，两组隐藏样本均缺少第一张新卡，两个可见样本通过。
- 恢复后通过：恢复订阅端后，四组样本及其父用例通过。同一工单的隔离 Chromium 旧应用、发布和挂载列表均通过实测。

## 修复阶段的浏览器对照

同一个已挂载列表在发布时处于隐藏态。基线确认 1.1 已持久化后等待约 2.4 秒，新卡仍缺席。仅应用两处修复后，挂载列表在第一轮 DOM 查询时已有新卡，随后实际打开新旧卡片。此对照运行时旧向导代码仍在。

## 旧标准变更

退役向导的暴露候选、固定字段生成、同名确认、反向可达剪枝及步骤布局随旧创作入口移除。新版的输入与输出分析、持久化和宿主打开动作由 `publishPlanAnalyzer.test.mjs`、`publishWizardV2.test.mjs` 及真实浏览器覆盖。

`topologyAnalyzer.test.mjs` 保留图排列、拓扑变化和现行哈希，新增旧图的固定摘要。导入素材节点的双语文案、拖拽、键盘和按钮传播断言移至 `nodeEmptyStateImport.test.mjs`。

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/isolatedNodesPruning.test.mjs` :: `Suite 1: i18n 锁定文案与插值契约`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/isolatedNodesPruning.test.mjs` :: `Suite 2: NodeEmptyState.tsx 交互解绑与独立按钮热区契约`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/isolatedNodesPruning.test.mjs` :: `Suite 3: 拓扑分析有效终点、逆向 BFS 可达闭包与剪枝算法`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/isolatedNodesPruning.test.mjs` :: `Suite 4: PublishWizardModal.tsx Step 2 剪枝提示条实装`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/isolatedNodesPruning.test.mjs` :: `严格遵循产品经理锁定字典文案，零多余装饰与 Emoji`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/isolatedNodesPruning.test.mjs` :: `中英文数字典 100% 补齐产品经理锁定的 3 条字典`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/isolatedNodesPruning.test.mjs` :: `仅当 analysis.prunedNodeCount > 0 时条件渲染提示条`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/isolatedNodesPruning.test.mjs` :: `卡片内部包含独立操作按钮，携带 nodrag 与 stopPropagation 冒泡拦截`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/isolatedNodesPruning.test.mjs` :: `孤立节点的添加、修改或删除不改变 workflowHash（哈希一致性）`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/isolatedNodesPruning.test.mjs` :: `完全孤立无连线图做好边界兼容，零异常并保留兼容活跃态`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/isolatedNodesPruning.test.mjs` :: `引入 useT 并消费 wizard.step2.pruneNotice.bar`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/isolatedNodesPruning.test.mjs` :: `提示条插值替换行为符合预期`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/isolatedNodesPruning.test.mjs` :: `根容器彻底移除 nodrag，解除卡片主体拖拽阻断`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/isolatedNodesPruning.test.mjs` :: `根容器移除直接绑定的 onClick / onKeyDown / role / tabIndex，允许冒泡选择与位移`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/isolatedNodesPruning.test.mjs` :: `独立验证 computeReverseReachability 算法函数闭包能力`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/isolatedNodesPruning.test.mjs` :: `识别有效终点（排除入度为 0 且出度为 0 的纯孤立节点）并正确计算剪枝节点`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/isolatedNodesPruning.test.mjs` :: `遵循现代 SaaS 极简规范，中性微弱底色，零感叹号`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/publishWizard.test.mjs` :: `T03.1: Analysis correctly extracts root vs downstream inputs and category suggestion`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/publishWizard.test.mjs` :: `T03.2: Generates strictly valid ApplicationManifest from exposed inputs`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/publishWizard.test.mjs` :: `T03.3: Dispatches omnimux-app-tabs-changed and omnimux-app-open events upon publish`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/publishWizard.test.mjs` :: `T03.4: Category is restricted to strictly video | image | audio (no agent)`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/publishWizard.test.mjs` :: `T03.5: Prevents scroll jitter and canvas pan propagation in modal and Step 2 container`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/publishWizard.test.mjs` :: `T03.6: Keeps author-fixed candidates out of the form and inside the fixed summary`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/publishWizard.test.mjs` :: `T03.6: PublishWizardModal 源码契约支持同名冲突检测、覆盖确认弹窗与 isUserOverridden 标记`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/publishWizard.test.mjs` :: `T03.7: Publish flow feeds every candidate to the form generator so the fixed summary survives`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/publishWizard.test.mjs` :: `T03: Canvas Workflow Publishing Wizard & Tab Dispatch`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/topologyAnalyzer.test.mjs` :: `T01.1: Computes InDegree and OutDegree correctly across linear and branching graphs`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/topologyAnalyzer.test.mjs` :: `T01.2: Root nodes (inDegree === 0) default to mandatory core inputs (isExposed: true, isRequired: true)`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/topologyAnalyzer.test.mjs` :: `T01.3: Non-root nodes (inDegree > 0) default to unexposed and extract unwired slots & parameters`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/topologyAnalyzer.test.mjs` :: `T01.4: Derives correct category suggestion based on terminal nodes`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/topologyAnalyzer.test.mjs` :: `T01.4b: Returns null category when no terminal node exposes a media materialType`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/topologyAnalyzer.test.mjs` :: `T01.5: Computes deterministic workflowHash for graph topology`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/topologyAnalyzer.test.mjs` :: `T01.6: generateFormConfig builds valid RestrictedJsonSchema, fieldMappings, and demoSnapshot`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/topologyAnalyzer.test.mjs` :: `T01.7: Candidate grouping and recommended defaults follow the approved exposure rules`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/publish/topologyAnalyzer.test.mjs` :: `T01.8: Internal params never reach the form or the fixed summary`
- `plugins/plugins/omnimux-workflow/src/client/projects/appTab.test.mjs` :: `PublishWizardModal.tsx: 源码契约在发布成功后调度打开 AppTab`

专属旧向导的同名排他检测随向导退役。已有覆盖应用的归属、编辑和恢复默认测试继续运行。

- `plugins/plugins/omnimux-workflow/src/client/projects/appLibrary.test.mjs` :: `checkAppNameConflict: 同名排他性与冲突判定`
- `plugins/plugins/omnimux-workflow/src/client/projects/appLibrary.test.mjs` :: `匹配官方预置应用名称时返回 hasConflict: true 且 isBuiltin: true`
- `plugins/plugins/omnimux-workflow/src/client/projects/appLibrary.test.mjs` :: `匹配本地已发布的自建应用名称`
- `plugins/plugins/omnimux-workflow/src/client/projects/appLibrary.test.mjs` :: `名称大小写不敏感且去除首尾空格`
- `plugins/plugins/omnimux-workflow/src/client/projects/appLibrary.test.mjs` :: `无同名应用时返回 hasConflict: false`
- `plugins/plugins/omnimux-workflow/src/client/projects/appLibrary.test.mjs` :: `正在编辑自身应用时传入 currentAppId 排除自身，不报冲突`
- `plugins/plugins/omnimux-workflow/tests/app-override-and-upgrade-defense.e2e.test.mjs` :: `E2E: 场景 1 - 同名排他性检测与覆盖冲突判定`
