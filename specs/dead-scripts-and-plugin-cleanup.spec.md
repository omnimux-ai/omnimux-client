# 清理失效脚本、公共组件库孤儿导出及插件死代码规格

关联工单：#976

## 假设

1. 经全仓引用核验，`plugins/scripts/` 下 6 个历史脚本（`builtin-apps-browser-qa.mjs`、`transpile-creatify-workflows.mjs`、`verify-no-external-builtin-assets.{mjs,test.mjs}`、`patch-asar-agent-presets.{mjs,test.mjs}`）、`dsh-ui-kit` 的 `social-seat` 子路径与 `StageHeader`/`ActionRow` 垫片、`omnimux` 的 `src/text/chat.js` 重复环境变量读取、`omnimux-clip` 的旧版 `timelineStore`/`useTimelineStore` 与 `src/timeline/{views,appendAdapter,ops,diagnostics,time}.js` 及 `@paper-design/shaders-react` 依赖、`omnimux-video` 未使用的 `execute(req)` 与重复 `-y` 参数均无生产调用方，移除不会改变现行运行时契约。
2. 必须显式保留仍在生产或宿主链路使用的模块：`plugins/scripts/lib/asar-integrity-engine.mjs`（被 `host-runtime-layout.mjs` 引用，其 5 项单测迁入 `plugins/scripts/asar-integrity-engine.test.mjs` 并保留 CI runner 接线）、`dsh-ui-kit/src/icons/compat-icons.tsx`、`omnimux` 的 `src/apps/`、`api-apps.js`、`conversation-box.js` 样式排除项、`omnimux-app-open`、`plugins/plugins/omnimux/src/media/errors.js`（核查发现仍被 37 个文件引用：23 个非测试文件与 14 个 `.test.*` 文件，其中 `src/media/speech.test.js` 与 `src/official/provider-isolation.test.js` 含既有动态测试写法，仅改导入路径也会触发不可豁免的静态语法门禁）、`omnimux-clip` 的 `timelineTypes.js`、`src/store/legacyProject.js`、`autoPlanner.test.js`、`shadowDraft.test.js`、`@paper-design/shaders` 以及 `omnimux-video` 的 `src/host-seat.js` 与 `DSH_VIDEO_*`。
3. `omnimux-clip` 与 `omnimux-video` 的 `dsh.manifest.json` `seamsConsumed` 字段与 `src/index.js` 真实 `ctx.get` / `readSeat` 消费集合对齐并重建 `plugins/plugins.registry.json`，可消除清单漂移。
4. `omnimux-influencer` 在工单 #976 中提及的历史遗留项（`uploads.js`、`service.js`、`BuilderPanel.jsx`、`.inf-seg-pill`、`.inf-tabs-status`、`/state`）在当前主干已完成重整移除，本次仅复核确认并记录。

## 证伪方式

1. `node scripts/verify-lockfile-registry.mjs` 与 `corepack pnpm --filter dsh-ui-kit run build && typecheck && test`：若公共组件库导出或锁文件不一致，则说明删除范围越界或漏改调用方。
2. `corepack pnpm --dir plugins run build:all`、`registry:verify` 与受影响插件测试（`omnimux`、`omnimux-clip`、`omnimux-video`、`omnimux-influencer`）：若任何构建、注册表校验或单测失败，则说明待删符号或依赖仍被使用。
3. `node --test plugins/scripts/verify-governance-registry.test.mjs plugins/scripts/verify-ci-gates.test.mjs` 与 `node plugins/scripts/verify-plugin-load.mjs && node plugins/scripts/test-agent-tools.mjs --budget`：若治理清单、门禁测试、插件加载或工具预算失败，则需补齐修正。
4. `node scripts/prepush-check.mjs` 与 `node plugins/scripts/verify-decision-research.mjs . origin/main`：验证公共边界、旧测试声明与 L2-Heavy 调研合规。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：调整公共组件库 `dsh-ui-kit` 的 `package.json` `exports` 与根导出 `src/index.ts`（移除零生产引用的 `./social-seat`、`StageHeader` 与 `ActionRow`），并清理关联插件/脚本中的死代码与 `dsh.manifest.json` 接缝漂移；保持其余所有公共子路径与宿主运行契约不变。

