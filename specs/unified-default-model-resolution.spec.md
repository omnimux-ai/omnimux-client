# 统一动态默认模型解析链、Agent 目录工具与设置作用域对齐

关联 Issue：#830

## 假设

1. 对话生成工具在用户保持默认「自动」且未显式传入 `model` 时落入硬编码旧模型（如 `gpt-image-2.5`），根因是 `execution-plan.js` 仅在 `current?.[defaultField]` 非空时才读取 `buildModelCatalog().defaults`，未设配置时跳过实时网关快照直接退回 `DEFAULT_MEDIA` 硬编码常量。将全部生成默认收敛到无环模块 `default-model.js`，由 `execution-plan.js`、`list.js`、`route.js` 共用，并清除静态硬编码，即可随网关快照实时切换并在新未知模型上架时无缝生效。
2. 当用户手动锁定具体模型而网关后续下架该模型时，运行态必须拒绝静默扣费并抛出 `omnimux-model-unavailable`（附替代候选与设置指引），只有处于「自动」时才跟随网关与能力/默认线路/低价确定性兜底。
3. 提供按需只读目录工具 `omnimux_models_list`（零常驻系统提示词增量），并清理 `mount.js` 中的旧模型列举，可消除 Agent 盲区且不破坏 Prompt Cache；同步更新 `ModelsSettingsCard` 作用域文案与「自动（当前：<模型>）」预览、`omnimux-workflow` 策略/应用/预设节点、`omnimux-influencer` 角色默认优先级及跨插件 CI 门禁，可消除多真源分裂。

## 证伪方式

- 在隔离工作树运行 `node --test plugins/plugins/omnimux/src/catalog/default-model.test.js` 与 `node --test plugins/plugins/omnimux/src/catalog/models-tool.test.js`：若「自动」态下移除旧模型并只上架全新模型时 `resolveExecutionPlan` 仍落入旧模型或报错、网关省略 `defaults` 时未能按可用默认线路与低价确定性收敛、手动锁定下架模型未拦截、或 `omnimux_models_list` 未返回实时目录与默认状态，则假设被证伪。
- 在隔离工作树运行 `corepack pnpm --dir plugins run verify:cross-plugin-models && node --test plugins/scripts/verify-cross-plugin-model-alignment.test.mjs`：若跨插件门禁仍允许非空静态默认模型硬编码，或在模拟未知新模型换代快照下 `buildModelCatalog`、`readCanvasCatalog` 与 `resolveExecutionPlan` 不一致，则假设被证伪。
- 在真实无头浏览器运行设置页与 AppTab 验证：若亮/暗主题、打开态下拉、已下架警告或窄屏下出现排版溢出、缺失「自动（当前：...）」预览，或预置应用去除硬编码 `data.model` 后隐藏了模型选择器，则假设被证伪。

## 验收

1. `DEFAULT_MEDIA.providers.omnimux.models`（`image`/`video`/`audio`）、`catalog-defaults.json` 生成项、`DEFAULT_MEDIA_MODELS`、`schema.js` 默认媒体项、`CANVAS_GENERATION_POLICY`、`appTabWidgets.js` 与 `presetWorkflows.js` 视频节点均无硬编码默认生成模型（语音识别 `whisper-1` 等明确豁免项按范围保留）。
2. `resolveCatalogDefaultModel`、`buildModelCatalog`、`resolveExecutionPlan` 与 `resolveMediaRoute` 共用同一解析链；网关下架旧模型并切换全新未知模型时无需修改客户端代码即可自动命中新模型；手动锁定已下架模型时显式拦截并给出替代候选。
3. `omnimux_models_list` 注册生效且已登记 `dsh.manifest.json`、工具契约清单与上下文预算基线；`omnimux_*_submit` 的 `model` 参数不再枚举旧模型。
4. 插件模型配置页面清晰表述全局作用域（「默认模型」），「自动」选项展示实时生效模型名，浏览器双主题、打开态与窄屏验收通过。
5. 跨插件模型对齐门禁与全部受影响插件测试、类型检查、契约门禁及双向回归验证全部通过。

## 回归验证

### 未配置默认模型时 execution-plan 短接绕过实时网关快照

