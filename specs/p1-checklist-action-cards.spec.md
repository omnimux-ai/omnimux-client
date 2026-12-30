# 规格：对话内带复选框的「批量勾选入库 / 套拍配置 / 社媒连接」提议卡片

## 背景与目标

创作者在对话中处理多商品调研入库、批量套拍配置与社媒发布账号准备时，往往需要先从候选项里勾选子集、调整展示名称或工程前缀、处理同名冲突或缺失授权，再一次性提交执行。本批次（Batch 6，P1-2）在零改动只读底座 `app/deepseek-harness/`、零新增第三方依赖（零 `pnpm-lock.yaml` 变更）、零新增 Agent tools 的前提下，直接基于 DSH 0.4.0-rc.1 原生 `@deepseek-ai/dsh-action-cards` 与 `@deepseek-ai/dsh-client-ui-action-cards` 协议交付：

1. **共享组件 `ChecklistActionCardBody`（`dsh-ui-kit`）**：新增 `dsh-ui-kit/action-card` 轻量子入口并同时从主入口导出，统一提供勾选统计、全选/取消全选、行内编辑防误触、锁定态、状态提示条、已落盘回执列表与底部操作栏，遵循 `--dsw-alias-*` Token 与双主题、窄屏自适应规范。
2. **候选商品批量勾选入库卡片（`omnimux_product_import_plan`）**：Host 注册于 `omnimux-products`，Client 注册于 `omnimux-assets`（复用 `omnimux-products/locales` 对称中英字典）。严格仅接受浏览器传入的 `selectedIds` 与 `nameOverrides`，所有媒体路径只取自经服务端校验的提案 `details.items`。
3. **剪辑套拍配置卡片（`omnimux_recipe_batch_plan`）**：Host 与 Client 均在 `omnimux-clip` 内实现，直接驱动 `recipeBatch.create` 与 `recipeBatch.get`，支持 `reconcile` 与 `refresh` 实时进度同步及后台收尾回写，未提供积分估算时绝不伪造数字。
4. **社媒发布账号连接与确认卡片（`omnimux_social_connect_plan`）**：Host 与 Client 均在 `omnimux` 内实现，受 `omnimux_accounts_list` / `omnimux_accounts_connect` 能力门禁控制，支持实时 `recheck`、发起 `https://` 安全 OAuth `connect` 与确认选用活跃账号 `confirm`。

## 接口与行为契约

1. **只读底座零修改**：零修改 `app/deepseek-harness/`，零新增 npm 依赖，不改动任何插件的顶层 `export const inject` 或现有工具清单。
2. **协议与可选注入**：三个插件均通过可选 `ctx.inject(['actionCards'], ...)` 注册卡片类型/视图，通过 `ctx.inject(['actionCards', 'skills'], ...)` 注册受 DSH `action-cards.enabled` 开关控制的隐藏技能提供者；当宿主未挂载 `actionCards` 时静默退化，不影响现有功能。
3. **安全与校验不变量**：
   - `kind.details` 使用严格纯 JS 校验器对象 `{ safeParse(raw) }`，Host 与 Client 在 `details` 校验失败时分别拒绝动作并渲染宿主 `fallback`。
   - `omnimux_product_import_plan` 禁止接收浏览器提交的任何文件路径、URL 或 `media` 字段；展示名称经 `normalizeName` 校验。
   - `omnimux_recipe_batch_plan` 的 `productIds` 必须是提案 `products` 的非空子集，`projectNamePrefix` 上限 40 字符。
   - `omnimux_social_connect_plan` 的 `connect` 仅接受提案 `platforms` 白名单且 `auth_url` 仅透传 `https://` 协议；`confirm` 执行前强制复查实时账号状态，仅允许 `active` 或 `expiring` 账号。
4. **诚实状态与错误暴露**：所有写入/联网动作失败时均显式返回并记录错误码与状态提示，禁止静默伪造就绪态或空 `catch` 吞错；所有回执由 `actionCards.record` 写入会话事件流，自动在下一轮作为状态事实通知模型。

## 假设

1. DSH `0.4.0-rc.1` 的桌面与 Web 运行态均默认装配 `@deepseek-ai/dsh-action-cards` 与 `@deepseek-ai/dsh-client-ui-action-cards`，并且仅依赖 `kind.details.safeParse(raw)` 方法接口。
2. `omnimux-assets` 已声明 `omnimux-products` 依赖并注册 `PRODUCTS_NS` 双语字典，可承载候选商品入库卡片视图而无需新增插件包。

## 证伪方式

