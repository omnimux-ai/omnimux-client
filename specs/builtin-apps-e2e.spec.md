# 内置 AI 应用执行链路补全与双模式 E2E 自动化验收规格

## 背景与目标

1. 修复官方内置 AI 应用（[featured-apps-data.js](../plugins/plugins/omnimux/src/templates/featured-apps-data.js) `FEATURED_APPS_CARDS` 共 7 款）在真实 `omnimux-workflow` Host 下点击「立即生成」直接失败的问题。
2. 构建接入 CI 强制门禁的端到端回归测试 [builtin-apps-execution.e2e.test.mjs](../plugins/plugins/omnimux-workflow/tests/builtin-apps-execution.e2e.test.mjs)。
3. 将已失效的 [builtin-apps-browser-qa.mjs](../plugins/scripts/builtin-apps-browser-qa.mjs)（原引用已下线目录）升级为双模式真实浏览器（CDP）自动化 E2E 验收脚本：
   - 默认模式：隔离无头 Chrome + 真实 `omnimux-workflow` Host + 真实 `omnimux` 模型目录 + 内置免密钥 `mock` 网关。
   - `--dev` 模式：直连本地运行中的 `OmniMux Dev` CDP 端口进行非破坏性实机验收。
   - `--live` 开关：显式按需触发真实模型生成（缺失实机/网关凭证时严格 Fail-Closed 退出，绝不静默降级为 mock）。

## 假设

1. 内置 AI 应用官方 manifest 在 `workflowBinding.snapshot` 缺失时，由 `omnimux-workflow` 后端根据单一真源 [presetWorkflows.ts](../plugins/plugins/omnimux-workflow/src/shared/publish/presetWorkflows.ts) 解析规范化节点图并生成临时执行 `publishPlan`；既保持用户前端 `manifest` 轻量与升级保护（`isUserOverridden`），又消除客户端双份维护快照。
2. 对 `appId` 匹配官方预置映射表或已有合法 `snapshot + publishPlan` 的执行请求，若内置应用工作区尚未绑定本地项目，`mountWorkflowHost` 在 `workspacesDir/<workspaceId>` 下按路径 containment 校验分配独立运行根（调用 `store.create(...)` 写入独立画布工作区 `canvas.json`），使媒体生成产物正常落盘并通过 `/omnimux-workflow/api/workspaces/:id/file` 读取，同时不向 `ProjectStore` 注入伪项目。
3. 表单提交字段（`product_image`、商品选择器 JSON 负载、`copywriting`、`aspect_ratio` 及 `__model__`）通过统一解析逻辑映射到槽位节点与生成节点参数，支持在真实 `omnimux` `modelCatalog` 契约下通过 `prepareExecutionAdmission` 就绪校验。
4. 默认自动化 E2E 使用免密钥 `mock` 网关完成完整 HTTP/SSE/文件流与浏览器真实交互验证；真实付费模型调用仅由用户显式传入 `--dev --live` 时运行。

## 证伪方式

1. **后端执行兜底证伪**：临时撤回 `appRoutes.ts` 中针对预置应用的 `resolveAppExecutionRequest` 分支，运行 `builtin-apps-execution.e2e.test.mjs`，预期全量 7 款内置应用执行均触发 HTTP 400（`invalid-manifest`）失败；恢复修复后全量通过。
2. **表单字段映射与非法输入证伪**：向执行接口提交自定义 `aspect_ratio` / `copywriting` / `__model__` 与非法 `../` `workspaceId` / `blob:` 媒体链接，确认合法覆写直达节点执行参数而非法输入触发 Fail-Closed HTTP 400。
3. **无实机环境 Fail-Closed 证伪**：在无运行中的 `OmniMux Dev` 端口环境下执行 `node plugins/scripts/builtin-apps-browser-qa.mjs --dev` 与 `--dev --live`，预期退出码均为 `2`（BLOCKED）而非伪装通过。

## 回归验证

### 内置 AI 应用端到端执行缺失快照与工作区对齐

- 输入范围：全部 7 款 `FEATURED_APPS_CARDS` 清单与表单输入（含 `product_image` JSON/URL/`data:image/svg+xml`、`copywriting`、`aspect_ratio`、`__model__`），以及 `ws-`/`ws_`/`../` 边界与 `managedCatalog` 管控视频线路。
- 性质：合法官方内置应用通过 `PRESET_WORKFLOW_MAP` 解析并映射表单与 `ws_*` 独立画布根，返回 HTTP 200 并完成执行及产物下载且不污染 `ProjectStore`；非法 SVG/blob/凭证链接、空/越界 `workspaceId`、无默认组管控线路及非内置未绑定工作区分别严格 Fail-Closed 返回 HTTP 400 或 `project_required`。
- 属性用例：`plugins/plugins/omnimux-workflow/tests/builtin-apps-execution.e2e.test.mjs`
- 撤回后失败：运行 `node --import ./test-setup.mjs --test tests/builtin-apps-execution.e2e.test.mjs`，将 [builtinAppExecution.ts](../plugins/plugins/omnimux-workflow/src/shared/publish/builtinAppExecution.ts) 中的预置拓扑解析分支设为关闭条件后结果为 `4 pass / 3 fail`，预期 HTTP 200 的内置应用与表单/管控线路用例均触发 HTTP `400 {"error":"invalid-manifest","message":"应用 manifest 缺少执行所需快照"}` 失败。
- 恢复后通过：恢复分支后同一命令与夹具全量通过（`7 pass / 0 fail`，退出码 `0`）；`omnimux-workflow` 全量单测及双模式浏览器脚本全部退出码 `0`。

## 验收项

- [x] 全量 7 款 `FEATURED_APPS_CARDS`（`app-creatify-app-demo`、`app-creatify-chasing-product`、`app-creatify-ugc-selfie`、`app-creatify-3d-cute-vfx`、`app-creatify-apparel-tryon`、`app-creatify-product-spotlight`、`app-creatify-fall-down-durability`）均可在真实 `omnimux-workflow` Host 下发起执行、轮询至 `completed` 并拉取生成产物文件。
- [x] 内置应用独立工作区执行不会污染 `GET /omnimux-workflow/api/projects` 项目列表。
- [x] 表单项 `product_image`（含纯 URL 与商品选择器 JSON 字符串）、`copywriting`、`aspect_ratio`、`__model__` 均真实生效；未知应用、`../` 路径穿越、`blob:` URL 严格拦截返回 HTTP 400。
- [x] 无头 Chrome 真浏览器 E2E 完整走通：7 张探索精选卡片渲染与缓存防覆盖 → 全 7 款应用 `AppTab` 交互与实时生成 → 「编辑应用」副本创建到画布组 → 「项目 → AI应用」列表、封面回退与标题栏更多菜单 → 亮/暗双主题与 768px 窄屏无溢出截图报告。
- [x] `--dev` 与 `--live` CLI 契约（含单应用默认省额与 `--all` 全量参数）可验证并在缺环境时返回退出码 2。
