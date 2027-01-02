---
title: "后台无头技能执行契约"
id: "contract-headless-skill-execution"
type: "contract"
status: "living"
authority: "L1"
date: "2026-11-23"
updated: "2026-12-24"
---

# 后台无头技能执行契约

本契约约束所有桌面业务插件（`plugins/plugins/omnimux-*/`）的后台 AI 分析、提取、解构、翻译与结构化总结能力。任何业务插件新增或修改后台无头 AI 能力前，必须完整阅读本契约并遵守以下全部条款。

## 核心原则

OmniMux 的执行中心（`plugins/plugins/omnimux/`，简称 Hub）是全工作台访问大模型、技能真源与后台并发调度的唯一集成层。业务插件只负责声明输入素材、目标技能和业务落库规则，严禁在插件内部另起炉灶维护第二套 AI 推理管线。

### 六条硬约束

1. **禁止借前台对话栏充当 RPC 管道**
   - 后台结构化分析不得强行展开前台聊天窗口、不得往用户当前会话注入临时附件或自动点击发送，也不得在工作区左侧创建一次性垃圾会话。
   - 前台对话会话仅用于用户主动发起的创作研讨、追问与复刻；是否将对话结果沉淀回业务记录由用户显式确认。
2. **提示词以 DSH 原生 `ctx.skills` 为单一真源**
   - 后台任务的系统方法论必须注册为标准 Skill 资产，由执行层通过 `ctx.skills.get(skillName)` 动态读取，使后台批处理与前台对话复用同一套拆解标准。
   - 禁止在业务插件源码中继续新增大段硬编码分析提示词或私有本地提示词文件加载器。
3. **输出以 JSON Schema 为强契约，禁止新增脆弱 Markdown 正则解析**
   - 后台无头技能必须声明结构化 `outputSchema`，由 Hub 统一提取 JSON 并校验类型、必填项与枚举范围；校验失败最多自动附带错误明细修复重试 1 次，仍不合法时显式失败并抛出 `headless-skill-schema-invalid`。
   - 禁止把自由 Markdown 文本作为新的跨模块机器接口，禁止在业务插件中新增 Markdown 标题、符号或表格正则解析器（既有历史数据只读兼容除外）。
4. **模态分流、媒体准备与模型路由全归 Hub**
   - 业务插件不得直接调用 DSH 原生 `ctx.llm` / `llm.stream`（由 `pnpm check:boundaries` 门禁强制拦截），也不得在插件内编写供应商客户端或按聊天模型禁用后台能力。
   - 所有后台无头执行统一消费 Hub 提供的 `headlessSkill` 接缝（`ctx.get('headlessSkill')`），底层复用 Hub `textComplete`。未显式传入 `model`/渠道时按统一优先级解析：**① 插件配置 `omnimux.toolModel`（非空且非 `auto`）→ ② 用户显式设置的 `defaultAnalysisModel`（有媒体引用时）或 `defaultTextModel`（纯文本时），须为实时目录中可执行且覆盖全部输入模态的型号 → ③ 当前会话模型（`agents.get(sessionId)?.model?.current()` → `agents.currentInitiator()?.model?.current()` → `agentDefaultModel.currentSelection()`）→ ④ 实时网关快照内的目录默认型号**。若显式保存的 `defaultAnalysisModel` 或 `defaultTextModel` 已不可用或不覆盖当前输入模态，不向其派发而是回退到会话模型或兼容目录默认型号；当最终选中的目标模型（例如显式 `toolModel` 或当前会话模型）不支持对应多模态或已下架时显式报错，不做静默回退或暗中更换目标模型。
   - 携带媒体引用时，`headlessSkill` 在读取本地视频或触发大视频压缩（`prepareHeadlessTransport`）前先经 `textComplete.preflight` 校验目标锁定模型的模态能力；不支持时立即抛出携带 `details.reason: 'model-modality-unsupported'`、`details.unsupportedModalities`、`remediation` 与 `nextAction: 'omnimux_models_list'` 的 `omnimux-invalid-request`，明确引导查看支持视频的模型后显式传入 `model` 参数或在设置中指定 `toolModel` 重试（视频场景同时提示勿退回命令行拼帧绕行），消息正文不含 `/` 且不触发媒体准备。
5. **统一并发治理与事件推送，禁止新增前端定时盲轮询**
   - Hub 在 `headlessSkill` 内部按模态实施分类并发限流（默认 `video: 2`、`image: 4`、`text: 5`），支持 `AbortSignal` 与 `cancel(jobId)` 取消。
   - 阶段变化（`queued`、`running`、`repairing`、`done`、`failed`、`cancelled`）统一通过 Hub 单一事件总线 `hubEvents` 发出 `omnimux:headless-skill` 事件；新功能不得再新增前端定时轮询状态机。
