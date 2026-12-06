# 修复 OmniMux 云端账号登录后对话模型列表不显示 OmniMux 模型组

关联工单：#696

## 背景与根因

用户完成 OmniMux Cloud 账号登录并在设置页显示「OmniMux Cloud 已连接」后，输入框和 `/model` 模型选择列表中仅显示本机已登录 CLI 的模型分组（如 Codex），未显示 OmniMux 支持的对话模型列表组。

排查确认共有三层原因叠加：

1. **云端登录态与 `dsh-llm-pi-ai` 凭据断链（主因）**
   - `plugins/plugins/omnimux/cordis.patch.yml` 在 `llm-pi-ai.config.providers.omnimux` 上声明了 `apiKeyEnv: OMNIMUX_API_KEY`。
   - `dsh-llm-pi-ai` 的 `PiAiAdapter.listModels('omnimux')` 会先解析 `apiKeyEnv`；当 `ctx.credentials` 与进程环境中均无该引用时返回 `MISSING_CREDENTIAL` 并向前端返回 `[]`，`session-controller` 随后过滤空分组，导致 `OmniMux` 模型组整体不可见。
   - OmniMux Cloud 设备码登录仅存储控制台 PAT（`OMNIMUX_ACCESS_TOKEN`），而网关 `/v1/chat/completions` 与 `TokenAuth` 仅接受用户 `sk-` API 密钥；即使用户在「个人资料」手动启用过账号密钥，也仅保存在私有的 `OMNIMUX_ACCOUNT_MODEL_KEY_<hash>` 记录中，未同步给 `llm-pi-ai`。
2. **DSH `0.2.2-rc.5` 下 `composerSync` 事件与配置读取接线失效**
   - `plugins/plugins/omnimux/src/host/apply.js` 将 `composerSync` 的事件监听与配置读取锁在旧版 `settings.register` 分支内，在 `SettingsForms`（仅提供 `describe` / `update` / `mutate`）下不会响应目录更新或隐藏列表变化。
   - `listCatalog()` 同样读取 `settingsService.get('omnimux')` 而未回退 `settings.describe()`。
3. **非对话 / 自备模型过滤缺失**
   - 网关 `/api/pricing` 文本分组同时包含可流式对话模型、`selectable: false` 的未核验模型（如 `gemini-4-argon`）以及 `streaming: false` 的非对话路由模型（如 `jev*`），`buildModelCatalog().text` 亦会附加 `source: 'custom'` BYOK 模型。`composeComposerModels()` 需在合成 `providers.omnimux.models` 时过滤这些非对话/非官方条目。

## 方案与安全边界

- 保持 `llm-pi-ai` 的 `providers.omnimux` 路由与 `cordis.patch.yml` 默认 `apiKeyEnv: OMNIMUX_API_KEY` 不变，不修改 `app/deepseek-harness/`，不引入第二条对话路由。
- 新增受管凭据引用 `OMNIMUX_CLOUD_API_KEY` 专用于 OmniMux Cloud 对话路由同步：
  - 显式配置的 `OMNIMUX_API_KEY` / `OMNIMUX_TOKEN`（环境变量或用户凭据库）始终保持最高优先级，云端登录或登出永不覆盖或删除它。
  - 若账号未手动选择过分析密钥，`resolveChatKey()` 仅通过 `GET /api/token/` 按确定性优先级选取既有可用密钥并调用 `POST /api/token/:id/key` 绑定至账号级私有存储；绝不静默调用 `POST /api/token/` 新建云端密钥。
  - 仅当 `providers.omnimux.baseURL` 属于当前官方网关 origin 且 `apiKeyEnv` 为空、`OMNIMUX_API_KEY` 或 `OMNIMUX_CLOUD_API_KEY` 时，才将 `OMNIMUX_CLOUD_API_KEY` 写入 `ctx.credentials` 并切换 `providers.omnimux.apiKeyEnv` 为 `OMNIMUX_CLOUD_API_KEY`。
  - 所有写入前均通过串行互斥锁、单调代际计数器及 `isStillCurrentAccount(userId)` 栅栏校验；登出、401 失效或切换账号时原子恢复 `apiKeyEnv: 'OMNIMUX_API_KEY'` 并清理 `OMNIMUX_CLOUD_API_KEY`。
- 打通 `apply.js` 在 DSH `0.2.2-rc.5` 下的 `syncComposerList()`、`cloudChatSync` 及 `auth/status` / `auth/poll` / `auth/logout` / `auth/model-key` 联动，并在 `composer-list.js` 与设置页复选列表过滤非对话条目。

