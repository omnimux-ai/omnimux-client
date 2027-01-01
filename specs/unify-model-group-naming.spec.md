# 统一模型分组显示命名与双行版本排版

## 背景

在单模型版本选择界面（媒体查看器与画布节点配置面板）中，当前存在 4 个叠加问题：

1. 全局分组名直接透传到单模型版本列时重复模型名前缀（如 `GPT Image 2.6 经济档`、`Seedance 2.5 720p 经济档`），且通用默认组携带括注宣传语（如 `标准版（主流高品质专线）`）。
2. 档位词和规格后缀混用：`版` / `档` / `池` 并存，分辨率混用小写 `p` 与大写 `P`。
3. 客户端 `MODEL_CHANNEL_GROUPS` 保留了 `muse-image` 与 `muse-video` 的本地覆盖，将上游 `pool`（`畅享版`）改写为 `标准版` 并附加 `畅享出图专线` / `畅享视频专线` 副标题，与其他模型口径不一致。
4. 媒体查看器 `.omx-version-info` 将名称、积分、折扣、计费方式和标签混排在同一个 `flex-wrap` 行中，名称稍长时会打散标签顺序并导致换行参差。

## 目标

1. 在 `@omnimux/client-shared` 提供唯一的显示名归一化函数 `formatChannelGroupDisplayLabel(label, modelContext)`，剥离冗余模型/家族前缀、尾部长括号说明（保留 `<= 5` 字符短限定词如 `仅限CC`），并统一收敛中枢投影、媒体查看器与画布选择器。
2. 移除 `MODEL_CHANNEL_GROUPS` 中无技术约束的 `muse-image` / `muse-video` 覆盖条目，清理其余保留条目的营销修饰词（`专线`、中点分隔符），确保单线路低价池模型如实呈现 `畅享版`。
3. 媒体查看器版本列表对齐画布的两行排版结构：第一行独占名称（`title` / `aria-label` 保留完整原文），第二行按 `积分 → 折扣/倍率 → 计费方式 → 短标签` 顺序排列并自动换行。
4. 扩展 `verify-channel-group-naming.mjs` 白名单以容纳 `全能版` 与 `高速版`，补齐三层单测/回归测试。

## 非目标

- 不改变任何分组键名、`wireGroup`、路由顺序、价格倍率或参数约束。
- 不新增本地线路表或硬编码价格。
- 不修改网关服务端代码或接口字段结构。

## 研究依据

- `plugins/packages/client-shared/src/model-contracts.js`：跨插件共享的报价/计费/标签格式化契约入口。
- `plugins/plugins/omnimux/src/catalog/serving/channel-groups.js`：中枢目录投影层，当前 `muse-image` / `muse-video` 仅做显示覆盖且其余条目含 `专线` 与中点分隔符。
- `plugins/plugins/omnimux-viewer/src/media-viewer/MediaViewerComposerData.js`、`MediaConfigControls.jsx`、`styles.js`：媒体查看器三级级联菜单第三列渲染逻辑与样式。
- `plugins/plugins/omnimux-workflow/src/shared/validation/channelGroups.ts`、`ModelCascadeMenu.tsx`：画布已采用两行结构与 `formatChannelGroupLabel`，改为委托共享函数即可统一前缀剥离规则。
- `specs/channel-picker-compact.spec.md`：既有画布紧凑两行结构与短限定词保留原则。
- `DESIGN.md`（v3.0）：所有新增或调整样式仅消费 `--dsw-alias-*` / `--omnimux-*` Token，无裸色值。
- HTML 交互演示：`ui-demo/model-group-naming-demo.html`（修改前后并列、亮/暗主题与窄屏对比）。

## 假设

1. 展示名归一化仅作用于面向用户的显示文本，不影响 `id`、`wireGroup`、选择载荷与执行路由。
2. 网关全局名遵循 `[模型名] [规格] [档位]`，通用组不带模型名前缀；剥离当前模型/家族前缀后剩余部分（如 `标准版`、`经济版`、`720p 全能版`、`数字人口播`）在同一模型内仍具唯一可辨识性。
3. 离线快照 `bundled/pricing.json` 的 `groups.usable` 只镜像网关已发布的分组名（网关侧命名门禁已禁止括号、中点、斜杠与 `档`/`池` 后缀，`仅限CC` 等短限定词已由网关改为 `旗舰版`/`专用版` 等档位词），因此离线快照与线上接口按同一格式规则校验；「保留 `<= 5` 字符短限定词」只约束客户端对尚未规范化的网关名的剥离行为，不要求离线快照保留旧括注。同一线路若同时存在静态兜底声明，离线快照档位词须与静态声明一致。该文件保留原 `generatedAt`，因为模型列表、倍率与默认值仍是当时生成的数据，仅分组展示名按线上口径对齐。

## 证伪方式

若存在某个模型下不同线路在剥离前缀与长括号说明后重名、或归一化误删有效限定词/导致 `formatChannelGroupDisplayLabel(label, ctx)` 返回空字符串，则该规则须回退或收窄匹配范围。