### 对标 1：webpro-nl/knip

- 来源：webpro-nl/knip
- 固定版本：v6.58.0（核查日期 2026-12-28）
- 证据引用：https://github.com/webpro-nl/knip （本仓引用核查基线 commit `04b55f5fd`）
- 证据等级：official-doc
- 许可证核验：ISC / MIT 开源工具文档，仅借鉴其区分生产可达导出、零引用垫片与无效依赖的审计原则，未安装或复制源码。
- 借鉴点：分别核查 `exports` 子路径、具名导出、内部文件引用与 `package.json` 依赖，保留仍有单包或跨包调用的同目录模块（如 `lib/asar-integrity-engine.mjs`、`timelineTypes.js`、`@paper-design/shaders`）。
- 不采用及原因：不把 `knip` 设为自动阻断 CI，因为本仓存在动态 `ctx.get` 接缝与插件动态加载约定，全自动裁剪容易误伤。
- 反面样本或已知限制：未登记的跨插件约定（如 `omnimux-app-open` 或宿主 `asar-integrity-engine.mjs`）可能被启发式工具标为可删，因此本次逐项人工复核保留列表。

### 对标 2：sindresorhus/depcheck-style / npm package exports hygiene（Node.js Package Entry Points 规范）

- 来源：Node.js Packages / Subpath Exports 官方规范
- 固定版本：Node.js v22 LTS（核查日期 2026-12-28）
- 证据引用：https://nodejs.org/docs/latest-v22.x/api/packages.html#subpath-exports （本仓核查对象 `plugins/packages/dsh-ui-kit/package.json`）
- 证据等级：official-doc
- 许可证核验：Node.js 文档遵循 MIT 许可，仅依据标准 `exports` 映射原则移除失效子路径声明，未复制任何代码。
- 借鉴点：子路径文件删除时必须同步移除 `package.json` `exports` 与文档条目，避免包对外承诺已不存在的入口。
- 不采用及原因：不保留空壳 re-export 垫片，因为仓库内全部调用方核查为零，保留空壳会持续增加维护面与误用风险。
- 反面样本或已知限制：若存在未在本单仓内的外部私有消费者依赖 `./social-seat`、`StageHeader` 或 `ActionRow`，升级后需改用 `PageHeader` 或直接导入领域实现；当前 `omnimux-client` 单仓内无任何消费方。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅删零测试引用脚本，保留 `dsh-ui-kit` 与 `omnimux-clip` 导出垫片） | 不触及公共包 `exports` 与锁文件 | 失效脚本、孤儿组件、废弃 `timelineStore`、`@paper-design/shaders-react` 冗余依赖和清单漂移继续存在 | 后续开发易误引废弃导出或基于漂移清单误判依赖 | 放弃 |
| 方案 B（推荐方案：全量清理零生产引用脚本/导出/死代码/冗余依赖并校准清单，保留所有在用模块） | 一次清零 #976 全部历史债务，公共组件库导出与 `seamsConsumed` 清单同真实代码一致 | 涉及锁文件更新与 `dsh-ui-kit` 导出收缩，需同步更新对应文档与测试声明 | 若有漏网调用方，会在 `build:all`、`typecheck` 与插件测试阶段立即失败 | 采用 |
| 方案 C（一并删除 `src/apps/`、`lib/asar-integrity-engine.mjs` 等仍被引用的兼容项） | 删除文件数量最多 | 直接破坏宿主运行布局与现有应用路由 | `host-runtime-layout.mjs` 立即报模块缺失 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：若清理后 `dsh-ui-kit`、`omnimux`、`omnimux-clip`、`omnimux-video` 任一构建/类型检查/单测、`verify-governance-registry.test.mjs`、`verify-plugin-load.mjs` 或 `verify-lockfile-registry.mjs` 失败，说明存在活跃调用方或清单遗漏，必须恢复对应项。
- 最小实验：完成全部删除与清单更新后，运行 `verify-lockfile-registry.mjs`、`dsh-ui-kit` 构建与测试、`build:all`、`registry:verify`、`test-agent-tools.mjs --budget` 与 `prepush-check.mjs`。
- 原创与许可证声明：本任务全部改动为 OmniMux 原创实现，未复制第三方代码、图标或视觉资产。

