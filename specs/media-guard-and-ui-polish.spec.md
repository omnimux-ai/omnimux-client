# media-guard-and-ui-polish

关联工单：#1869

## 调研依据与范围说明

- 属 L1 局部缺陷修复与既有契约对齐（无新架构选型、无新公共协议、无新增依赖），直接基于当前仓库 `submit-guard`、`runtime-guard`、`chat-media-tail-styles` 与 `workbench_open_tab` 实现做最小闭环修复。
- 实测排除项：右侧「图像生成」画布视图已使用 `max-width: 100%; max-height: calc(100vh - 120px); object-fit: contain`，此前截图中仅见瓶身中段系验收脚本误点了智能体生成的标签局部裁切图，故不改动 `MediaViewerTab` 缩放逻辑。

## 目标与验收标准

1. **消除同族生图模型报错互相推荐死循环，兼容 Contract v2 `image_edit` → `image_to_image`**
   - `admitOperation` 在精确 `id` 与 `aliases` 均未命中、且原始入参为 `image_edit` 时，若模型声明了 `image_to_image`，直接回落匹配到 `image_to_image`。
   - `OPERATION_NOT_ON_MODEL` 错误消息与 `details.declaredOperations` 列明当前模型实际支持的操作列表，避免模型盲猜。
   - `findReadySameFamilyModels` 在 `requireExactOperation: true`（适用于 `OPERATION_NOT_ON_MODEL`；保留退役模型 `IMPLEMENTATION_UNAVAILABLE` 的既有替代推荐契约）下绝不返回同样不支持目标操作的同族模型，彻底杜绝 A ↔ B 往返推荐。
   - `omnimux_image_submit` 的 `operation` 参数说明改为列明 `text_to_image, image_to_image, multi_reference`。
2. **付费媒体单次生成与已报价工作流弹出交互式审批确认卡**
   - `createRuntimeSecurityGuard` 新增 `confirmPaidMedia?: boolean`（默认 `false` 兼容底层阈值单测），`host/apply.js` 显式传入 `confirmPaidMedia: true`。
   - 单次已报价且预估积分 `> 0` 的 `omnimux_image_submit` / `omnimux_video_submit` / `omnimux_audio_submit` 与 `workflow_run` 弹出审批确认卡（`riskKind: 'media-cost'`），支持按会话勾选记住小额同类授权。
   - 小额授权键与大额/批量授权键严格隔离（`media-gen-single:<cap>` vs `media-gen:<cap>`、`workflow-run-single` vs `workflow-run`），记住小额授权后仍对批量（`>= 4`）、超阈值（`> 50` 积分）、未知报价、跨能力与跨会话重新弹卡。
   - `dry_run: true`、`task_id` / `task_ref`、`execution_id`、`free` 工作流与 `byok` 通道保持豁免。
3. **对话气泡单图卡片保留原比例完整展示**
   - `.omx-chat-media-tail__card` 改为自适应宽度（`flex: 0 1 auto; width: fit-content; max-width: 100%`）。
   - 单卡直接子图/视频（`.omx-chat-media-tail__card > .omx-chat-media-tail__img` / `__video`）改为 `width: auto; height: auto; max-width: 100%; max-height: min(360px, 48vh); object-fit: contain`，不再强制裁切成 `180px` 横条。
   - 多图网格 `.omx-chat-media-tail__grid` 保持等高卡片展示不变。
4. **`workbench_open_tab` 支持按需展开收起的右侧栏**
   - `workbench_open_tab` 新增可选参数 `expandIfCollapsed: boolean`（默认 `false`），工具提示词补充「仅在用户明确要求打开工作台页面或画布且右侧栏收起时传 `true`」。
   - Host `workbench/tools.js` 与客户端 `events-client.js` 透传 `expandIfCollapsed: true` 时跳过 `panel-collapsed` 拦截，复用 `sidebar-controller.js` 现有 `toggleExpanded()` 展开逻辑。
   - `auto: true` 被动切页及未传/传 `false` 的调用继续严格遵守收起不打扰守卫。

## 回归验证

### 同族生图模型报错互相推荐死循环与 image_edit 兼容

- 输入范围：同族 Contract v2 模型（如 `nano-banana-3` 与 `nano-banana-2-lite`，仅声明 `text_to_image` 与 `image_to_image`）、声明 `multi_reference` 的模型（`gpt-image-2.5`）、退役模型（`minimax-h3#end_frame`）与实时快照全部模型和操作组合。
- 性质：`OPERATION_NOT_ON_MODEL` 拒绝时仅推荐同样声明目标操作的同族模型（均不支持则返回空），同时返回 `declaredOperations`；`image_edit` 在仅声明 `image_to_image` 的模型上直接回落至 `image_to_image`，在声明 `multi_reference` 的模型上维持原映射；退役模型 `IMPLEMENTATION_UNAVAILABLE` 保留 `minimax-h3-video` 替代推荐契约。
- 属性用例：`plugins/plugins/omnimux/src/catalog/contract/submit-guard/admission-alternative.test.js`
- 撤回后失败：在内存临时撤回 `guard.js` 的 `requireExactOperation` 判定后运行 `node --test plugins/plugins/omnimux/src/catalog/contract/submit-guard/admission-alternative.test.js`，断言失败（`revert_failed=true`）。
- 恢复后通过：恢复同一代码后运行相同测试命令，8/8 用例全部通过，退出码为 0。

