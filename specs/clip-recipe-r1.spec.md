# Spec: 视频复刻配方 R0 基线与 R1 最小产品闭环 (#490)

## 问题与目标

当前产品已具备两段基础能力，但两者之间缺少可持久化的中间契约：
1. `omnimux-inspiration` 的灵感拆解已产出结构化分析（`deconstruction` / `analysis_results`），`omnimux-clip` 的 `clip_analyze` 与 `clip-recreate` 技能支持节拍与字幕级复刻。
2. 然而每次拆解结果仅留在单次会话或单个灵感详情中，无法作为独立可编辑的「复刻配方」资产沉淀复用，导致把同一爆款视频模板套用到多个商品时，每次都需要从零拆解并靠长提示词临时对齐镜头与花字。

本规格面向 **15 至 60 秒电商与 UGC 短视频**，分两阶段交付：
- **R0（零产品改动的真实跑通与基线建立）**：验证云端语音识别工具（`omnimux_speech_to_text`，`verbose_json`）导入字幕时间轴的效果，并以 1 条真实已拆解视频灵感手工沉淀 `omnimux.replication-recipe/v0.1` 配方文件，依次套拍 2 个不同商品并导出成片，用真实数据定稿格式并形成前后对比基线。
- **R1（最小产品闭环）**：
  1. 在 `omnimux-assets` 复用既有 `knowledge` 资产类型与 `复刻配方` 标签方案（Option A），在宿主服务补齐 `writeTextFile` 契约并保留 `expectedEtag` 乐观锁。
  2. 在 `omnimux-clip` 落地 `src/recipes/schema.js`、`src/recipes/store.js`、Agent 工具（`clip_recipes`、`clip_recipe_save`）及同源 HTTP 路由（`GET /recipes`、`GET /recipes/:assetId`、`POST /recipes/validate`、`POST /recipes`、`PUT /recipes/:assetId`），同步更新 `clip-recreate` 技能说明，并在对话中通过 `@配方/名称` 复用。
  3. 在 `omnimux-inspiration` 灵感详情页提供「存为配方」快捷入口（未完成拆解时禁用并提示「先完成拆解」），遵守前端演示先行规则后再合入插件。

暂不纳入 R1 的范围（留待 R2 及以后）：批量多商品自动队列生成界面、剪辑器时间轴反向一键导出配方、配方转化率统计与公开市场分发。

## 对标研究与取舍

1. **格式借鉴（OpenMotion `Motion.md` 与结构拆解实践）**：
   - 参考 `Motion.md` 将视频复刻显式拆解为设计策略、分镜时间轴、槽位约束与校验检查点四层的思想，结合短视频剪辑工具可落地的声明式参数，沉淀为可机器校验的 `omnimux.replication-recipe/v0.1` JSON 契约，避免每套模板维护高耦合的 TSX 动效源码。
   - 同时保留「不可替换要素（`keep`）」与「时间点视觉自检（`checks[].atSec`）」字段，解决单纯按时长切段却丢失原片钩子节奏与屏幕遮挡排查的问题。
2. **工作流与入口借鉴（[研究与决策指引](../docs/development-research.md)）**：
   - 参考同类电商复刻产品把「灵感拆解」与「选品套拍」串联成连贯工作流的思路，不强迫用户在两个无关弹窗之间手动复制粘贴大段 Markdown，而是通过灵感详情页「存为配方」一键把拆解结论带入创作会话并沉淀为 `omnimux-assets` 资产，之后任意新会话直接 `@配方/名称` 叠加 `@商品` 启动套拍。
3. **存储方案取舍（Option A vs 扩展 `ASSET_TYPES`）**：
   - `omnimux-assets` 当前限定 `ASSET_TYPES` 为六类固定枚举，且涉及列表过滤、分类胶囊与提及引用。本阶段选择 **Option A**：配方保存为 `type: 'knowledge'`、标签包含 `复刻配方` 的本地资产，正文存于 `recipe.json`；读取扫描时同时兼容 `type: 'custom'` 且带 `复刻配方` 标签与 `recipe.json` 的用户手动归档。这样零破坏既有资产类型契约，后续若升级独立顶层分类也可平滑迁移。
4. **并发与工具安全边界**：
   - `assetLibrary.writeTextFile` 对外暴露并严格透传 `expectedEtag`，严禁提供跳过冲突检查的 `force` 参数。
   - `clip_recipes` 仅读取与校验结构，对应分级 `L2`（无需 `confirm`）；`clip_recipe_save` 仅向资产库写入或基于 `expectedEtag` 更新 `recipe.json`，不修改或删除时间轴媒体且具备可追溯版本，对应分级 `L1`（依赖 `expectedEtag` 防止并发覆盖）。