6. **防脏写与防失控预算**
   - 调用方必须传入确定性的 `inputFingerprint`（覆盖关键正文与素材标识）；执行前后发生素材变更时由调用方拒绝脏写或显式标记陈旧。
   - 后台任务默认采用单轮结构化调用（`1-shot`）并强制绑定超时上限；严禁无步数上限的后台静默循环或吞掉上游异常（禁止空 `catch` 或伪造成功态）。

## Hub 共享接缝契约（`headlessSkill`）

Hub 在 `plugins/plugins/omnimux/src/headless/mount.js` 注册共享 Cordis Service `headlessSkill`（业务插件通过 `ctx.get('headlessSkill')` 消费；随 `textComplete` 门控同步启停，当 `gate.enabled: false` 或 `omnimux_text_complete` 关闭时同步停用）：

```ts
interface HeadlessSkillRunRequest<T = Record<string, unknown>> {
  /** 标准 Skill 名称（kebab-case），由 Hub 通过 ctx.skills.get 解析 */
  skillName: string
  /** 业务侧传入的用户输入文本或结构化上下文 */
  input: string
  /** 有序媒体引用（图片、视频、音频、文档） */
  references?: Array<{ type: 'image' | 'video' | 'audio' | 'document'; pathOrUrl: string; mime?: string }>
  /** 必填 JSON Schema 子集（支持 type/properties/required/items/enum/additionalProperties） */
  outputSchema: Record<string, unknown>
  /** 并发分组，缺省按 references 是否含 video/image 自动推断 */
  modality?: 'text' | 'image' | 'video'
  /** 可选显示标题与业务归属标识，供任务面板与事件关联 */
  label?: string
  ownerPlugin?: string
  targetId?: string
  /** 确定性输入指纹，用于同目标幂等去重与写回前一致性校验 */
  inputFingerprint?: string
  /** 写回前可选校验钩子；若返回 false 表示源内容已变更，中止返回脏结果 */
  verifyFingerprint?: () => boolean | Promise<boolean>
  /**
   * 推理档位策略，缺省 `inherit`：
   * - `inherit`：保留路由自身解析的默认档位，复杂分析、多模态解构与导演助手一律用它；
   * - `minimal`：只给零副作用的机械环节（Schema 修复重试、翻译、文本切分）用，取该模型已声明的最低档；
   *   模型未声明更低档位时不下发字段，行为等同 `inherit`，绝不猜造档位值。
   */
  reasoning?: 'inherit' | 'minimal'
  /** 可选模型覆盖、会话标识、工作目录、最大输出与超时控制 */
  model?: string
  /** 显式型号校验。开启时每次调用均需上游确认，无法验证的通道报错。 */
  requireModelReceipt?: boolean
  toolModel?: string
  sessionId?: unknown
  cwd?: string
  maxTokens?: number
  timeoutMs?: number
  /** 校验失败后自动修复次数，默认 1，最大允许 1 */
  maxRepairAttempts?: number
  signal?: AbortSignal
}

interface HeadlessSkillRunResult<T = Record<string, unknown>> {
  mode: 'live'
  jobId: string
  skillName: string
  model: string
  modelReceipt?: { requestedModel: string, returnedModel: string }
  data: T
  repaired: boolean
  /**
   * 产出最终文本的这次调用的实际生效档位（`off` / `low` / …）。
   * 解析到档位时出现（包括自动修复轮）；未解析到可下发档位时省略该字段。
   */
  reasoningEffort?: string
  inputFingerprint?: string
}
```

### 暴露方法

| 方法 | 说明 |
| :--- | :--- |
| `run(request)` | 校验参数与 Skill 真源，进入分类并发队列执行，返回结构化校验通过的结果或抛出 `OmnimuxError` |
| `listJobs(filter?)` | 返回当前运行中及近期已结算的后台任务只读快照（可按 `ownerPlugin`、`targetId`、`status` 过滤） |
| `getJob(jobId)` | 查询单个任务快照 |
| `cancel(jobId, reason?)` | 取消排队中或执行中的后台任务并触发内部 `AbortController` |

### 标准错误码