### 单次付费媒体直出与已报价工作流审批确认卡

- 输入范围：`confirmPaidMedia: true` 下 `omnimux_image_submit`、`omnimux_video_submit`、`omnimux_audio_submit` 与 `workflow_run`（含小额已报价、批量 `>= 4`、高额 `> 50` 积分、未知价、跨会话、跨能力、`dry_run`/`task_id`/`task_ref`/`execution_id`/`free`/`byok` 豁免）。
- 性质：单次已报价且预估积分 `> 0` 的调用均弹出 `media-cost` 确认卡；小额授权键（`media-gen-single:<cap>` 与 `workflow-run-single`）与大额/批量授权键隔离，记住小额授权后仍拦截批量、高额、未知价、其他能力与其他会话；`host/apply.js` 显式传入 `confirmPaidMedia: true`。
- 属性用例：`plugins/plugins/omnimux/src/tools/runtime-guard.test.js`
- 撤回后失败：在内存临时将 `runtime-guard.js` 的 `confirmPaidMedia` 强制置为 `false` 后运行 `node --test plugins/plugins/omnimux/src/tools/runtime-guard.test.js`，断言失败（`revert_failed=true`）。
- 恢复后通过：恢复同一代码后运行相同测试命令，全部用例通过，退出码为 0。

### 对话气泡单图卡片比例裁切

- 输入范围：`1:1`（`2048×2048`）、`9:16`（`800×1400`）、`16:9`（`1200×765`）单图卡片、多图网格与 `390px` 窄屏、亮暗双主题。
- 性质：单卡采用 `width: fit-content; max-width: 100%` 与 `height: auto; max-height: min(360px, 48vh); object-fit: contain`，实测渲染分别为 `360×360`、`206×360`、`360×230`，`390px` 视口无横向溢出；多图网格维持 `140px` `cover` 不变；悬停「画布」胶囊按钮受 `max-width: calc(100% - 20px)` 约束不溢出。
- 属性用例：`plugins/plugins/omnimux/src/client/attachments/assistantMessageMediaEnhancer.test.ts`
- 撤回后失败：在内存临时将 `chat-media-tail-styles.js` 单图规则改回 `height: 180px; object-fit: cover;` 后运行 `node --test plugins/plugins/omnimux/src/client/attachments/assistantMessageMediaEnhancer.test.ts`，断言失败（`revert_failed=true`）。
- 恢复后通过：恢复同一代码后运行相同测试命令，全部用例通过，退出码为 0。

### workbench_open_tab 按需展开收起的右侧栏

- 输入范围：`expandIfCollapsed` 缺省、`false`、`true` 与收起状态的 `sidebarRight`（`isExpanded() === false`）。
- 性质：缺省与 `false` 严格保持 `panel-collapsed` 不打扰守卫；`expandIfCollapsed: true` 穿透 Host 并将参数透传到 RPC，配合客户端调用 `toggleExpanded()` 展开右栏。
- 属性用例：`plugins/plugins/omnimux/src/workbench/tools.test.js`
- 撤回后失败：在内存临时去掉 `workbench/tools.js` 中对 `expandIfCollapsed` 的放行条件后运行 `node --test plugins/plugins/omnimux/src/workbench/tools.test.js`，断言失败（`workbench_tools_revert_failed=true`）。
- 恢复后通过：运行 `node --test plugins/plugins/omnimux/src/workbench/tools.test.js`，15/15 用例全部通过，退出码为 0。

### events-client 透传 expandIfCollapsed 且阻止 auto 展开

- 输入范围：`panelOpen: false` 下 `expandIfCollapsed: true`、`auto: true` 且 `expandIfCollapsed: true` 以及默认缺省 RPC 载荷。
- 性质：仅在非 `auto` 且 `expandIfCollapsed === true` 时穿透 `collapsedTarget` 并调用 `wb.open`；`auto: true` 即使携带 `expandIfCollapsed: true` 仍拒绝为 `panel-collapsed`。
- 属性用例：`plugins/plugins/omnimux/src/client/events-client.test.js`
- 撤回后失败：在内存临时撤回 `events-client.js` 中 `expandIfCollapsed !== true` 后运行 `node --test plugins/plugins/omnimux/src/client/events-client.test.js`，断言失败（`revert_failed=true`）。
- 恢复后通过：恢复同一代码后运行相同测试命令，全部用例通过，退出码为 0。

## 联合验证与兄弟路径排查

- 兄弟路径排查：同步覆盖 `effectiveImage` 与标准 `guardSubmit` 分支、`omnimux_image_submit` 工具参数说明（`media/mount.js`）、图片/视频/音频单次直出与工作流入口、单卡直接子视频与多图网格隔离，以及 `WORKBENCH_VIEWPORT_PROMPT` 与工具契约清单文档。
- 联合验证命令结果：`build:all` 15/15 插件成功；定向单测 75/75 通过；`verify-gate-mutations.mjs` 5/5 killed；`verify:tools`（251 工具）、`test-agent-tools.mjs --all --budget`、`verify:model-contracts`（21/21）、`catalog:snapshot:check`、`verify:dsw-tokens`、`guard:popover` 全部通过。