## R0 基线记录

范围：隔离 Dev 实测，1 条已拆解的 23.2 秒英文竖版口播视频，2 个不同品类的商品。只记录计数、时长与结果，不含素材标题、作者与本机路径。

- **云端语音识别（`omnimux_speech_to_text`，`verbose_json`）**：英文 23.26 秒音频返回 6 段，耗时 12.39 秒；中文 30.25 秒音频返回 20 段，耗时 14.89 秒。两次响应都没有 `words` 字段，只有片段级时间戳。英文有一段长达 97 字符，中文末段结束时间比实测时长晚约 0.3 秒。
- **字幕导入（`import_subtitles`）**：目标工程未在右侧编辑器打开时，`clip_edit` 与 `clip_analyze` 全部返回 `EDITOR_NOT_VISIBLE`，字幕回读为 0 条。授权 `clip_open` 并把媒体放入会话工作区后重试，6 条英文字幕回读成功，时间戳与转写一致。会话工作区外的路径返回 `path-denied`。
- **节拍分析（`clip_analyze` beats）**：返回 120 BPM、47 个拍点、12 个强拍，置信度为 0。该值是默认回退，不可当作参考视频的真实节奏。配方里的 `bpmHint` 来自抽帧切点间隔（约 0.85 秒）与音轨周期测量。
- **`video_analyze`**：对同一视频返回 `invalid output: value is not lossless JSON`，本次未修复，只记录。
- **配方生成**：Agent 读取灵感拆解、本地抽帧与音轨测量后写出一份配方，6 段、11 个槽位、10 个检查点，段落总长 23.20 秒，耗时约 2.6 分钟（配方写入与校验阶段）。参考取证阶段约 3.9 分钟。
- **一模两品套拍**：两个商品均为香水，与配方里的服装场景不同品类，真人、道具、反转镜头与音乐槽位无法按原意满足，全部用商品图排版、标题卡与静音替代。
  - 商品 A：时间轴 6 段 23.20 秒。首轮 `clip_edit` 因标记不存在失败 1 次，修正后提交；`clip_snapshot` 首轮发现片尾色带与标题同轨重叠、前半段标题未出现，修改后 10 个检查点复检通过，`clip_diagnostics` 归零，导出 1080×1920、30 fps、23.20 秒，全片无黑场。出现 2 次 `clip_edit` 报错与 1 轮视觉纠偏。
  - 商品 B：沿用 A 已验证的标题层级，一次构建，`clip_diagnostics` 与 10 个检查点首轮通过，导出 1080×1920、30 fps、23.20 秒。无纠偏。
  - 两支成片已用 ffprobe 核对时长与画幅，并抽 4 个检查点帧做目视核对：文案与商品图没有遮挡主体，片尾促销字清晰。
  - 整个第 2 步（含字幕验证）Dev Agent 耗时约 20 分钟，其中工具调用报错与重试占比明显。本次没有拿到每个商品的单独墙钟数。
- **门槛结论**：两个商品均成功导出，v0.1 能表达参考视频的 6 段叙事与检查点，R0 门槛通过。

### 基于 R0 对 v0.1 的调整

1. 不要求词级时间戳。字幕按片段级对齐，`captions.style` 为 `word-highlight` 而响应无 `words` 时只给警告。
2. `slots[].kind`、`shot.kind`、`transitionOut.type`、`captions.style` 取自由词表（任意非空字符串）；真实配方里出现 `character`、`scene`、`prop`、`media`、`video`、`audio`、`image`、`text`，`cut`、`none`，枚举会过早出错。
3. `beatAnchor` 接受非负数或字符串（真实值有 `none`、`drop`、`beat`）。
4. 新增可选 `slots[].fallback`：跨品类套拍时必须有显式替代说明（R0 里 Agent 靠临时约定完成）。
5. 段落总长必须落在 `scope.durationSec` 的 min 到 max 之间，容差 0.5 秒，否则 `recipe-invalid`。
6. 未知的 `graphics[].templateId` 只给警告。
7. `audio.ducking.amountDb` 取正数表示压低幅度（真实配方写 8），草案示例里的负数改为正数。

## 附录：配方格式草案（`omnimux.replication-recipe/v0.1`）

### 顶层字段约定

