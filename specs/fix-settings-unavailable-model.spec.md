# 规格：修复设置页已下架默认模型状态机与引导脚本死模型硬编码

关联工单：#730

## 目标

解决用户配置中仍保留已下架/不可用默认模型（例如历史 `minimax-h3`）时，插件设置页出现的四处体验与状态机缺陷，并清除隔离环境引导脚本中遗留的已下架模型硬编码：

1. 不静默改写或删除用户已保存的配置，不在候选池重新暴露已下架模型，但将失效选项的文案从令人费解的 `(待确认)` 改为使用型号友好名 + `（已不可用）` 且设 `disabled: true` 不可重选。
2. 消费 `/omnimux/model-catalog` 返回的 `defaultsMeta` / `defaults`，在失效行下方展示单行明确提示，告知当前新建节点实际自动回退使用的在架模型，引导用户重选或恢复默认。
3. 将目录请求拆分为 `loading` / `error` / `ready` 三态：加载中与请求失败不再误标失效；当目录就绪但所选模型已下架（或无上架模式）时，「默认模式」行展示「所选模型不可用」，不再误显示「加载模型列表…」。
4. 同步修复兄弟路径 `ScenarioSelection.jsx`（仅对 `saveState === 'pending'` 的 BYOK 渠道保留「待确认」，已移除/失效渠道标「已不可用」并禁用）。
5. 移除 `plugins/scripts/test-env-bootstrap.mjs` 中硬编码的 `defaultVideoModel: 'minimax-h3'`。

## 研究与对标

- **同插件既有先例**：`plugins/plugins/omnimux/src/client/RuntimeModeSection.jsx` 对本地 CLI 已退役模型已采用 `runtime.retiredModelChoice`（`{model}（不可用）`）并标记 `disabled: true`，避免用户切走后再次误选同一死模型。
- **同仓库画布先例**：`plugins/plugins/omnimux-workflow/src/canvas/i18n/dict.zh.ts` 对未知或下架模型使用「此模型已不可用，请选择其他模型」；目录解析层 `plugins/plugins/omnimux/src/catalog/list.js` 已输出 `defaultsMeta[kind].modelId` 与 `needsConfirmation`，但设置 UI 层一直未读取。
- **契约与取舍**：保留 `provider-config-state.test.js`（F5 用例）确立的「只读设置页不静默写入、保留用户历史字段可见」底线，不采取隐式抹除用户配置或隐藏覆盖态的方案；而是用清晰的状态机区分「加载中 / 加载失败 / 确认已不可用」并给出当前实际回退模型。

## 新用户基线

- 新用户首次安装并登录后，无历史 `defaultVideoModel` 等用户级覆盖，所有模型与模式设置默认遵循目录推荐（「自动（按目录推荐）」与在架默认模式），不依赖开发机私有配置、本地代理或历史模型别名。
- 隔离测试环境经 `test-env-bootstrap.mjs` 启动后，初始 `settings.yaml` 不再写入已下架的 `defaultVideoModel: 'minimax-h3'`，开箱即用目录推荐视频模型。
- 当老配置或手工配置携带已下架模型时，界面在保持用户原配置只读不变的前提下，明确展示「已不可用」、当前自动生效的回退模型与可操作恢复路径，不展示虚假加载态。

## 范围与契约

1. **纯状态推导模块（`plugins/plugins/omnimux/src/client/model-settings-state.js`）**
   - `isSelectableCatalogRow(row)`：过滤 `selectable === false` 或显式非 `'ready'` 的 `executionStatus` 条目，兼容精简测试行。
   - `findCatalogModel(catalog, modelId)` / `displayModelLabel` / `displayOperationLabel`：优先从 `catalog.models`（支持 `aliases`）解析友好展示名（如 `minimax-h3` → `MiniMax H3`），未收录的旧 ID 回退原串。
   - `resolveModelRowState` / `resolveModeRowState` / `resolveToolRowState`：
     - `loading`：禁用下拉、占位为 `models.loading`，不生成 `unavailable` 选项与提示。
     - `error`：保留已有值只读展示，禁用下拉、占位为 `models.loadFailed`，不误标 `unavailable`。
     - `ready`：基于当前 `stored`（含草稿值）对比可选集合；若不在可选集合内，追加 `{ value: stored, label: `${displayLabel} (${t('models.unavailable')})`, disabled: true }`，模型行消费 `catalog.defaultsMeta[metaKey]?.modelId || catalog.defaults?.[metaKey]` 生成回退提示；模式行在目录就绪且无可选模式时统一使用占位 `models.modeUnavailable`（「所选模型不可用」）。