## 旧标准变更

- `plugins/scripts/verify-no-external-builtin-assets.test.mjs` :: `verify-no-external-builtin-assets: audits current codebase with 0 violations`
  - 原断言：校验已退役 `verify-no-external-builtin-assets.mjs` 审计脚本。
  - 变更理由：Issue #976 移除失效脚本 `verify-no-external-builtin-assets.mjs` 及其配套测试。
  - 新期望证据：从 `governance-manifest.json` 同步移除，全仓零引用，`verify-governance-registry.test.mjs` 通过。
- `plugins/scripts/patch-asar-agent-presets.test.mjs` :: `calculateSha256 handles buffer and file path`
  - 原断言：校验保留模块 `lib/asar-integrity-engine.mjs` 的 SHA256 计算。
  - 变更理由：Issue #976 移除失效脚本 `patch-asar-agent-presets.mjs` 及其混合测试文件，该用例已原样迁入 `plugins/scripts/asar-integrity-engine.test.mjs`。
  - 新期望证据：`node --test plugins/scripts/asar-integrity-engine.test.mjs` 通过并由 `verify-ci-gates.test.mjs` 继续执行。
- `plugins/scripts/patch-asar-agent-presets.test.mjs` :: `calculateAsarHeaderSha256 extracts header and calculates sha256 of header string`
  - 原断言：校验保留模块 `lib/asar-integrity-engine.mjs` 的 asar header SHA256。
  - 变更理由：Issue #976 移除失效脚本 `patch-asar-agent-presets.mjs` 及其混合测试文件，该用例已原样迁入 `plugins/scripts/asar-integrity-engine.test.mjs`（辅助 `sha256` 改用 `node:crypto`）。
  - 新期望证据：`node --test plugins/scripts/asar-integrity-engine.test.mjs` 通过。
- `plugins/scripts/patch-asar-agent-presets.test.mjs` :: `locateInfoPlist discovers Info.plist in macOS bundle hierarchy`
  - 原断言：校验保留模块 `lib/asar-integrity-engine.mjs` 的 Info.plist 查找。
  - 变更理由：Issue #976 移除失效脚本 `patch-asar-agent-presets.mjs` 及其混合测试文件，该用例已原样迁入 `plugins/scripts/asar-integrity-engine.test.mjs`。
  - 新期望证据：`node --test plugins/scripts/asar-integrity-engine.test.mjs` 通过。
- `plugins/scripts/patch-asar-agent-presets.test.mjs` :: `readPlistIntegrity and updatePlistIntegrity work with XML plist fallback`
  - 原断言：校验保留模块 `lib/asar-integrity-engine.mjs` 的 plist 完整性读写。
  - 变更理由：Issue #976 移除失效脚本 `patch-asar-agent-presets.mjs` 及其混合测试文件，该用例已原样迁入 `plugins/scripts/asar-integrity-engine.test.mjs`。
  - 新期望证据：`node --test plugins/scripts/asar-integrity-engine.test.mjs` 通过。
- `plugins/scripts/patch-asar-agent-presets.test.mjs` :: `verifyIntegrity validates asar sha256 against Info.plist`
  - 原断言：校验保留模块 `lib/asar-integrity-engine.mjs` 的 asar 完整性校验。
  - 变更理由：Issue #976 移除失效脚本 `patch-asar-agent-presets.mjs` 及其混合测试文件，该用例已原样迁入 `plugins/scripts/asar-integrity-engine.test.mjs`。
  - 新期望证据：`node --test plugins/scripts/asar-integrity-engine.test.mjs` 通过。
