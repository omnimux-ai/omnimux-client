# 产品链接导入性能优化与渐进回填规格

- 基准提交：`4bbf2344e`
- 目标范围：`omnimux`（`reader`）、`omnimux-products`（链接抓取、图片下载、基础信息快提取技能、渐进流式回填接口与表单前端）、跨仓技能治理契约与插件注册表。

## 背景与目标

用户反馈产品表单的「链接导入」响应很慢。经源码核查与针对公开落地页 `https://shuangziyun.cn/` 的本机只读测速：

- 本机直连 HTML 拉取与解析耗时约 `269 ms`；
- 双端首屏无头截图（冷启 + 导航 + 截屏）耗时约 `2.3 s`；
- 6 张静态图片串行下载耗时 `1770 ms`，并发下载耗时 `255 ms`。

真正拖慢用户体感与总耗时的根因有四处：

1. `readPageSource` 使用 `Promise.allSettled` 死等直连与云端 Hub `pageFetch` 全部完成，且 Hub `reader/client.js` 未设置超时与取消信号透传；
2. `POST /omnimux/products/import-from-link` 为全阻塞单次 JSON 响应，表单在全部完成前保持空白与静态「正在解析…」；
3. 数字商品导入一次性请求 6000 token 的六维品牌战略，且实物/基础提取未下发 `reasoning: 'minimal'`；
4. 实物商品图等大模型返回后再串行下载，且明确数字形态时双端截图未在 T=0 与网页抓取并行启动。

## 假设

1. **抓取阻塞假设**：本机直连取得充足静态 HTML（有有效标题且正文长度达标，或含结构化 JSON-LD 且非验证拦截页）时，等待云端 Jina Reader 属于纯冗余木桶等待；给云端阅读器补齐独立硬超时与 `AbortSignal` 取消透传，并按「本机够用即放行、薄壳 SPA/拦截页才等云端」分流，可在不牺牲 SPA 兼容性的前提下消除长尾挂起。
2. **体感延迟假设**：参照仓内 `omnimux-assets` 的 NDJSON 渐进流式传输先例，在 `POST /omnimux/products/import-from-link` 按 `Accept: application/x-ndjson` 逐阶段推送 `stage` 与 `patch`（`heuristic` → `media` / `basics` → `final`），并在前端记录本轮自动填充值、仅更新用户尚未手改的字段，可使表单在 1 秒内可用且不覆盖用户中途中输入。
3. **推理与生成拆分假设**：将数字商品基础字段抽取拆分为独立精简技能 `products-digital-basics`（5 字段紧凑 JSON Schema，`maxTokens: 600`，`reasoning: 'minimal'`），同时对实物提取 `products-physical-import` 启用 `reasoning: 'minimal'`，而将六维 `products-brand-strategy` 保留 `reasoning: 'inherit'` 并行后置回填，既能显著压低基础信息首出时间，又不削弱品牌战略推演质量，也不改变 Hub 标准模型优先级。
4. **媒体并行假设**：将实物商品图下载抽离为有界并发 `downloadProductImages` 并与大模型分析并行预取到内存、仅在 `isUsableImport` 通过后原子落盘（取消或空草稿零孤儿文件），并在明确 `kind === 'digital'` 时于 T=0 并行启动双端首屏截图，可将 6 张图下载耗时压低数倍且不破坏既有安全与回滚边界。

## 证伪方式