- `omnimux-model-receipt-missing`、`omnimux-model-receipt-mismatch`：指定型号缺少上游回执，或派发和回执与请求不一致。请求参数和本地目录都不能作为实际型号回执。
- `headless-skill-invalid-request`：缺少 `skillName`、`input` 或合法 `outputSchema`
- `headless-skill-not-found`：`ctx.skills` 中不存在目标技能或技能正文为空
- `headless-skill-empty-response`：模型返回空响应或非实时响应
- `headless-skill-schema-invalid`：初始输出与自动修复重试均未通过 JSON Schema 校验
- `headless-skill-stale-input`：任务完成时 `verifyFingerprint()` 返回 `false`，拒绝写入陈旧结果
- `headless-skill-cancelled`：任务被 `cancel(jobId)` 或调用方 `AbortSignal` 取消
- `headless-skill-timeout`：超过单次任务时间上限（缺省按模态分档：`text`/`image` 为 `120000ms`，`video` 为 `300000ms`，且未显式指定 `timeoutMs`/`defaultTimeoutMs` 时 `video` 的 `resolving-skill` + `preparing-media` 阶段独立使用 `180000ms` 预算，不挤占推理预算；显式传入 `timeoutMs` 或 `defaultTimeoutMs` 时仍作为全阶段总上限）；报错携带 `stage`、`modality`、`timeoutMs` 与可选 `model`（位于 `details` 与消息正文）及可操作建议
- `headless-skill-transport-exceeded`：本地图片或压缩后的视频仍超过内联传输容量，拒绝提交不完整素材
- `headless-skill-transport-unavailable`：本地超大视频需通过 `videoProcess` 能力（`video_inline_analysis_prepare`）准备完整视频，但接缝不可用
- `needs-provider` / `needs-omnimux`：沿用 Hub 原生渠道与登录前置错误码，禁止包装为 500 或静默吞错

### 事件契约

Hub 通过 `hubEvents.emit({ type: 'omnimux:headless-skill', payload })` 推送任务状态变更，`payload` 包含：

- `jobId`、`ownerPlugin`、`targetId`、`label`、`skillName`、`modality`、`status`、`stage`、`model`、`reasoningEffort`、`inputFingerprint`、`createdAt`、`startedAt`、`finishedAt`、`errorCode`、`error`
- `reasoningEffort` 缺省为空串；初始调用解析到档位后先写入，修复轮若改写了生效档位会再次推送。

### 推理档位下发规则

1. 只有显式声明 `reasoning: 'minimal'` 的调用才可能降档；不传该字段的调用完全不受影响。
2. 档位只从模型已声明的能力里选：先读 `llm-pi-ai` 配置中该模型的 `reasoningEfforts`，再与适配器在 `prepareCall` 里公布的 `efforts` 取交集；交集为空就不下发，路由保持自己的默认档位。
3. 带任何媒体引用（图片、视频、音频、文档）的请求拒绝 `minimal`，直接报 `omnimux-invalid-request`：修复重试不重传媒体，降档首轮会让模型在没有素材时补字段。
4. 官方直连轨（`completeTextViaChat`）把声明的档位映射成该 provider 自己的线值写入 `reasoning_effort`；未声明就不加字段，绝不按协议方言自行推测。
5. 修复重试固定使用 `minimal`：它只把已写出的答案整形到 Schema，不重新理解素材，且重试请求不带媒体，降档不会削弱判定质量。

## 边界门禁

`plugins/scripts/verify-plugin-boundaries.mjs` 强制校验非 Hub 插件：

1. 不得直接访问 `ctx.llm` 或 `llm.stream`（仅在 `DIRECT_LLM_ACCESS_ALLOWLIST` 中显式豁免 `omnimux-browser/src/text-session-model.ts` 与 `omnimux-viewer/src/display-file.ts` 的只读模型目录/能力查询）；
2. 不得对 `ctx.tools.get` / `ctx.tools.executable` 取得的工具定义直接调用 `execute`——那会绕过工具管线的前置策略、守卫与结果审计。跨插件读取一律消费 Hub 接缝：账号 `omnimuxAccounts`、分析 `omnimuxAnalytics`、网页读取 `pageFetch`、社媒数据 `socialData`、文本生成 `textComplete` 与 `headlessSkill`；确需走审批/写入管线的调用通过 `ctx.tools.execute` 批次契约派发。

新增业务后台 AI 能力必须走 `headlessSkill` 接缝。

## 存量不合规模块迁移清单

在全仓审计中发现以下既有实现不符合本契约，已建立独立 Issue 分阶段迁入 `headlessSkill`，期间禁止在旧路径上继续复制同款模式：

- [#211](https://github.com/omnimux-ai/omnimux-client/issues/211)：`omnimux-inspiration` — **已迁移**（Skill 真源 `inspiration-deconstruct` / `inspiration-translate` + JSON Schema + Hub `transport.js` 视频准备 + `hubEvents` 实时推送与取消；旧 `analyzer.js` 仅保留历史数据只读兼容）
- [#212](https://github.com/omnimux-ai/omnimux-client/issues/212)：`omnimux-products` — **已迁移**（Skill 真源 `products-brand-strategy` / `products-physical-import` + Hub `headlessSkill`；旧私有解析模块 `yaml-mini.js` 已移除）
- [#213](https://github.com/omnimux-ai/omnimux-client/issues/213)：`omnimux-video` — **已迁移**（Skill 真源 `video-analyze` / `video-reverse-prompt` + JSON Schema + Hub `headlessSkill`）
- [#214](https://github.com/omnimux-ai/omnimux-client/issues/214)：`omnimux-workflow` — **已迁移**（Skill 真源 `workflow-video-deconstruct` / `workflow-director-analyze` + Hub `headlessSkill`）