## 验收标准

1. `formatChannelGroupDisplayLabel` 对 `GPT Image 2.6 经济版` 返回 `经济版`，对 `Seedance 2.5 720p 全能版` 返回 `720p 全能版`，对 `标准版（主流高品质专线）` 返回 `标准版`，对 `Claude Max（仅限CC）` 保留短限定词，对 `我的 fal.ai` 原样返回，对仅含前缀的文本不返回空串。
2. `muse-image` 与 `muse-video` 投影为上游 `pool` 对应的 `畅享版`，不含 `畅享出图专线` / `畅享视频专线` 标签。
3. 媒体查看器第三列每行均为两行结构：第一行 `.omx-version-name` 独占一行，第二行 `.omx-version-meta` 顺序为 `.omx-version-pts` → `.omx-version-badge`（倍率/折扣） → 计费 `.omx-version-tag` → 附加 `.omx-version-tag`。
4. 亮/暗双主题及 `390px` 窄屏下无裁切、重叠或横溢；所有新增/修改样式通过 `verify:dsw-tokens` 与 `guard:popover`。
5. `verify:group-naming`、`test:group-naming`、`verify:model-contract-bundles`、`verify:cross-plugin-models` 与受影响包测试全部通过。

## 影响文件

- `plugins/packages/client-shared/src/model-contracts.js`
- `plugins/packages/client-shared/types/model-contracts.d.ts`
- `plugins/packages/client-shared/test/model-contracts.test.mjs`
- `plugins/plugins/*/lib/model-contracts.js`（由 `build:model-contracts` 自动生成）
- `plugins/plugins/omnimux/src/catalog/serving/channel-groups.js`
- `plugins/plugins/omnimux/src/catalog/serving/channel-groups.test.js`
- `plugins/plugins/omnimux-viewer/src/media-viewer/MediaViewerComposerData.js`
- `plugins/plugins/omnimux-viewer/src/media-viewer/MediaConfigControls.jsx`
- `plugins/plugins/omnimux-viewer/src/media-viewer/styles.js`
- `plugins/plugins/omnimux-viewer/src/media-viewer/media-viewer-composer.test.js`
- `plugins/plugins/omnimux-workflow/src/shared/validation/channelGroups.ts`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/ModelCascadeMenu.tsx`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/channelGroups.test.mjs`
- `plugins/scripts/verify-channel-group-naming.mjs`
- `ui-demo/model-group-naming-demo.html`

## 验证

- `corepack pnpm --dir plugins run build:model-contracts`
- `corepack pnpm --dir plugins run build:all`
- `corepack pnpm --dir plugins run typecheck`
- `corepack pnpm --dir plugins run verify:model-contract-bundles && corepack pnpm --dir plugins run test:model-contract-bundles`
- `corepack pnpm --dir plugins run verify:group-naming && corepack pnpm --dir plugins run test:group-naming`
- `corepack pnpm --dir plugins run verify:cross-plugin-models`
- `corepack pnpm --dir plugins run verify:dsw-tokens && corepack pnpm --dir plugins run guard:popover`
- `corepack pnpm --dir plugins --filter @omnimux/client-shared test`
- `corepack pnpm --dir plugins --filter omnimux test`
- `corepack pnpm --dir plugins --filter omnimux-viewer test`
- `corepack pnpm --dir plugins --filter omnimux-workflow test`
- `corepack pnpm prepush:check`
- 真实浏览器视觉验证：`ui-demo/model-group-naming-demo.html` 与渲染后的版本选择器（亮/暗主题 + 390px 窄屏）

## 旧标准变更

- `plugins/plugins/omnimux-viewer/src/media-viewer/media-params-convergence.test.js` :: `sound-tiered video pricing survives parseCatalogToCascade -> estimateMediaPoints and multi-variant switching never snaps back`
  - 原断言：直接读取单行 `.omx-version-row` 下首个 `.omx-version-tag` 文本并断言等于 `'官方原生专线 / 按秒计费'`。
  - 修改理由：版本行改为两行结构并按 `积分 → 倍率/折扣 → 计费方式 → 附加短标` 固定顺序渲染后，首个 `.omx-version-tag` 变为计费方式 `'按秒计费'`，附加短标位于第二位。
  - 新期望证据：断言 `.omx-version-info` 子节点依次为 `.omx-version-name` 与 `.omx-version-meta`，且 `.omx-version-meta` 内三项类名依次为 `['omx-version-pts', 'omx-version-tag', 'omx-version-tag']`，文本分别为 `'按秒计费'` 与 `'官方原生专线 / 按秒计费'`（覆盖范围比原断言更严）。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/modelCascadeMenu.test.mjs` :: `channel rows keep name and metadata on separate lines`
  - 原断言：正则 `/formatChannelGroupLabel\(group\.label\)/` 仅匹配单参数调用。
  - 修改理由：`ModelCascadeMenu.tsx` 需向 `formatChannelGroupLabel` 传入第二参数 `modelContext` 以剥离冗余模型前缀。
  - 新期望证据：正则更新为 `/formatChannelGroupLabel\(group\.label(?:,\s*modelContext)?\)/`，保留名称与元数据分行结构断言，同时兼容双参数调用。
- `plugins/plugins/omnimux/src/catalog/serving/channel-groups.test.js` :: `keeps price and resolution constraints for the bundled seedance-2-5 lines`
  - 原断言：`seedance-2-5-480p-pro` 静态兜底标签断言为 `'优选版'`。
  - 修改理由：全量清理静态兜底与离线快照旧档位名，将 `seedance-2-5-480p-pro` 统一对齐线上档位体系为 `'全能版'`。
  - 新期望证据：断言 `seedance-2-5-480p-pro` 标签为 `'全能版'`，并新增离线快照全量 `groups.usable` 无括号/中点/斜杠/旧后缀断言。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/channelGroups.test.mjs` :: `resolves exactly the lines the hub directory publishes for a model`
  - 原断言：`seedance25Groups` 第四项标签断言为 `'优选版'`。
  - 修改理由：与中枢静态兜底和离线快照统一为 `'全能版'`，保持跨插件逐字一致。
  - 新期望证据：断言 `seedance25Groups.map((g) => g.label)` 为 `['标准版', '经济版', '旗舰版', '全能版']`。