2. **界面与样式（`ModelsSettingsCard.jsx`、`ScenarioSelection.jsx`、`locales.js`、`styles.js`）**
   - `ModelsSettingsCard` 使用原子 `catalogState = { status, data }`，仅新增 `.omnimux-models-card__row--with-note`、`.omnimux-models-card__row-main` 与 `.omnimux-models-card__row-note`（使用 `--dsw-alias-state-warn-label`），不影响共用 `.omnimux-models-card__row` 的兄弟面板。
   - `ScenarioSelection` 区分 `saveState === 'pending'` BYOK（`待确认`）与失效渠道（`已不可用` + `disabled: true`）。
3. **引导脚本清理（`plugins/scripts/test-env-bootstrap.mjs`）**
   - 移除 `initialSettings.omnimux.defaultVideoModel = 'minimax-h3'`。

## 假设

1. 将目录状态显式拆分为 `loading` / `error` / `ready` 并抽离无副作用纯状态机后，设置卡片能够准确区分加载中、加载失败与模型下架，既满足不静默修改已保存偏好的 F5 只读契约，又能展示型号友好名与真实回退模型，且彻底消除「默认模式」卡在 `加载模型列表…` 的假加载态。
2. 当用户在本地草稿点击「恢复默认」或切换到在架模型时，以当前表单状态实时重新评估可用性，可在未提交保存前立即消除不可用告警并解锁「默认模式」下拉选择，保存后与服务端持久化状态完全一致。
3. 移除 `test-env-bootstrap.mjs` 的 `defaultVideoModel: 'minimax-h3'` 硬编码不会破坏其他隔离启动测试与 QA 引导路径，并使隔离环境启动后即采用在架推荐视频模型。

## 证伪方式

以下任一情况即证伪上述假设：
1. 在目录加载中（`loading`）或目录请求失败（`error`）时，界面将已保存模型标为 `(已不可用)`，或在目录就绪但所选模型已下架时「默认模式」仍显示 `加载模型列表…`。
2. 已下架模型（如 `minimax-h3`）在 `ready` 态仍显示 `(待确认)`、未设为 `disabled: true`、未展示 `MiniMax H3` 友好名与回退模型提示，或导致打开设置页产生非预期配置写入。
3. 点击「恢复默认」或切换为在架模型后，告警提示未清除或「默认模式」仍被锁定在不可用态。
4. `ScenarioSelection` 中非 `pending` 的失效渠道仍显示 `待确认` 且允许用户选中；或 `test-env-bootstrap.mjs` 初始化的 `settings.yaml` 仍包含 `defaultVideoModel: 'minimax-h3'`。
5. `build:all`、`omnimux` 测试集、`provider-config-state.test.js`、`models-settings-default-mode.e2e.test.mjs`、`test-env-bootstrap*.test.mjs`、`lint:i18n`、`verify:product-baseline`、`verify:dsw-tokens` 或 `test:ui` 任一失败。

## 回归验证

### 模型设置状态机与模式占位符（ModelsSettingsCard）

- 输入范围：目录状态处于 `loading`、`error`、或 `ready` 且用户配置保存已下架模型（如 `minimax-h3`，配合 `defaultsMeta` 回退到在架模型 `seedance-2-5`）与无显式默认模式，以及点击「恢复默认」消除覆盖态后的交互路径（同步配合 `plugins/plugins/omnimux/src/client/model-settings-state.test.js` 的 4 条 `fast-check` 属性用例覆盖任意随机模型 ID、别名及三态组合）。
- 性质：目录请求失败时不误标 `(已不可用)`，禁用控件并显示 `模型列表加载失败`；目录就绪但所选模型不在可选列表时保留原配置只读可见，展示友好型号名 + `（已不可用）` 且菜单项设为 `disabled: true`，消费 `defaultsMeta` 提示自动回退模型，模式行显示 `所选模型不可用` 而非 `加载模型列表…`；点击「恢复默认」后告警清除且模式行恢复可选，打开页面不产生配置写入（`writes === 0`）。
- 属性用例：`plugins/plugins/omnimux/tests/e2e/models-settings-default-mode.e2e.test.mjs`
- 撤回后失败：仅撤回 `ModelsSettingsCard.jsx` 核心修复后运行 `node --test plugins/plugins/omnimux/tests/e2e/models-settings-default-mode.e2e.test.mjs`，第 3 条断言 `unavailableOption?.textContent` 失败（实际返回 `'minimax-h3 (runtime.needsConfirmation)'` 而非 `'MiniMax H3 (已不可用)'`），目录 503 失败用例下拉 `disabled` 实际为 `false` 而非 `true`。
- 恢复后通过：恢复修复后运行 `node --test plugins/plugins/omnimux/tests/e2e/models-settings-default-mode.e2e.test.mjs` 与 `node --test plugins/plugins/omnimux/src/client/model-settings-state.test.js`，分别 5/5 与 4/4 全绿通过（退出码 0）。