- `plugins/scripts/patch-asar-agent-presets.test.mjs` :: `patch-asar-agent-presets CLI --verify-only and --dry-run flags`
  - 原断言：校验已退役 `patch-asar-agent-presets.mjs` CLI 标志行为。
  - 变更理由：Issue #976 移除失效脚本 `patch-asar-agent-presets.mjs`，被测 CLI 已下线。
  - 新期望证据：`asar-integrity-engine.test.mjs` 持续覆盖保留的底层引擎，`verify-ci-gates.test.mjs` 通过。
- `plugins/scripts/verify-ci-gates.test.mjs` :: `asar integrity engine and presets patcher unit tests pass`
  - 原断言：子进程执行原混合测试文件 `patch-asar-agent-presets.test.mjs`。
  - 变更理由：Issue #976 移除失效脚本 `patch-asar-agent-presets.mjs` 并将其 5 项引擎单测迁入 `asar-integrity-engine.test.mjs`，runner 改名为 `asar integrity engine unit tests pass` 并指向新文件。
  - 新期望证据：新 runner 执行 `plugins/scripts/asar-integrity-engine.test.mjs`（5/5 通过）。
- `plugins/packages/dsh-ui-kit/src/social-seat.test.js` :: `dsh-ui-kit social-seat`
  - 原断言：校验零生产引用的 `./social-seat` 子路径导出。
  - 变更理由：Issue #976 移除 `dsh-ui-kit` 的 `src/social-seat.{js,d.ts,test.js}` 与 `./social-seat` 导出。
  - 新期望证据：`dsh-ui-kit` 构建、类型检查及 `kit-export.test.js` 全部通过。
- `plugins/packages/dsh-ui-kit/src/social-seat.test.js` :: `validates seat codes, statuses, and summaries`
  - 原断言：校验已删除的 `social-seat.js` 状态与摘要判断。
  - 变更理由：Issue #976 移除零生产引用的 `./social-seat` 子路径。
  - 新期望证据：`dsh-ui-kit` 全量单测通过。
- `plugins/packages/dsh-ui-kit/src/social-seat.test.js` :: `computes dates, renewal previews, grace days, and structured errors`
  - 原断言：校验已删除的 `social-seat.js` 续期与错误解析。
  - 变更理由：Issue #976 移除零生产引用的 `./social-seat` 子路径。
  - 新期望证据：`dsh-ui-kit` 全量单测通过。
- `plugins/packages/dsh-ui-kit/src/stage/Stage.test.js` :: `StageContainer & StageHeader/PageHeader components`
  - 原断言：测试套件标题包含已移除的 `StageHeader`。
  - 变更理由：Issue #976 移除零生产引用的 `StageHeader.tsx` 兼容转发垫片后，将套件标题收敛为 `StageContainer & PageHeader components`。
  - 新期望证据：套件内全部 4 条活跃 `StageContainer` / `PageHeader` 用例保留并通过。
- `plugins/packages/dsh-ui-kit/src/stage/Stage.test.js` :: `StageHeader forwards to PageHeader for backward compatibility`
  - 原断言：读取已删除的 `StageHeader.tsx` 断言转发至 `PageHeader`。
  - 变更理由：Issue #976 移除零生产引用的 `StageHeader.tsx` 兼容转发垫片。
  - 新期望证据：`PageHeader` 全部既有测试通过，`dsh-ui-kit` 全量构建与测试通过。
- `plugins/packages/dsh-ui-kit/src/kit-export.test.js` :: `verifies that lib/index.js exists and exports all required runtime symbols`
  - 原断言：导出清单 `EXPECTED_EXPORTS` 包含已移除的 `StageHeader` 与 `ActionRow`。
  - 变更理由：Issue #976 移除 `dsh-ui-kit` 零生产引用的 `StageHeader` 与 `ActionRow`。
  - 新期望证据：导出清单同步移除两项，其余全部运行时导出校验通过。
- `plugins/packages/dsh-ui-kit/src/kit-export.test.js` :: `verifies that lib/index.d.ts exists and declares all component & function exports`
  - 原断言：类型声明清单包含已移除的 `StageHeader` 与 `ActionRow`。
  - 变更理由：Issue #976 移除 `dsh-ui-kit` 零生产引用的 `StageHeader` 与 `ActionRow`。
  - 新期望证据：类型声明清单同步移除两项，其余全部导出校验通过。