## 验收标准

- **AC-1 云端登录即刻展示 OmniMux 对话模型组**：登录 OmniMux Cloud 且账号存在可用 `sk-` 密钥（未显式配置 `OMNIMUX_API_KEY`）时，自动绑定托管密钥至 `OMNIMUX_CLOUD_API_KEY` 并更新 `providers.omnimux.apiKeyEnv`，真实 `PiAiAdapter.listModels('omnimux')` 返回 OmniMux 对话模型列表，不再为空。
- **AC-2 已登录账号启动自愈与手动切密钥联动**：应用启动时若本地已登录 OmniMux Cloud（或通过 `/omnimux/auth/status` 确认登录），自动对账并补齐 `OMNIMUX_CLOUD_API_KEY`；在个人资料页切换账号密钥（`POST /omnimux/auth/model-key`）时同步刷新。
- **AC-3 多通道并存与显式凭据优先**：绑定 OmniMux Cloud 路由不得覆盖或删除 `openai-codex` 等 CLI / BYOK 路由；当存在显式 `OMNIMUX_API_KEY` / `OMNIMUX_TOKEN` 时不触发 `/api/token/` 查询且保持 `apiKeyEnv` 为 `OMNIMUX_API_KEY`；当 `providers.omnimux.baseURL` 非官方源或 `apiKeyEnv` 为用户自定义引用时拒绝写入托管凭据。
- **AC-4 登出、401 失效与切号隔离**：登出、身份失效或并发切号时清理 `OMNIMUX_CLOUD_API_KEY` 并将 `providers.omnimux.apiKeyEnv` 恢复为 `OMNIMUX_API_KEY`，并发中撤回/切号不能将旧账号密钥提交至路由。
- **AC-5 对话模型列表过滤与 DSH `0.2.2-rc.5` 同步链路**：`composeComposerModels` 与设置页可见性列表剔除 `source: 'custom'`、`selectable: false` 及 `executionProfile.streaming === false` 模型；在仅提供 `SettingsForms`（无 `register`/`get`）和 `configEditor` 的宿主上，`omnimux/model-catalog-updated` 与 `composerHiddenModels` 变更均能正确写回 `providers.omnimux.models` 并保留 `apiKeyEnv`。
- **AC-6 零可用密钥安全降级**：当账号下不存在可用密钥时，不自动创建云端密钥，维持 `providers.omnimux.apiKeyEnv` 为 `OMNIMUX_API_KEY` 并清理残留托管凭据，且后续状态轮询不再重复扫列表。

## 兄弟路径排查与覆盖边界

- 已排查同类兄弟路径：`catalog/list.js`（`buildModelCatalog().text` 为媒体/画布/内部直连调用方保留完整目录，仅在 `catalog/composer-list.js` 与 `client/ModelsSettingsCard.jsx` 收敛展示清单）、`catalog/composer-sync.js`（兼容 `getSettings`/`getConfigEditor` 动态 getter 与 `(raw, inherited)` 合并，保留 `apiKeyEnv` 与同级 `openai-codex` 等路由）、`auth/http-routes.js`（覆盖 `/omnimux/auth/status`、`POST /omnimux/auth/poll`、`POST /omnimux/auth/model-key`、`POST /omnimux/auth/logout` 与 401 `token-invalid`）、`host/apply.js`（补充 `credentials/reference-updated` 监听 `OMNIMUX_API_KEY` / `OMNIMUX_TOKEN` / `OMNIMUX_ACCESS_TOKEN` / `OMNIMUX_CLOUD_API_KEY`）。
- 未修改 `app/deepseek-harness/`；单元测试以离线桩替代真实网关 `/api/token/` 与真实桌面电子壳生命周期，已另有包级 `@deepseek-ai/dsh-llm-pi-ai` `PiAiAdapter.listModels` 对接脚本校验。

## 回归验证

### 云端登录后托管密钥绑定与对话模型路由同步