| 字段 | 必填 | 类型与约束 | 说明 |
| --- | --- | --- | --- |
| `schema` | 是 | 常量 `'omnimux.replication-recipe/v0.1'` | 配方格式版本标识 |
| `name` | 是 | 非空字符串（≤ 40 字符） | 配方名称，同步用于资产标题与 `@配方/名称` 引用 |
| `summary` | 是 | 非空字符串 | 一句话说明爆款结构逻辑与适用卖点 |
| `source` | 是 | `{ kind, inspirationId?, url?, author?, rights, capturedAt? }` | 来源追溯；`kind` 如 `inspiration` / `url` / `manual`，`rights` 为 `reference-only` 或 `licensed` |
| `scope` | 是 | `{ categories[], platforms[], aspect, durationSec: { min, max }, language? }` | 适用类目、目标平台、画幅（`9:16` / `16:9` / `1:1` / `4:5`）与时长范围 |
| `audio` | 是 | `{ voiceover, music: { bpmHint?, beatSync? }, ducking: { enabled, amountDb? } }` | 配音风格、背景节拍策略与人声压低配置 |
| `captions` | 是 | `{ style, maxCharsPerLine? }` | 字幕样式预设与单行字数上限 |
| `segments` | 是 | 非空数组 | 按时间顺序排列的分镜结构，每段含 `id`、`role`、`durationSec`、`beatAnchor?`、`shot`、`copy`、`graphics`、`transitionOut`、`slots` |
| `slots` | 是 | 非空数组 | 套拍需替换的素材槽位定义，含 `id`、`kind`、`required`、`from`、`constraints?` |
| `keep` | 是 | 字符串数组 | 复刻时必须保留的结构要素或节奏原则 |
| `checks` | 是 | 非空数组 | 导出前视觉自检检查点 `{ atSec, expect }` |
| `notes` | 否 | 字符串 | 额外制作备注 |

### 分镜与槽位核心结构示例

```json
{
  "schema": "omnimux.replication-recipe/v0.1",
  "name": "3秒痛点对比测评",
  "summary": "前3秒强痛点近景勾住停留，中段快切产品演示，结尾双利益点收口引导下单",
  "source": {
    "kind": "inspiration",
    "rights": "reference-only"
  },
  "scope": {
    "categories": ["家居清洁", "个护日用"],
    "platforms": ["tiktok", "reels"],
    "aspect": "9:16",
    "durationSec": { "min": 15, "max": 35 },
    "language": "zh-CN"
  },
  "audio": {
    "voiceover": "fast-casual-ugc",
    "music": { "bpmHint": 118, "beatSync": true },
    "ducking": { "enabled": true, "amountDb": 14 }
  },
  "captions": {
    "style": "bold-center-highlight",
    "maxCharsPerLine": 12
  },
  "segments": [
    {
      "id": "hook",
      "role": "痛点开场钩子",
      "durationSec": 3.0,
      "beatAnchor": 0,
      "shot": { "kind": "close-up", "camera": "handheld-push", "notes": "前0.5秒直接展示对比前后反差" },
      "copy": { "template": "{{痛点提问}}？实测{{核心变化}}", "maxChars": 16 },
      "graphics": [{ "templateId": "headline-pill-top", "params": { "tone": "accent" } }],
      "transitionOut": { "type": "hard-cut", "durationSec": 0 },
      "slots": ["pain_point_clip", "hook_headline"]
    },
    {
      "id": "demo",
      "role": "实测卖点展示",
      "durationSec": 12.0,
      "shot": { "kind": "detail-montage", "notes": "每2至3秒切换细节近景" },
      "copy": { "template": "{{卖点1}}，{{卖点2}}一次搞定", "maxChars": 24 },
      "graphics": [],
      "transitionOut": { "type": "crossfade", "durationSec": 0.2 },
      "slots": ["product_hero", "product_detail_broll"]
    }
  ],
  "slots": [
    { "id": "pain_point_clip", "kind": "video", "required": true, "from": ["product", "user-upload"] },
    { "id": "hook_headline", "kind": "text", "required": true, "from": ["product", "agent-copy"], "constraints": { "maxChars": 16 } },
    { "id": "product_hero", "kind": "image-or-video", "required": true, "from": ["product"] },
    { "id": "product_detail_broll", "kind": "image-or-video", "required": false, "from": ["product", "stock"] }
  ],
  "keep": ["0到3秒必须出现反差画面与顶栏钩子花字", "全片总时长不超过35秒"],
  "checks": [
    { "atSec": 1.0, "expect": "首屏钩子标题与主画面居中无遮挡" },
    { "atSec": 6.0, "expect": "产品特写清晰展示，字幕位于安全区且不与产品主体重叠" }
  ]
}
```

## 假设