1. **本地优先与超时证伪**：在 `link-importer.test.js` 中构造直连返回完整 SSR HTML、而 `hub.pageFetch` 挂起 5 秒的用例；若 `readPageSource` 未在 `250 ms` 内返回或未中止 `hub.pageFetch` 的信号，则假设 1 失败。另构造 `<div id="app"></div>` 薄壳 SPA 用例；若未等待 `hub.pageFetch` 或未在 `readerTimeoutMs` 内超时退出，则假设 1 失败。
2. **渐进流式与编辑保护证伪**：在 `http-routes.test.js` 与 `secondary-page-flow.spec.js` 中使用真实 HTTP 服务验证 `Accept: application/x-ndjson` 逐行冲刷 `stage`/`patch`/`done`，验证 `draft-media/<id>` 在 `done` 之前即可只读预览，并验证用户中途修改 `name` 后后续 `basics`/`final` 补丁不会覆盖用户修改；若任一断言失败，则假设 2 失败。
3. **快提取与推理降档证伪**：在 `ai-analysis.test.js` 中断言 `products-physical-import` 与 `products-digital-basics` 均传 `reasoning: 'minimal'`，而 `products-brand-strategy` 不传 `reasoning: 'minimal'` 且 `products-digital-basics` 使用 `DIGITAL_BASICS_OUTPUT_SCHEMA` 与 `maxTokens: 600`；若不符合则假设 3 失败。
4. **并发下载与零孤儿证伪**：在 `product-images.test.js` 中构造 4 张各延迟 `80 ms` 的图片，若总耗时未显著低于串行耗时（如 `>= 220 ms`）或槽位顺序/回滚破坏，则假设 4 失败；在 `link-importer.test.js` 中验证明确数字形态于 `readPageSource` 尚未结束时即启动截图且失败时中止截图，以及取消/空草稿时零磁盘残留。
5. **可执行验证命令**：
   - `corepack pnpm --dir plugins run build:all`
   - `corepack pnpm --dir plugins --filter omnimux-products test`
   - `corepack pnpm --dir plugins --filter omnimux test`
   - `corepack pnpm --dir plugins run lint:i18n`
   - `corepack pnpm --dir plugins run verify:skills`
   - `corepack pnpm --dir plugins run check:boundaries`
   - `corepack pnpm --dir plugins run verify:silent-catch:diff`
   - `corepack pnpm --dir plugins run verify:decision-research`
   - `node plugins/scripts/verify-test-standard-declarations.mjs . origin/main`

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture
- 决策边界：优化 `omnimux` 与 `omnimux-products` 之间用户主动触发的链接导入链路（抓取超时与取消、NDJSON 渐进流式回填、新增 `products-digital-basics` 无头技能并同步跨仓技能治理契约、并发图片下载），严禁放宽 SSRF/代理/媒体落盘安全边界，严禁改变 Hub 模型优先级或静默切换模型。验收指标：本机 SSR 落地页直连不再等待挂起的云端阅读器、6 图并发下载显著快于串行、前端按阶段回填且保护用户手改字段。

### 对标 1：仓内 `omnimux-assets` NDJSON 渐进流式响应

- 来源：`plugins/plugins/omnimux-assets/src/http-routes.js` 与 `plugins/plugins/omnimux-assets/src/client/api.js`
- 固定版本：`4bbf2344e`
- 证据引用：`plugins/plugins/omnimux-assets/src/http-routes.js:1285-1342` 与 `plugins/plugins/omnimux-assets/src/client/api.js:455-525`
- 证据等级：source-read
- 许可证核验：AGPL-3.0（本仓自有代码，复用仓内既有协议模式）
- 借鉴点：基于 `Accept: application/x-ndjson` 按需启用逐行流式响应，兼容只认 `application/json` 的既有调用方；首行输出时写 `X-Content-Type-Options: nosniff` 与 `Cache-Control: no-store`，每行做敏感模式拦截，客户端通过 `response.body.getReader()` 按行解码并在 `finally` 释放锁。
- 不采用及原因：不新增独立的 WebSocket 或轮询端点，也不复用 `hubEvents` 广播单次未保存草稿内容，因为导入草稿只归属当前发起请求且直接绑定 HTTP 生命周期取消语义（断连即 abort 下游抓取与模型任务）。
- 反面样本或已知限制：若服务端在首行输出前即抛错，响应仍走常规 HTTP 错误码 JSON；因此首行写盘后发生的异常必须以 `{ type: 'error', status, error, reason, message }` NDJSON 终态帧返回，客户端不可只依赖 `response.ok`。

### 对标 2：MDN Fetch `AbortSignal.any` 与仓内推理档位策略