- `plugins/packages/client-shared/test/model-contracts.test.mjs` :: `normalizes gateway channel group display labels across models and edge cases`
  - 原断言：`'Seedance 2.6 720p 全能版'` 配 `Seedance 2.6 Pro Max` 断言为 `'720p 全能版'`。
  - 修改理由：该样本只命中 2 词前缀 `Seedance 2.6`，在多词父级前缀修复前后结果相同，没有覆盖 3 词以上路径。
  - 新期望证据：改为 `'Seedance 2.6 Pro 720p 全能版'`（3 词父级前缀）与 `'Seedance 2.6 Pro Max 720p 旗舰版'`（4 词父级前缀），分别断言 `'720p 全能版'` 与 `'720p 旗舰版'`；在 `5a28f66e9` 旧逻辑上两条均原样返回（实测），当前逻辑均正确剥离。

## 回归验证

### 中点分隔符与小数版本号模型前缀剥离

- 输入范围：来自内置快照与网关格式的全量 `(modelId, modelName, groupLabel)` 组合，含 `H3 视频·高速档`、`H3 视频·升级画质档`、`H3 视频 Pro`、`Seedance 2.5 480p 经济档（¥0.92/秒）` 及 `Muse Video 2.0 经济版`。
- 性质：共享归一化函数 `formatChannelGroupDisplayLabel` 必须剥离前缀后的空格或中点分隔符（禁止落回更短前缀残留 `视频·` 或 `视频 Pro`），并支持连字符小数版本号模型 ID（`seedance-2-5` → `Seedance 2.5`）在缺少 `displayName` 时仍准确剥离前缀。
- 属性用例：`plugins/packages/client-shared/test/model-contracts.test.mjs`
- 撤回后失败：在内存临时恢复 `plugins/packages/client-shared/src/model-contracts.js` 至修复前提交 `3ff32fcbd`，运行 `node --test plugins/packages/client-shared/test/model-contracts.test.mjs`，用例 `normalizes gateway channel group display labels across models and edge cases` 报 `AssertionError [ERR_ASSERTION]: actual: '视频·高速档', expected: '高速档'`。
- 恢复后通过：恢复修复代码后重跑同一命令，结果 `tests 10, pass 10, fail 0`（退出码 0）。

### 多词子型号共享父级前缀剥离与括号防回落

- 输入范围：`GPT Image 2.6 Flare`、`GPT Image 2.6 Sunburst`（含仅传 `modelId` 场景）复用 `GPT Image 2.6 经济版`，虚构子型号 `Seedance 2.6 Pro Max` 复用 `Seedance 2.6 Pro 720p 全能版`（3 词父级前缀）、`Seedance 2.6 Pro Max Turbo` 复用 `Seedance 2.6 Pro Max 720p 旗舰版`（4 词父级前缀），以及 `H3 视频（高速）` 与 `H3 视频` 边界写法。
- 性质：共享归一化函数 `formatChannelGroupDisplayLabel` 按词数从长到短尝试全部父级多词前缀（`tokens.length - 1` 至 `2`），并在长前缀精确命中或紧跟括号时中止匹配，阻止回落到短前缀造成残缺文案。
- 属性用例：`plugins/packages/client-shared/test/model-contracts.test.mjs`
- 撤回后失败：在工作树临时恢复 `plugins/packages/client-shared/src/model-contracts.js` 至修复前提交 `5a28f66e9`，运行 `node --test plugins/packages/client-shared/test/model-contracts.test.mjs`，结果 `tests 8, pass 7, fail 1`，报 `AssertionError [ERR_ASSERTION]: actual: 'GPT Image 2.6 经济版', expected: '经济版'`。
- 恢复后通过：恢复修复代码后重跑同一命令（基于本次提交），结果 `tests 8, pass 8, fail 0`（退出码 0）。