1. 当 `omnimux-assets` 的 `assetLibrary` 暴露带 `expectedEtag` 校验的 `writeTextFile` 方法，`omnimux-clip` 实现遵循 `omnimux.replication-recipe/v0.1` 的 Schema 校验、资产库读写适配、`clip_recipes` / `clip_recipe_save` 工具与对应 `/recipes` HTTP 同源接口，并配合更新后的 `clip-recreate` 技能使用时：Agent 与界面均可在不破坏既有 `ASSET_TYPES` 枚举与资产并发锁的前提下完成配方的保存、检索、校验、增量编辑与 `@配方` 复刻套拍。
2. 当 `omnimux-inspiration` 灵感详情在已拆解状态提供「存为配方」快捷入口并在未拆解时显式禁用且提示原因时：用户可零复制粘贴地把灵感拆解结论送入对话固化为配方，且所有 UI 状态在亮暗双主题与窄屏下均满足设计体系与文案规范。

## 证伪方式

1. 暂存（`git stash push`）本 PR 在 `omnimux-assets/src/index.js`、`omnimux-clip/src/recipes/`、`omnimux-clip/src/tools.js`、`omnimux-clip/src/http/routes.js` 与 `omnimux-inspiration` 前端入口的生产改动。
2. 运行受影响包的新增与核心单测（`omnimux-assets` 并发 etag 写测试、`omnimux-clip` 的 `schema.test.js`、`store.test.js`、`tools.test.js`（含工具与 HTTP 同源用例）、`tests/integration/clip-recipe-assets.test.mjs` 与 `omnimux-inspiration` 的入口状态测试）：预期 Schema 校验、资产库保存与冲突拒绝、HTTP 与工具双面一致、`writeTextFile` etag 锁定及「存为配方」按钮禁用与跳转断言直接失败。
3. 恢复改动（`git stash pop`）并执行 `build:all` 后复跑上述全部单测与工作区门禁，确认全部转绿。

## 验收标准

1. **R0 基线与格式定稿**：使用真实已拆解视频灵感与 Dev 环境实测 `omnimux_speech_to_text`（或记录真实渠道阻塞）及一模两品手工套拍，产出 2 条可导出的成片，并在本文「R0 基线记录」完成客观数据回填与格式校准。
2. **资产库受控写入（`omnimux-assets`）**：`assetLibrary` 服务暴露 `writeTextFile`，缺失、非法或过期 `expectedEtag` 稳定返回冲突错误且不覆盖文件，不暴露绕过锁的强制写参数。
3. **配方 Schema 与 Store（`omnimux-clip`）**：`omnimux.replication-recipe/v0.1` 能校验结构与分镜时长关系并支持常见字段校验报错（`recipe-invalid` / `recipe-conflict` / `recipe-not-found`）；`store` 能通过 `assetLibrary` 读取 `knowledge` 与带 `复刻配方` 标签且含 `recipe.json` 的资产，兼容读取 `custom` 归档。
4. **双面工具与 HTTP 同源契约**：`clip_recipes`（`list` / `get` / `validate`）与 `clip_recipe_save`（新建与基于 `expectedEtag` 更新）和 `GET /recipes`、`GET /recipes/:assetId`、`POST /recipes/validate`、`POST /recipes`、`PUT /recipes/:assetId` 共享同一领域实现与错误映射；[插件工具契约清单](../plugins/docs/contracts/plugin-agent-tools-inventory.md) 同步更新并通过校验。
5. **灵感入口与 UI 规范（`omnimux-inspiration`）**：先交付高保真 HTML 演示并在真实浏览器通过亮暗主题与窄屏审查；未拆解灵感详情按钮处于禁用态并显示明确「先完成拆解」提示，已拆解灵感可点击触发带入对话工作流；全程使用语义 Token 且无中点分隔符。
6. **门禁与真实运行验证**：全仓 `build:all`、全部单测与静态门禁（含 `bundle-lock.mjs --check`、`workspace-check.mjs --check`、`verify:tools`、`check:boundaries`、`verify:dsw-tokens`）通过；Dev 真实运行态完成 R1 闭环并可与 R0 基线客观对比。

## 旧标准变更

以下三个既有用例的期望随工具清单从 11 个增至 13 个而改变，不是削弱。新增的 `clip_recipes` 与 `clip_recipe_save` 的行为由新增用例逐项断言：工具与 HTTP 共用同一实现和错误映射、etag 冲突、缺少资产库时的失败、鉴权。旧断言写死 11 个工具名，新工具注册后必然失败，所以必须改为 13 个。新期望的证据是 `tools.test.js` 里三处名单都包含两个新工具，且整个文件通过。

- `plugins/plugins/omnimux-clip/src/tools.test.js` :: `registers the ten Clip tools and forwards the Cordis execution identity`
- `plugins/plugins/omnimux-clip/src/tools.test.js` :: `registers the ten tool names including clip_templates`
- `plugins/plugins/omnimux-clip/src/tools.test.js` :: `registers tools, prompt and clipEditor seam`