- 输入范围：已登录与未登录 OmniMux Cloud 账号、含可用/停用/过期/耗尽的账号 `sk-` 密钥列表、显式 `OMNIMUX_API_KEY`/`OMNIMUX_TOKEN`、非官方 `baseURL`、用户自定义 `apiKeyEnv`、并发 `clear()` 与离线启动（`verified: false`）。
- 性质：存在可用账号密钥且无显式密钥或自定义覆盖时，自动选择既有可用密钥写入 `OMNIMUX_CLOUD_API_KEY`（不调用 `POST /api/token/`）并将 `providers.omnimux.apiKeyEnv` 指向 `OMNIMUX_CLOUD_API_KEY`；登出/401/并发切号原子清理托管凭据并恢复 `OMNIMUX_API_KEY`，始终保留 `openai-codex` 等 CLI 路由。
- 属性用例：`plugins/plugins/omnimux/src/auth/cloud-chat-sync.test.js`
- 撤回后失败：在隔离工作树中暂时撤回 `writeOmnimuxApiKeyEnv` 写入与路由同步逻辑后执行 `node --test plugins/plugins/omnimux/src/auth/cloud-chat-sync.test.js`（隔离 `DSH_HOME`），`AC-1 & AC-2` 断言 `credentials` 写入失败（`undefined !== 'sk-1111...1111'`），`AC-3` 与 `AC-6` 断言恢复 `OMNIMUX_API_KEY` 失败（`'OMNIMUX_CLOUD_API_KEY' !== 'OMNIMUX_API_KEY'`）。
- 恢复后通过：恢复修复后以同一命令与隔离环境重跑 `plugins/plugins/omnimux/src/auth/cloud-chat-sync.test.js`，6/6 用例全部通过，退出码为 0。

### 非对话与未核验模型条目过滤

- 输入范围：包含普通对话模型（`executionProfile.streaming !== false`）、BYOK 自备条目（`source: 'custom'`）、未核验模型（`selectable: false`，如 `gemini-4-argon`）及非流式决策路由（`executionProfile.streaming === false`，如 `jev*`）与裸测试夹具的目录行集合。
- 性质：`filterComposerHubRows`、`composeComposerModels` 与 `createComposerListSync` 仅输出合法且可流式对话的模型，过滤全灭时返回 `hub-empty` 不清空既有路由，合并 `(raw, inherited)` 时保留 `OMNIMUX_CLOUD_API_KEY` 与同级 CLI provider。
- 属性用例：`plugins/plugins/omnimux/src/catalog/composer-list.test.js`
- 撤回后失败：暂时将 `isComposerEligibleRow` 退回为仅校验对象存在（不过滤 `source`/`selectable`/`streaming`）后运行 `node --test plugins/plugins/omnimux/src/catalog/composer-list.test.js plugins/plugins/omnimux/src/catalog/composer-sync.test.js`，断言预期 `['alpha', 'beta']` 实际返回 `['alpha', 'byok-openai', 'gemini-4-argon', 'jev-decision', 'beta']`，`composer-sync.test.js` 实际返回 `['alpha', 'jev-router', 'gemini-4-argon', 'byok-x']` 而非 `['alpha']`。
- 恢复后通过：恢复 `isComposerEligibleRow` 过滤后以同一命令重跑，`composer-list.test.js`（18/18）与 `composer-sync.test.js`（18/18）全部通过，退出码为 0。

### DSH 0.2.2-rc.5 SettingsForms 与 configEditor 对话同步接线

- 输入范围：仅提供 `describe`/`update`/`mutate`（无 `register`/`get`）的 `DSH 0.2.2-rc.5` `SettingsForms`、`credentials`、HTTP 鉴权路由与同级 `openai-codex` 路由。
- 性质：启动与登录后自动读取 `settings.describe()` 中的 `composerHiddenModels` 写入 `providers.omnimux.models`（剔除隐藏项与 `gemini-4-argon`），同步绑定 `OMNIMUX_CLOUD_API_KEY`；写入显式 `OMNIMUX_API_KEY` 时让位，清除后可恢复云端绑定，登出后清理托管凭据并恢复 `OMNIMUX_API_KEY`。
- 属性用例：`plugins/plugins/omnimux/src/host/apply.test.js`
- 撤回后失败：同时暂时撤回 `readOmnimuxSettings()` 的 `settings.describe()` 回退、`isComposerEligibleRow` 过滤与 `apply.js` 中的 `runCloudChatSync` 调度后运行 `node --test plugins/plugins/omnimux/src/host/apply.test.js`（隔离 `DSH_HOME`），`DSH 0.2.2-rc.5 SettingsForms + configEditor route convergence` 断言实际写入 `['gemini-3.8-flash', 'gemini-4-argon', 'seed-evolving']`（未剔除隐藏项 `seed-evolving` 与未核验项 `gemini-4-argon`），预期为 `['gemini-3.8-flash']`；单独仅撤回 `readOmnimuxSettings()` 时则会保留被用户隐藏的 `seed-evolving`。
- 恢复后通过：恢复 `apply.js` 接线后以同一命令与隔离环境重跑 `plugins/plugins/omnimux/src/host/apply.test.js`，11/11 用例全部通过，退出码为 0。