若出现以下任一情况即证伪本设计：1) 浏览器提交的伪造 `media` / 文件路径被 `omnimux_product_import_plan` 接受；2) 非提案 `productIds` 或过期/未连接社媒账号通过 Host `act` 校验；3) `details` 校验失败时客户端未降级到 `fallback` 或产生未捕获异常；4) `estimatedCredits` 缺失时界面编造默认积分；5) `dsh-ui-kit` 新增 CSS/TSX 出现裸色 Hex/rgb/rgba 或字符图标。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：ux-paradigm
- 决策边界：在零改动 DSH 底座前提下，落地跨 `dsh-ui-kit`、`omnimux-products`、`omnimux-assets`、`omnimux-clip` 与 `omnimux` 的对话内结构化勾选提议卡片与共享呈现原语。

### 对标 1：stablyai/orca

- 来源：stablyai/orca
- 固定版本：42cdd4c72
- 证据引用：https://github.com/stablyai/orca/commit/42cdd4c72（会话内结构化勾选与配置卡片交互模式）
- 证据等级：source-read
- 许可证核验：MIT 许可证，仅借鉴交互模型与信息层次，未复制源码或资产
- 借鉴点：在模型提议后紧跟单张可勾选、可局部微调、可一键忽略的结构化卡片，将多步口头来回确认收束为一次明确提交，并在执行后原地展示回执。
- 不采用及原因：不引入代码工作区专属选项，改为贴合 OmniMux 创作流程的商品入库、套拍配置与社媒连接三类提议。
- 反面样本或已知限制：若勾选区域与行内输入框、操作按钮未隔离点击冒泡，用户在改名或点授权时容易误切复选态。

### 对标 2：DSH 原生 Action Cards 与 Plugin Recommendations 实现

- 来源：omnimux-client（`app/deepseek-harness/packages/interaction/action-cards/src/index.ts`、`app/deepseek-harness/packages/extensions/plugin-recommendations/src/index.ts`、`app/deepseek-harness/packages/client/ui-action-cards/src/client/Card.tsx`）
- 固定版本：eedb30be4
- 证据引用：`app/deepseek-harness/packages/interaction/action-cards/src/index.ts`、`app/deepseek-harness/packages/extensions/plugin-recommendations/src/index.ts`、`app/deepseek-harness/packages/client/ui-action-cards/src/client/Card.tsx`
- 证据等级：source-read
- 许可证核验：本仓自有 MIT 代码
- 借鉴点：直接复用原生 `action-card` 代码块提取、单回合单卡、`dismiss` 兜底、`reconcile` 同步、能力开关 `skillProvider` 与 `action-cards/decision` 自动回注模型上下文机制。
- 不采用及原因：不强制给业务插件引入 `zod` 运行时依赖，采用纯 JS `{ safeParse }` 校验器保持零锁文件变动。
- 反面样本或已知限制：若未在 `ActionCardBody` 对非法 `details` 主动回退 `fallback`，或 Host 未校验跨字段白名单，会导致卡片渲染异常或越权输入。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：纯文本列表让用户逐轮回复编号，或各插件私建自定义 slot） | 短期改动少 | 无法提供所见即所得复选、行内改名与授权状态刷新；私建 slot 需重复实现状态回注与关闭兜底 | 多项冲突或过期账号场景下容易多轮错位，且绕开 DSH 设置页总开关 | 放弃 |
| 方案 B（推荐方案：复用原生 `action-cards` + `dsh-ui-kit/action-card` 共享组件） | 零底座补丁、零新依赖、三卡视觉与无障碍一致、决策自动回注模型且受总开关治理 | 需补齐各插件严格校验器与对称中英字典，并在测试桩放行可选 `actionCards` 注入 | 未挂载 `actionCards` 的精简宿主自动退化且不报错 | 采用 |

### 证伪条件与最小验证

- 推翻条件：任一 Host 校验放行伪造媒体路径/非提案商品/未就绪账号、任一非法 `details` 未退化至 `fallback`、任一共享组件引入裸色/原生 `<button>` 或产生横向溢出。
- 最小实验：为 `ChecklistActionCardBody`、三套 Host 校验与动作状态机、三套 Client 视图及真实浏览器亮/暗/390px 窄屏交互闭环编写自动化测试。
- 原创与许可证声明：全部设计与实现为本仓原创内容，未复制第三方源码或资产。

## 旧标准变更

- `plugins/packages/dsh-ui-kit/src/kit-export.test.js` :: `verifies that lib/index.js exists and exports all required runtime symbols`
- `plugins/packages/dsh-ui-kit/src/kit-export.test.js` :: `verifies that lib/index.d.ts exists and declares all component & function exports`
- `plugins/packages/dsh-ui-kit/src/kit-export.test.js` :: `verifies that src/index.ts declares all expected exports`
- `plugins/plugins/omnimux/src/auth/http-routes.test.js` :: `apply mounts auth routes when webServer arrives through inject`
