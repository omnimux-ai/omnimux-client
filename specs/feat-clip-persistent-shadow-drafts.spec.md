# feat(clip): Host 影子草稿跨重启持久化与生命周期延长

## 假设

1. 将内存影子草稿默认 TTL（`DEFAULT_SHADOW_DRAFT_TTL_MS`）从 15 分钟延长至 2 小时（实时编辑器自动继承），并为 Host 无头影子草稿增加基于异步文件系统（`0o700` 目录、`0o600` 原子写入、`O_NOFOLLOW` 读取）的 24 小时磁盘持久化（`PERSISTENT_SHADOW_DRAFT_TTL_MS`），可避免长任务或插件重载/Host 重启后丢失多轮暂存成果。
2. 在恢复前强制校验会话归属、工作流绑定与活跃实时租约（防止越权或读写竞争），并在持久化层剥离运行时瞬态字段、严格校验 schema（损坏记录 fail-closed）、限制单工程最多保留 8 份（`DEFAULT_PERSISTENT_SHADOW_DRAFT_MAX_PER_PROJECT`），可在不增加启动扫描开销的前提下保持安全隔离与磁盘有界。
3. 在草稿摘要与回执中透出可选 `expiresAt` 整数时间戳，可让 Agent 明确判断草稿剩余有效期而不必盲目重开。

## 证伪方式

1. 确定性单测与重启恢复测试（`plugins/plugins/omnimux-clip/src/paths.test.js`、`shadowDraft.test.js`、`shadowDraftPersistence.test.js`）：
   - 核验新建 `createClipTools` / `createHeadlessEditRunner` 实例后，已暂存草稿仍可经 `clip_get({ draftId })`、`clip_snapshot({ draftId })`（注入 `headlessSnapshotRenderer`）、第二轮 `clip_edit(stage)`、`inspect` 恢复，且 `commit` / `committed_noop` / 过期 `discard` 后正确删除磁盘文件。
   - 核验跨会话读取或操作返回 `DRAFT_NOT_FOUND` 且不破坏原文件；外部修订推进后返回 `REVISION_CONFLICT`（`discard` 仍可清理）；超 24 小时过期读取返回 `DRAFT_NOT_FOUND` 并清理文件；损坏或 schema 不符 JSON fail-closed；符号链接文件与目录均返回 `path-denied`。
   - 核验 POSIX 下落盘文件权限为 `0o600`、瞬态字段被剥离、单工程超过 8 份时按更新时间淘汰最旧草稿且不误删当前 `keepDraftId`、活跃实时租约在读盘前触发 `REVISION_CONFLICT`、以及磁盘存在遗留草稿时 Host 启动仍零急切加载 `openreel-headless-edit.js`。
2. 全量门禁：`omnimux-clip` 与 `omnimux-viewer` 构建、`omnimux-clip` 全量单测、`verify:tools`、`test-agent-tools.mjs --all --budget`、`verify:skills` 与 `corepack pnpm prepush:check` 均通过，且 `skills/clip-craft/SKILL.md` 保持 `<= 140 行 / 11000 字节`。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture
- 决策边界：延长 `omnimux-clip` 影子草稿默认生命周期、新增 Host 无头草稿异步持久化与懒恢复层、在摘要回执中增加可选 `expiresAt`，并同步更新 `CLIP_PROMPT`、`SKILL.md` 与工具契约清单；不改变实时编辑器的撤销栈语义、不引入后台启动扫描、不新增工具数量。

### 对标 1：robbietilton/Editroom

- 来源：robbietilton/Editroom
- 固定版本：34eefa77b8a76a6d012d4a7f98cae8efae62f0bd
- 证据引用：https://github.com/robbietilton/Editroom/blob/34eefa77b8a76a6d012d4a7f98cae8efae62f0bd/Editroom/Magic/MCPDraft.swift
- 证据等级：source-read
- 许可证核验：MIT，仅借鉴多步草稿独立隔离与提交前预览理念，未复制 Swift/AppKit 源码。
- 借鉴点：草稿状态独立于已提交主时间轴，允许多步编辑与帧预览在提交前反复检查并按净差分合入。
- 不采用及原因：不依赖单一驻留桌面进程维持草稿存活，因为在插件宿主模型下插件重载或进程重启必须能无损恢复无头草稿。
- 反面样本或已知限制：纯内存草稿在宿主重启或长任务超时后直接丢失，迫使 Agent 重做全部暂存批次。

### 对标 2：Augani/openreel-video

