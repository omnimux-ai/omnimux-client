# 视频参考时长展示、一键自动对齐与按秒实时预估消耗

## 假设

1. 独立媒体生成面板（`omnimux-viewer`）与画布视频节点（`omnimux-workflow`）均消费中枢下发的网关目录快照，目录线路 `pricing` 字段包含按秒计费（`billingMode: 'per_second'` / `quoteUnit: 'second'`）、阶梯计费（`quoteKind: 'tiered'` + `tiers`）、按任务固定计费（`per_task`）或区间/词元/动态未知价格；前端不维护本地价格表，只在价格字段充分时按当前时长与维度实时推导积分预估。
2. 两个界面此前仅在槽位契约显式声明 `maxDurationSec` / `totalMaxDurationSec` 时探测本地视频时长，导致无时长上限的模型放入视频后缺少 `durationSec`；将视频时长探测改为默认非阻断执行（仅在槽位确实声明时长上限且探测失败时才拒绝入槽）即可补齐槽位时长角标与一键对齐的数据源，且不会误伤原有合法上传。
3. 参考视频时长对齐必须保持显式用户点击触发（`自动 (Xs)`），不静默覆写用户已选时长；对 `video_extend`、`digital_human`、`video_upscale` 等非参考时长语义操作及固定单时长配置隐藏对齐按钮；对存在联合上限（`combinedOutputMaxDurationSec`）且剩余额度不足的情况置为禁用并提示原因。

## 证伪方式

1. **单元与契约测试**：在 `@omnimux/client-shared`、`omnimux-viewer`、`omnimux-workflow` 中分别覆盖：紧凑时长格式化边界、连续区间与离散档位向上对齐、联合上限夹紧与超限禁用、语义排除、阶梯/按秒/按任务/原生 `-1` 速率/未知与 BYOK 隐藏报价，并核对 `build:model-contracts` 与 `verify:model-contracts` 一致性。
2. **门禁验证**：运行 `verify:dsw-tokens`、`guard:popover`、`verify:decision-research`、`verify-pricing-points-integrity.test.mjs`、`verify-anti-slop.test.mjs`、`verify-test-standard-declarations.test.mjs` 与 `prepush:check`。
3. **真实浏览器验收与 E2E**：在独立浏览器任务空间验证亮暗双主题与 `390px` 窄屏下的槽位时长显示、未知时长不渲染占位符、`自动 (Xs)` 一键对齐与激活态同步、滑块/分辨率切换后预估消耗实时变化，并留存结构化验收记录与端到端回归测试。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：ux-paradigm, contract
- 决策边界：在不改变中枢计费真源、不静默改写用户时长参数、不修改 `GenerateButton` 极简外观的前提下，于 `omnimux-viewer` 与 `omnimux-workflow` 同步落地卡槽参考视频时长显露、显式 `自动 (Xs)` 一键对齐与按秒/按档位实时预估消耗展示。

### 对标 1：本仓画布槽位时长与中枢报价计算模块

- 来源：omnimux-ai/omnimux-client (omnimux-workflow & omnimux)
- 固定版本：18b79d5bd
- 证据引用：plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/SlotWells/SlotWells.tsx、plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/VideoParamPopover.tsx 与 plugins/plugins/omnimux/src/catalog/pricing-calculator.js
- 证据等级：source-read
- 许可证核验：AGPL-3.0（本仓自有插件源码，内部架构演进，无外部第三方代码复制）
- 借鉴点：复用画布既有左下角半透明时长角标视觉密度（tabular-nums、未知不占位）、中枢统一积分换算基准（1 USD = 10 积分、5s 参考包基准）与 VideoParamPopover 现有 section-heading / scrollable 语义结构。
- 不采用及原因：不采用在 GenerateButton 上恢复积分标签（与既有 panelVisualRestoration.test.mjs 极简发送按钮契约冲突），画布预估消耗放入 VideoParamPopover 底部独立行；不采用仅靠 slotIntentNeedsDuration 决定是否探测视频时长，避免无时长上限槽位缺少 durationSec。
- 反面样本或已知限制：useResourcePicker.ts 此前仅在槽位声明时长上限时读取视频时长，无上限槽位无法展示角标与参与对齐；若上游视频替换后异步回填未按节点与视频地址联合建键，会导致旧视频时长串味。

### 对标 2：本仓独立媒体面板与生成能力约束包

