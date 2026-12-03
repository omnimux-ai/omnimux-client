# P4 Spec: Persistent Sequential ScrubCache, Bilingual Visual Synonyms, Auto-Indexing, and Deterministic Planner

Status: Implemented in PR #652 (`feat/clip-scrub-cache-auto-planner-p4`, Closes `#651`)

## 目标

围绕 `robbietilton/Editroom` 架构对比识别的三项高杠杆能力完成 P4 全量交付，同时严格守住 `omnimux-clip` 共 18 个注册工具的预算上限：

1. **Persistent Sequential ScrubCache**：在热内存 LRU（`ScrubFrameCache`）之下补齐基于 `ChunkStore` / `IndexedDbChunkStore('openreel-scrub-cache')` 的 L2 持久化分桶缓存与受 `sharedPlaybackGate` 节流的单调递增顺序预热。
2. **Bilingual Visual Synonyms & Project Auto-Indexing**：在本地媒体索引自动派生标准化 `visualTags`，支持中英视觉同义词加权检索（直接命中严厉高于纯同义词命中），并补齐整项目 SHA-256 去重批量建索与导入/保存后台非阻塞自动建索。
3. **Deterministic Zero-LLM AutoPlanner & Timeline Improver**：扩展 `clip_analyze`（新增 `plan`、`improve` 及整项目 `media_index`）与 Host HTTP 同源接口，确定性合成零 LLM 粗剪骨架与按安全执行序排列的时间轴巡检修复批次。

## 假设

1. 将 L2 持久化分桶与热内存帧 LRU 分离为独立键空间（`scrubBucketKey` 与 `scrubFrameKey`），并在 `getNearest` 每次 `await` 之后复检 `disposed`/`signal.aborted` 且校对 `memoryCache.set` 返回值，即可消除跨会话重建后的长期卡顿、销毁竞态与超额关闭引用问题。
2. 文档侧保持原始语义文本与真实 `visualTags`（不把同义词展开注入摘要文本，防止纯同义词命中触发 `exactBonus`），只在查询侧经 `tokenizeSearchQuery`（保留 `low-light`、`9:16` 等复合词与子词）扩展同义词并在较低权重计分，可稳定保持精确匹配排序在先。
3. 由 `buildRoughCutPlan` 与 `buildTimelineImprovements` 严格遵从 OpenReel 原生约束（100 条操作上限、音轨类型匹配、`image` 片段不触发 ducking、`dialogue` 仅设角色避免互相闪避、锁定轨道只回报 `actionable: false`、以及「非位置属性修改 → 倒序 `remove_range` → 动态 `cut_transcript_ranges`」）生成的方案，可直接投入无头及实时 `clip_edit` 一次通过校验并闭环消除黑场空洞。

## 工具与 HTTP 契约（保持 18 工具预算）

1. `clip_analyze(mode: "media_index")` / `POST /omnimux-clip/api/projects/:id/media/index-all`：
   - 仅传 `projectId`（可选 `limit` 1..25）时触发 `indexProjectMedia`，跳过已缓存与缺失/占位项后按 SHA-256 去重批量建索，强制校验画布会话绑定且拒绝原始 `path`/`sourceUrl`（`403 path-denied`）。
   - `index.js`、`headlessEdit.js` 与 `http/routes.js` 接入 `createProjectAutoIndexer`，仅在真实写盘导入/提交新素材后异步排入去重队列，不在干跑或草稿暂存期触发。
2. `clip_analyze(mode: "plan")` / `POST /omnimux-clip/api/projects/:id/plan`：
   - 参数：`projectId`、`style`（`documentary` | `highlights` | `montage` | `narrative`）、可选 `targetDurationSec`（1..3600）、`aspectRatio`（`16:9` | `9:16` | `1:1` | `4:5` | `21:9`）、`beats[]`（2..1000）、`maxClips`（1..60）、`targetLufs`（-36..-5）。
   - 输出：`{ mode: "plan", projectId, style, targetDurationSec, requestedTargetDurationSec?, aspectRatio?, mediaConsidered, summary, chapters, operations, rationale }`。
3. `clip_analyze(mode: "improve")` / `POST /omnimux-clip/api/projects/:id/improve`：
   - 参数：`projectId`、`targetLufs`、`maxStaticShotSec`（2..60）、`minPauseSec`、`keepPauseSec`、`focus[]`（`gaps` | `pauses` | `fillers` | `audio` | `visual` | `pacing`）；显式拒绝跨模式字段（如 `fillerPhrases`、`beats`、`style`）。
   - 输出：`{ mode: "improve", projectId, revision, focus, findingCount, categoryCounts, findings, operations, operationCount }`。

## 证伪方式

1. `src/client/scrubCache.test.js` 与 `src/client/scrubCache.e2e.test.js`：
   - 证伪异步销毁竞态、L1 预算超限关闭帧返回、`store.close()` 调用、多并发 `cancelWarming`、单调递增预热、`PlaybackGate` 阻塞让渡，以及真实编译产物 `lib/client.js` 与真实 DOM/Canvas/Mocked IDB 环境下的 `PersistentScrubCache` 端到端闭环。
   - 若撤掉 `getNearest` 的 `disposed`/`stored` 检查或关闭 `PlaybackGate` 让渡等待，对应断言立即失败。
2. `src/timeline/autoPlanner.test.js`：
   - 将 `autoPlanner.js` 中 `remove_range` 的倒序排列改为升序后，断言 `Expected descending remove_range order` 立即失败，恢复后 467+ 全套通过。
   - 同时显式验证 35+ 镜头 100 操作预算硬上限、纯 `image` 轨自动新建 `video` 轨、锁定轨道阻断标注与零 `TRACK_LOCKED`、`dialogue` 无自闪避、`0.3s` 短素材越界保护、`aspectRatioOf(project.settings)`、`"low-light clip"` 同义词保留以及已缓存资产不挤占未索引 `limit`。