### 场景绑定与真实控件渲染（ScenarioSelection / Chrome DOM 探针）

- 输入范围：在真实 `dsh-ui-kit` 与无头 Chrome DOM 中渲染 `ModelsSettingsCard` 与 `ScenarioSelection`，覆盖 F5 未知模型、F6 `minimax-h3` 下架回显、目录 503 失败以及按媒体场景（`image`/`video`/`audio`）渲染 `ScenarioSelection` 时 `channel: 'pending'`（`audio`）、`saveState: 'pending'` BYOK 渠道（`image`）与已移除 `byok:removed` 渠道（`video`）的组合。
- 性质：`ModelsSettingsCard` 在下拉菜单中将 `MiniMax H3 (models.unavailable)` 禁用且展示 `models.unavailableFallback` 提示与 `models.modeUnavailable` 占位符；`ScenarioSelection` 对 `channel: 'pending'` 与 `saveState: 'pending'` BYOK 保留 `runtime.needsConfirmation` 语义，对已移除 BYOK（及遗留未验证 `agent` 配置）展示本地化名称 + ` (models.unavailable)` 且菜单项禁用。
- 属性用例：`plugins/plugins/omnimux/src/client/provider-config-state.test.js`
- 撤回后失败：仅撤回 `ModelsSettingsCard.jsx` 与 `ScenarioSelection.jsx` 核心修复后运行 `node --test plugins/plugins/omnimux/src/client/provider-config-state.test.js`，`F5` 与 `F6` 的模型下拉返回 `'minimax-h3 (runtime.needsConfirmation)'` 而非 `'MiniMax H3 (models.unavailable)'`，`ScenarioSelection` 已移除渠道返回 `'runtime.needsConfirmation'` 而非 `'removed (models.unavailable)'` 且菜单项未禁用（12 条中 5 条失败，退出码 1）。
- 恢复后通过：恢复修复并重放至最新 `main`（含媒体场景裁剪）后运行同一命令 `node --test plugins/plugins/omnimux/src/client/provider-config-state.test.js`，12/12 全绿通过（退出码 0）。

### 引导脚本移除已下架视频模型硬编码（test-env-bootstrap）

- 输入范围：默认 `ui` 隔离测试环境引导流程生成的初始 `settings.yaml`（非 `onboarding`、`freshSmoke: false`）。
- 性质：引导写入的 `settings.omnimux` 保留合法在架文本模型 `defaultTextModel: 'gemini-3.8-flash'`，且不再写入已下架的 `defaultVideoModel: 'minimax-h3'`（`defaultVideoModel === undefined`）。
- 属性用例：`plugins/scripts/test-env-bootstrap.test.mjs`
- 撤回后失败：临时恢复 `plugins/scripts/test-env-bootstrap.mjs` 中的 `defaultVideoModel: 'minimax-h3'` 后运行 `node --test plugins/scripts/test-env-bootstrap.test.mjs`，33 条中 1 条失败（退出码 1）：`default ui isolates environment...` 断言 `settings.omnimux?.defaultVideoModel` 实际为 `'minimax-h3'` 而非 `undefined`。
- 恢复后通过：撤回该硬编码后运行同一命令 `node --test plugins/scripts/test-env-bootstrap.test.mjs`，33/33 全绿通过（退出码 0）。

## 旧标准变更

- `plugins/plugins/omnimux/src/client/provider-config-state.test.js` :: `F5: stored unknown defaults and operations remain visible in the actual dropdown controls`
  - 原断言预期 `'retired-text (runtime.needsConfirmation)'`、`'retired-audio (runtime.needsConfirmation)'`、`'retired-image-op (runtime.needsConfirmation)'`、`'retired-video-op (runtime.needsConfirmation)'`。
  - 变更理由：修复方案将已下架或不可选的已保存模型与模式从误导性的「待确认」（`runtime.needsConfirmation`）收敛为「已不可用」（`models.unavailable`），并保持 F5 只读不静默覆盖的底线（`writes === 0`），因此同步更新期望文案。
- `plugins/plugins/omnimux/src/client/provider-config-state.test.js` :: `F5: unknown saved image and video models remain visible without replacing stored preferences`
  - 原断言预期 `'retired-image (runtime.needsConfirmation)'` 与 `'retired-video (runtime.needsConfirmation)'`。
  - 变更理由：同上，已下架默认模型标注由 `runtime.needsConfirmation` 改为 `models.unavailable`，同时新增 `videoHint` 回退提示断言且保持 `writes === 0`。