- 来源：omnimux-ai/omnimux-client (omnimux-viewer & generation-capabilities)
- 固定版本：18b79d5bd
- 证据引用：plugins/plugins/omnimux-viewer/src/media-viewer/MediaViewerComposer.jsx、plugins/plugins/omnimux-viewer/src/media-viewer/MediaViewerComposerData.js、plugins/plugins/omnimux-viewer/src/media-viewer/media-cost.js 与 plugins/packages/generation-capabilities/src/assets.js
- 证据等级：source-read
- 许可证核验：AGPL-3.0 / MIT（本仓自有插件与共享包源码，无外部第三方代码复制）
- 借鉴点：在共享包 @omnimux/client-shared/model-contracts 维护单一纯函数真源，并通过 build:model-contracts 同步产物到 omnimux 与 omnimux-workflow，使双界面时长格式化、对齐约束、语义排除与按秒/阶梯报价推导保持完全一致。
- 不采用及原因：不采用「连入参考视频即静默覆写生成时长」，避免按秒模型静默涨价、覆写用户手调时长、触发 combinedOutputMaxDurationSec 联合上限冲突与污染撤销栈；不采用在前端维护第二份模型价格表，未知、词元或 BYOK 报价保持隐藏。
- 反面样本或已知限制：MediaViewerComposerData.js 此前丢弃完整 pricing 对象，导致视频模式只能整体隐藏预估消耗；若按视频模型前缀跨操作标签扫描 buckets，会把参考视频的对齐按钮泄漏到首尾帧等无关标签页。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：连入视频后直接改写 `duration`） | 少一次点击 | 静默放大按秒计费 4 到 7.5 倍；覆盖手调时长；与 Wan 3.0 联合上限、固定时长线路及撤销栈冲突 | 多段参考总时长 18s、最长 14s 时自动填 14s 触发 30s 联合上限报错；续写模式被误改成复制原片长度 | 放弃 |
| 方案 B（推荐方案：显露视频时长 + 显式 `自动 (Xs)` 对齐按钮 + 实时按秒/按档位预估消耗） | 零静默改写、零价格惊吓；支持连续/离散/联合上限/原生自动并存；两套生成面板复用同一纯函数真源 | 用户需要显式点一次 `自动 (Xs)`；非阻断探测需处理 `onLoadedMetadata` 异步回填 | 若网关线路未提供单价/tiers/pointsEstimate（如动态表达式或 BYOK），不展示预估数字，避免虚构价格 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若 `/omnimux/model-catalog` 或 `/omnimux-workflow/api/capabilities` 透传层丢失 `pricing.effectiveUnitPriceUsd`、`pricing.tiers` 或 `pricing.billingMode`，导致线上按秒视频模型全部退化为无法按秒重算，则需先修复目录投影契约；若实测出现无故拒收无时长上限模型的视频上传，则回退探测失败处理分支。
- 最小实验：先在 `@omnimux/client-shared` 实现三个纯函数并通过全部边界单测，同步生成内置 `lib/model-contracts.js` 后跑通 `verify-model-contract-bundles.test.mjs` 与 `verify-pricing-points-integrity.test.mjs`；编码前交付可交互 HTML 演示完成双主题与窄屏核查。
- 原创与许可证声明：全部代码与样式为本仓原创实现，未复制第三方代码或视觉资产。

## 旧标准变更

- `plugins/plugins/omnimux-viewer/src/media-viewer/flow-alignment.dom.test.js` :: `图像模式显示成本预估，视频模式隐藏`
  - 原断言：切换到视频模式后断言 `.omx-mv-cost` 为 `null`（因为旧实现未接入视频按秒与阶梯实时计费推导，避免把 5s 基准价误标为任意时长价格）。
  - 必须改的理由：本次需求明确要求视频模式按当前时长与维度实时显示预估消耗，同时在未知价格、BYOK 或词元计费场景保持隐藏。
  - 新期望证据：视频模式使用带 `billingMode: 'per_second'` 报价的合成目录时展示随 `duration` 变化的 `.omx-mv-cost`；使用无价格/词元/BYOK 报价时 `.omx-mv-cost` 仍为 `null`。
- `plugins/plugins/omnimux-viewer/src/media-viewer/ux-overhaul-viewer.test.js` :: `MediaViewerComposer eliminates Show-Dont-Tell notices & fake @ mention text, rejects local A/V early, and keeps per-second video cost hidden`
  - 原断言：用源码正则匹配 `points: mode === 'image' && config.catalogLive?.image ? config.channel?.points : null`，硬编码仅图像模式展示成本、视频模式一律隐藏。
  - 必须改的理由：本次需求将视频模式接入中枢目录 `pricing` 字段实时推导按秒/阶梯/按任务消耗，由 `estimateComposerCost` 统一收口并保留 `catalogLive` 校验，旧源码正则不再成立。
  - 新期望证据：源码正则校验 `MediaViewerComposer.jsx` 统一通过 `estimateComposerCost({ mode, channel: config.channel, params: config.params, catalogLive: config.catalogLive })` 推导消耗，同时 `media-cost.test.js` 与 `flow-alignment.dom.test.js` 验证无报价、词元计费与目录未就绪时仍隐藏 `.omx-mv-cost`。