- `plugins/packages/dsh-ui-kit/src/kit-export.test.js` :: `verifies that src/index.ts declares all expected exports`
  - 原断言：源码导出清单包含已移除的 `StageHeader` 与 `ActionRow`。
  - 变更理由：Issue #976 移除 `dsh-ui-kit` 零生产引用的 `StageHeader` 与 `ActionRow`。
  - 新期望证据：源码导出清单同步移除两项，其余全部导出校验通过。
- `plugins/plugins/omnimux-clip/src/client/store/timelineStore.test.js` :: `timelineStore`
  - 原断言：校验零生产引用的旧版 `timelineStore.js`。
  - 变更理由：Issue #976 移除旧版 `timelineStore.js`、`useTimelineStore.js` 与对应单测（保留 `timelineTypes.js` 与 `legacyProject.js`）。
  - 新期望证据：`omnimux-clip` 其余全部单测与构建通过。
- `plugins/plugins/omnimux-clip/src/client/store/timelineStore.test.js` :: `hydrates upstream media onto video/audio tracks`
  - 原断言：校验已删除的旧版 `timelineStore.js` hydrate 逻辑。
  - 变更理由：Issue #976 移除旧版 `timelineStore.js`。
  - 新期望证据：`omnimux-clip` 全量构建与现行测试通过。
- `plugins/plugins/omnimux-clip/src/client/store/timelineStore.test.js` :: `splits, trims, moves, and undoes clip edits`
  - 原断言：校验已删除的旧版 `timelineStore.js` 编辑与撤销。
  - 变更理由：Issue #976 移除旧版 `timelineStore.js`。
  - 新期望证据：`omnimux-clip` 现行 `native-live.test.js` 等测试通过。
- `plugins/plugins/omnimux-clip/src/client/store/timelineStore.test.js` :: `keeps draftSchema when reopening`
  - 原断言：校验已删除的旧版 `timelineStore.js` draftSchema 保留。
  - 变更理由：Issue #976 移除旧版 `timelineStore.js`。
  - 新期望证据：`omnimux-clip` 全量单测通过。
- `plugins/plugins/omnimux-clip/src/timeline/appendAdapter.test.js` :: `appendAdapter 测试套件`
  - 原断言：校验零生产引用的旧版 `src/timeline/appendAdapter.js`。
  - 变更理由：Issue #976 移除旧版 `src/timeline/appendAdapter.js` 及其单测。
  - 新期望证据：`omnimux-clip` 现行 `autoPlanner.test.js`、`shadowDraft.test.js` 与全量测试通过。
- `plugins/plugins/omnimux-clip/src/timeline/appendAdapter.test.js` :: `checkProjectEditorReady 状态门禁检查`
  - 原断言：校验已删除的 `appendAdapter.js` 状态门禁函数。
  - 变更理由：Issue #976 移除零生产引用的 `src/timeline/appendAdapter.js`。
  - 新期望证据：`omnimux-clip` 全量单测通过。
- `plugins/plugins/omnimux-clip/src/timeline/appendAdapter.test.js` :: `createAppendClipOperation 0 间距末尾追加计算`
  - 原断言：校验已删除的 `appendAdapter.js` 追加计算函数。
  - 变更理由：Issue #976 移除零生产引用的 `src/timeline/appendAdapter.js`。
  - 新期望证据：`omnimux-clip` 全量单测通过。
- `plugins/plugins/omnimux-clip/src/timeline/appendAdapter.test.js` :: `createAppendClipOperation 轨道锁定降级保护`
  - 原断言：校验已删除的 `appendAdapter.js` 锁定降级逻辑。
  - 变更理由：Issue #976 移除零生产引用的 `src/timeline/appendAdapter.js`。
  - 新期望证据：`omnimux-clip` 全量单测通过。