- 来源：Augani/openreel-video
- 固定版本：ed150e8900a6b75713d4fd57418ea132e1a0a888
- 证据引用：https://github.com/Augani/openreel-video/blob/ed150e8900a6b75713d4fd57418ea132e1a0a888/packages/agent/src/headless-host.ts
- 证据等级：source-read
- 许可证核验：MIT，仅借鉴无头宿主快照隔离与回滚语义，未复制上游代码。
- 借鉴点：无头宿主以可序列化工程快照作为草稿与回滚边界，确保失败批次不污染已落盘工程。
- 不采用及原因：不在 `HeadlessHost` 启动时全量预载磁盘项目或草稿，改为按 `(projectId, draftId)` 懒加载以保持零启动税。
- 反面样本或已知限制：启动期全量扫描草稿目录会增加主线程 I/O 负担，且在大量项目存在时放大冷启动延迟。

### 对标 3：nexu-io/openmotion

- 来源：nexu-io/openmotion
- 固定版本：7390abc9237e80bf1846d5975f00a532c5c5466c
- 证据引用：https://github.com/nexu-io/openmotion/blob/7390abc9237e80bf1846d5975f00a532c5c5466c/shared/phase1-tools.ts
- 证据等级：source-read
- 许可证核验：Apache-2.0，仅借鉴明确生命周期状态、幂等校验与失败区分原则，未复制代码或文案。
- 借鉴点：草稿与修订冲突需显式可判别（如版本号校验与到期时间），落盘写入与丢弃状态严格区分。
- 不采用及原因：不另起独立的持久化任务数据库或 SQLite 表，复用本仓已有的 `<dsh home>/omnimux/clip/` 沙箱 JSON 存储模型与原子重命名模式。
- 反面样本或已知限制：引入额外数据库依赖会增加打包与迁移复杂度，而单工程最多 8 份原子 JSON 已满足有界容量与并发隔离需求。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（OmniMux Baseline：维持 15 分钟纯内存草稿） | 零代码变更 | 插件重载、Host 重启或长任务超过 15 分钟即丢失全部暂存批次 | 跨轮次分析、渲染与用户确认后无法继续提交既有草稿 | 放弃 |
| 方案 B（引入全局 SQLite 草稿表并在启动时预扫清理） | 可集中索引与查询过期草稿 | 新增存储依赖与启动 I/O 开销，扩大攻击面与迁移负担 | 大工程快照频繁读写时可能阻塞或增加宿主冷启动耗时 | 放弃 |
| 方案 C（实时内存 TTL 延至 2 小时 + Host 异步原子 JSON 持久化 24 小时 + 按需懒恢复） | 零新依赖、零启动扫描、跨重启无缝恢复、严格 `0o600`/`O_NOFOLLOW`/会话隔离与单工程 8 份有界淘汰 | `getShadowDraft` 与 `clearShadowDrafts` 变为异步，需更新少量调用方 | 实时编辑器内尚未落盘的 `liveShadowDrafts` 仍为内存态（TTL 延至 2 小时）；Host 磁盘文件损坏或符号链接时 fail-closed 拒止 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若重启后无法恢复有效草稿、跨会话能读出或删除他人草稿、损坏 JSON 导致未捕获崩溃或静默回退、符号链接绕过存储域校验、出现同步文件 I/O、或 Host 启动提前加载 `openreel-headless-edit.js`，即推翻重修。
- 最小实验：执行 `paths.test.js`、`shadowDraft.test.js`、`shadowDraftPersistence.test.js`、`host-startup.test.js` 及全量 `omnimux-clip` 测试与 `prepush:check`。
- 原创与许可证声明：本变更全部为原创实现，复用本仓既有 `clip` 路径域、`ClipDomainError` 与原子临时文件写入模式，未复制第三方代码、模板或资产。

## 旧标准变更

- `plugins/plugins/omnimux-clip/src/timeline/shadowDraft.test.js` :: `enforces session/project isolation, TTL expiry, bounded LRU eviction, and expectedBatchCount guard`
  - 原断言：`assert.equal(DEFAULT_SHADOW_DRAFT_TTL_MS, 15 * 60_000)`。
  - 变更理由：本 PR 将默认内存影子草稿 TTL 从 15 分钟延长至 2 小时，以覆盖长任务与多轮确认等待窗口（实时编辑器 `liveShadowDrafts` 自动继承）。
  - 新期望证据：该用例更新为 `assert.equal(DEFAULT_SHADOW_DRAFT_TTL_MS, 2 * 60 * 60_000)`。
- `plugins/plugins/omnimux-clip/src/timeline/shadowDraft.test.js` :: `enforces canvas binding auth and live-lease conflict on clip_get({ draftId })`
  - 原断言：同步 `assert.throws(() => runner.getShadowDraft(...), (e) => e.code === 'REVISION_CONFLICT')`。
  - 变更理由：支持按需从异步磁盘持久化层懒恢复草稿，`runner.getShadowDraft` 改为返回 Promise 的 `async` 方法，且严禁在 Host 主线程执行同步文件 I/O。
  - 新期望证据：该用例更新为 `await assert.rejects(() => runner.getShadowDraft(...), (e) => e.code === 'REVISION_CONFLICT')`，并在 `shadowDraftPersistence.test.js` 覆盖重启恢复与租约优先校验。