- 来源：`specs/tool-seam-and-reasoning-policy.spec.md` 与 `https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal/any_static`
- 固定版本：`6ef9fd6ee` / `2026-12-30`
- 证据引用：`specs/tool-seam-and-reasoning-policy.spec.md:1-82`、`plugins/plugins/omnimux/src/headless/execute.js` 与 `https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal/any_static`
- 证据等级：source-read
- 许可证核验：AGPL-3.0（仓内规范）与 CC-BY-SA-2.5（MDN 公开文档，仅核验语义未复制代码）
- 借鉴点：沿用 Hub 既有的 `reasoning: 'inherit' | 'minimal'` 显式契约（仅下发模型真实声明的最低档位，不猜造协议方言），将事实抽取（`products-digital-basics` 与 `products-physical-import`）标记为 `minimal`，将需要策略推演的六维报告保留 `inherit`；使用独立子 `AbortController` 将父级取消与局部超时解耦并及时清理监听器和定时器。
- 不采用及原因：不把 `products-brand-strategy` 一并降为 `minimal`，因为历史评审已指出复杂结构化推演降档会损害输出质量与 Schema 合格率；也不在 `omnimux-products` 内直接绕过 `headlessSkill` 调用模型接口，避免破坏统一队列与边界门禁。
- 反面样本或已知限制：部分旧宿主或 mock 的 `pageFetch` 实现可能忽略传入的 `timeoutMs` 或 `signal`，因此 `readViaHub` 必须在调用侧保留本地超时竞速与晚结算拒绝日志，防止悬挂请求钉死导入流程。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动） | 仅给 `reader/client.js` 加超时并把图片改并发，改动面最小 | 仍需等云端阅读器与 6000 token 战略全部完成才一次性填表，首屏体感依旧卡顿十几到数十秒 | 慢云端阅读器或默认高思考旗舰模型场景下，用户仍长时间面对空白表单与静态转圈 | 放弃 |
| 方案 B（推荐方案：本机优先抓取 + NDJSON 渐进回填 + 轻重技能拆流 + 实物图并发） | 1 秒内启发式填表、约 2 秒出图、轻量抽取快回填、战略后置补全、云端超时取消闭环、6 图并发 | 需新增一个无头技能并同步治理登记表，且前端需处理异步补丁与用户手改字段防覆盖 | 用户在首屏回填后立即改写某字段时，后续补丁若未做跟踪会覆盖用户输入；流式首帧发出后失败须以 error 帧收尾 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若在真实 HTTP 服务上 `dsh-host-webserver` 或反向缓冲阻止 NDJSON 逐行到达客户端，或新增 `products-digital-basics` 后导致 `verify:skills` 治理门禁出现不可调和冲突，或实测本机优先分流把典型纯壳 SPA 误判为足够内容导致字段明显退化，则推翻当前设计并回退调整阈值或传输策略。
- 最小实验：先在 `.worktrees/perf-product-link-import` 完成交互 HTML 演示并用 `ego-browser` 核验渐进状态与手改锁，再跑真实回环 HTTP NDJSON 冲刷测试、`https://shuangziyun.cn/` 只读测速与全量门禁。
- 原创与许可证声明：全部改动均为原创实现，遵循本仓 AGPL-3.0 协议；未复制第三方代码或视觉资产。

## 旧标准变更

- `plugins/plugins/omnimux-products/src/products-skills.test.js` :: `loads both bundled product analysis skills with clean frontmatter and body`
  - 原断言：随包技能列表严格等于 `['products-brand-strategy', 'products-physical-import']`。
  - 变更理由：P0-3 新增轻量化无头技能 `products-digital-basics`，与既有两项技能共处单一真源目录 `skills/`。
  - 新期望证据：断言三项技能全部加载且 frontmatter、描述、正文与无 mustache/假抓取红线均通过，并验证 `products-digital-basics` 包含紧凑 5 字段说明。
- `plugins/plugins/omnimux-products/src/products-skills.test.js` :: `registers provider at rank 600 via ctx.inject(["skills"])`
  - 原断言：`provider.list()` 返回长度严格为 `2`。
  - 变更理由：随包技能总数由 `2` 增至 `3`（新增 `products-digital-basics`）。
  - 新期望证据：断言 `candidates.length === 3` 且三项技能全部以 `rank === 600`、`invocation: { modelInvocable: false, userInvocable: true }` 注册并可被 `provider.get` 读取。
- `plugins/plugins/omnimux-products/src/products-skills.test.js` :: `falls back to skills.register for minimal test registries`
  - 原断言：回退注册列表严格等于 `['products-brand-strategy', 'products-physical-import']`。
  - 变更理由：随包技能新增 `products-digital-basics`，回退注册应覆盖全部随包技能。
  - 新期望证据：断言注册列表包含 `products-digital-basics` 在内的全部 3 项技能。
- `plugins/plugins/omnimux-products/src/products-skills.test.js` :: `wires bundled skill provider registration inside plugin apply(ctx)`
  - 原断言：`apply(ctx)` 注册的候选技能名称严格等于 `['products-brand-strategy', 'products-physical-import']`。
  - 变更理由：随包技能新增 `products-digital-basics`，需验证插件入口已完整接线。
  - 新期望证据：断言 3 项技能名称与 `rank === 600` 全部成立。