- 输入范围：用户设置 `defaultImageModel` / `defaultVideoModel` / `defaultAudioModel` 为未配置（空字符串或 `'auto'`）及手动锁定下架模型两类场景；请求未显式传入 `model`；当前网关快照下架旧模型并发布全新未知模型 `future-image-9.0`，或请求指定需按 `operation`（如 `voice_clone`）匹配的生成操作。
- 性质：官方渠道省略 `model` 时，`resolveExecutionPlan` 必须复用统一解析链：自动态跟随实时网关切换且优先匹配具备目标 `operation` 的在售模型；手动锁定已下架模型时显式抛出 `omnimux-model-unavailable` 并给出推荐候选，禁止静默回退旧模型。
- 属性用例：`plugins/plugins/omnimux/src/catalog/default-model.test.js`
- 撤回后失败：临时撤回 `plugins/plugins/omnimux/src/media/execution-plan.js` 修复后运行 `node --import ./scripts/test-network-guard.mjs --test src/catalog/default-model.test.js` 失败（3/5 失败，退出码 1）：未设 `defaultImageModel` 时返回静态 `'gpt-image-2.5'` 而非 `'future-image-9.0'`；锁定已下架 `'gpt-image-2.5'` 时未抛出 `'omnimux-model-unavailable'`（`Missing expected exception`）；自动态请求 `'voice_clone'` 时仍返回不支持该操作的 `'suno'` 而非 `'indextts-2'`。
- 恢复后通过：恢复 `plugins/plugins/omnimux/src/media/execution-plan.js` 修复后运行同命令全部通过（5/5 通过，0 失败，退出码 0）。

## 旧标准变更

由于本次重构消除了所有生成式默认模型的静态硬编码、改为「自动跟随实时网关 + 用户锁定下架时显式拒绝 `omnimux-model-unavailable`」，并新增只读工具 `omnimux_models_list`，下列既有测试断言与静态基线按新契约同步更新：

- `plugins/plugins/omnimux-workflow/src/client/projects/appTabWidgets.test.mjs` :: `falls back to seedance-2.0 when appId is generic/custom but workspaceId matches creatify or builtin (isolated test for workspaceId)`
- `plugins/plugins/omnimux-workflow/src/client/projects/appTabWidgets.test.mjs` :: `falls back to seedance-2.0 when snapshot.nodes is missing but appId or workspaceId contains creatify`
- `plugins/plugins/omnimux-workflow/src/client/projects/appTabWidgets.test.mjs` :: `prioritizes image category over creatify or builtin keywords (issue #2647 review item 2)`
- `plugins/plugins/omnimux-workflow/src/client/projects/appTabWidgets.test.mjs` :: `resolves gpt-image-2.5 for image category when nodes are empty`
- `plugins/plugins/omnimux-workflow/src/client/projects/appTabWidgets.test.mjs` :: `returns true for a legacy preset generation node identified by its persisted model`
  - 原期望：无目录传入时硬编码返回 `seedance-2.0` / `gpt-image-2.5`。
  - 变更理由：移除硬编码兜底，改由 `catalog.defaults.*` 动态注入；未传目录时返回 `null`，同时补充无 `data.model` 预设节点的识别覆盖。
- `plugins/plugins/omnimux-workflow/src/shared/generationPolicy.hub.test.mjs` :: `compatible recent manual preferences win only for new nodes and are never rewritten (#3312)`
- `plugins/plugins/omnimux-workflow/src/shared/generationPolicy.hub.test.mjs` :: `missing policy models fall back only to real remaining rows for all four outputs (#3312)`
- `plugins/plugins/omnimux-workflow/src/shared/generationPolicy.hub.test.mjs` :: `operation recommendations cannot impersonate a model preference or override an explicit operation (#3312)`
  - 原期望：`CANVAS_GENERATION_POLICY.video/audio.defaultModelId` 硬编码为 `seedance-2-5` / `suno`。
  - 变更理由：策略种子已置空，目录投影失效时按首个就绪可选行（`minimax-h3-video` / `indextts-2`）兜底，并将偏好断言独立映射到 `row.preferred`。
- `plugins/plugins/omnimux-workflow/src/shared/generationPolicy.test.mjs` :: `new nodes use compatible manual preference, then type default, then curated order`
  - 原期望：默认被移除时回退硬编码种子 `GEMINI`。
  - 变更理由：策略默认种子已置空，按可见列表顺序选择首个可选行 `CLAUDE`，并新增静态置空断言。