- `plugins/plugins/omnimux-clip/src/timeline/ops.test.js` :: `secToMs`
  - 原断言：校验零生产引用的 `src/timeline/time.js`。
  - 变更理由：Issue #976 移除 `src/timeline/{ops,diagnostics,time,views}.js` 及其单测。
  - 新期望证据：`omnimux-clip` 构建与现行 `src/timeline/*.test.js` 全部通过。
- `plugins/plugins/omnimux-clip/src/timeline/ops.test.js` :: `converts agent seconds to integer milliseconds`
  - 原断言：校验已删除的 `src/timeline/time.js` 秒转毫秒逻辑。
  - 变更理由：Issue #976 移除 `src/timeline/{ops,diagnostics,time,views}.js`。
  - 新期望证据：`omnimux-clip` 全量单测通过。
- `plugins/plugins/omnimux-clip/src/timeline/ops.test.js` :: `applyOperations`
  - 原断言：校验零生产引用的 `src/timeline/ops.js`。
  - 变更理由：Issue #976 移除 `src/timeline/{ops,diagnostics,time,views}.js` 及 `src/index.js` 对其的 re-export。
  - 新期望证据：`omnimux-clip` 构建与全量单测通过。
- `plugins/plugins/omnimux-clip/src/timeline/ops.test.js` :: `splits, trims, moves and removes as one batch`
  - 原断言：校验已删除的 `src/timeline/ops.js` 批处理操作。
  - 变更理由：Issue #976 移除 `src/timeline/ops.js`。
  - 新期望证据：`omnimux-clip` 全量单测通过。
- `plugins/plugins/omnimux-clip/src/timeline/ops.test.js` :: `set_text creates a caption at 56px when no clipId`
  - 原断言：校验已删除的 `src/timeline/ops.js` 字幕创建逻辑。
  - 变更理由：Issue #976 移除 `src/timeline/ops.js`。
  - 新期望证据：`omnimux-clip` 全量单测通过。
- `plugins/plugins/omnimux-clip/src/timeline/ops.test.js` :: `remove_range splits a covering clip`
  - 原断言：校验已删除的 `src/timeline/ops.js` 区间删除逻辑。
  - 变更理由：Issue #976 移除 `src/timeline/ops.js`。
  - 新期望证据：`omnimux-clip` 全量单测通过。
- `plugins/plugins/omnimux-clip/src/timeline/ops.test.js` :: `cut_silences closes video-track gaps`
  - 原断言：校验已删除的 `src/timeline/ops.js` 静音剪除逻辑。
  - 变更理由：Issue #976 移除 `src/timeline/ops.js`。
  - 新期望证据：`omnimux-clip` 全量单测通过。
- `plugins/plugins/omnimux-clip/src/timeline/ops.test.js` :: `rejects unknown operation types with ClipDomainError`
  - 原断言：校验已删除的 `src/timeline/ops.js` 未知操作拒绝逻辑。
  - 变更理由：Issue #976 移除 `src/timeline/ops.js`。
  - 新期望证据：`omnimux-clip` 全量单测通过。
- `plugins/plugins/omnimux-clip/src/timeline/ops.test.js` :: `findClip throws not-found`
  - 原断言：校验已删除的 `src/timeline/ops.js` 片段查找失败分支。
  - 变更理由：Issue #976 移除 `src/timeline/ops.js`。
  - 新期望证据：`omnimux-clip` 全量单测通过。
- `plugins/plugins/omnimux-clip/src/timeline/ops.test.js` :: `diagnoseTimeline`
  - 原断言：校验零生产引用的 `src/timeline/diagnostics.js`。
  - 变更理由：Issue #976 移除 `src/timeline/diagnostics.js` 及 `src/index.js` 对其的 re-export。
  - 新期望证据：`omnimux-clip` 全量单测通过。
- `plugins/plugins/omnimux-clip/src/timeline/ops.test.js` :: `reports timeline_gap, clip_overlap and media_missing`
  - 原断言：校验已删除的 `src/timeline/diagnostics.js` 诊断问题列表。
  - 变更理由：Issue #976 移除 `src/timeline/diagnostics.js`。
  - 新期望证据：`omnimux-clip` 全量单测通过。