- `plugins/plugins/omnimux-workflow/src/shared/validation/strictNodeModelTypes1783.test.mjs` :: `*`
  - 原期望：动态循环读取 `CANVAS_GENERATION_POLICY[kind].defaultModelId`。
  - 变更理由：策略默认种子已置空（`""`），将动态循环展开为等价具名静态用例并使用静态夹具 ID 验证完全一致的准入与 fail-closed 行为。
- `plugins/plugins/omnimux-workflow/tests/app-edit-and-fork-flow.e2e.test.mjs` :: `E2E: 场景 7 - 官方预设工程与历史遗留拓扑在副本创建时自愈连线 Handle (out/in) 且模型层级与卡槽合规 (Issue #2648)`
  - 原期望：官方预设节点持久化 `"model": "seedance-2.0"`。
  - 变更理由：官方预设节点已去除硬编码模型 ID，改为声明 `selectedTool === 'omnimux_video_submit'` 并断言无硬编码模型。
- `plugins/plugins/omnimux/src/catalog/contract/dispositions.test.js` :: `catalog-defaults.json: byOperation values are canonical with existing ops (D7)`
- `plugins/plugins/omnimux/src/catalog/project.test.js` :: `real specs: buckets derive only from output.type of listed ops`
  - 原期望：`catalog-defaults.json` 与 `dto.defaultsByOperation` 包含静态 `chat`/`text_to_image`/`text_to_video`/`text_to_music`。
  - 变更理由：静态默认值契约只保留能力缝隙豁免项 `speech_to_text: 'whisper-1'`，生成类默认值由 `resolveCatalogDefaultModel` 动态解析。
- `plugins/plugins/omnimux/src/config.test.js` :: `parseHubConfig fills brand and the OmniMux media row and default gate`
  - 原期望：`DEFAULT_MEDIA.providers.omnimux.models` 硬编码 `seedance-2-5`/`gpt-image-2.5`/`suno`。
  - 变更理由：生成式媒体默认配置置为空字符串（仅 `stt` 保留 `'whisper-1'`），改由统一解析链动态确定。
- `plugins/plugins/omnimux/src/host/apply.test.js` :: `registers all 55 tools and every provided seam by default`
- `plugins/plugins/omnimux/src/host/apply.test.js` :: `registers media, text, identity, attachments, and catalog seams in a stable order`
  - 原期望：共注册 55 个工具，不含 `omnimux_models_list`。
  - 变更理由：新增按需只读目录工具 `omnimux_models_list`，注册工具总数更新为 56。
- `plugins/plugins/omnimux/src/media/candidate-intent-constraints.test.js` :: `3312: the direct HTTP planner preserves current official Config defaults when saved defaults are invalid`
- `plugins/plugins/omnimux/src/settings/omitted-model-defaults.test.js` :: `3312: invalid saved defaults fall back to legal fixed catalog models and all four public executors remain usable`
- `plugins/plugins/omnimux/src/settings/omitted-model-defaults.test.js` :: `3312: omitted image model keeps legal environment and current Config priority over saved or invalid defaults`
- `plugins/plugins/omnimux/src/settings/omitted-model-defaults.test.js` :: `3312: omitted official audio refuses delisted saved TTS and uses the listed music default; explicit delisted Seed Audio stays blocked`
- `plugins/plugins/omnimux/src/settings/omitted-model-defaults.test.js` :: `3312: omitted official image refuses delisted saved Flare and routes the listed default without overriding an explicit image model`
- `plugins/plugins/omnimux/src/settings/omitted-model-defaults.test.js` :: `3312: omitted official video refuses delisted saved MiniMax while explicit Seedance remains unchanged`
  - 原期望：用户保存了已下架/无效模型时静默回退默认模型继续生成、或未列出的环境变量静默回退。
  - 变更理由：遵循产品裁决 A：手动锁定下架模型时显式拒绝（HTTP 400 / `omnimux-model-unavailable` + 推荐候选）绝不静默误扣费；仅在「自动」态跟随实时网关；未列出/受限环境变量保持 fail-closed 拦截。
- `plugins/scripts/verify-cross-plugin-model-alignment.test.mjs` :: `baseline repository contracts pass cross-plugin model alignment verification`
  - 原期望：`whitelistModelsChecked === 5`、`templateModelsChecked === 2`。
  - 变更理由：画布静态白名单清零（`whitelistModelsChecked === 0`）、预设模板清理硬编码视频模型（`templateModelsChecked === 1`），并新增静态置空与动态换代一致性不变量校验（`dynamicDefaultsChecked >= 8`）。
