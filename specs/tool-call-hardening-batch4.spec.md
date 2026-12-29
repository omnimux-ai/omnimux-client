# 工具调用全量加固（第 4 批：提示词文档对齐、错误信封可见性、残余 P3 媒体加固与跨插件矩阵门禁）

关联工单：#1431
基准提交：`91349f54b`

## 假设

在第 1–3 批合入后，全仓 15 个活跃插件的工具调用面仍存在 4 类收尾缺口：

1. **提示词、契约与清单漂移**：`PRODUCTS_PROMPT` 残留退役 `source` 与 `产品库` 措辞，`virtual-reference.md` 与 `timeline-discipline.md` 存在与运行时不符的工具/参数指引，`DOMAIN_CATALOG_SUMMARIES` 仍展示退役工具前缀，`omnimux-inspiration` 缺少按领域门控的操作提示，`video_analyze`/`video_reverse_prompt` 与 `display_file` 描述遗漏部分已支持格式，`plugin-agent-tools-inventory.md` 子能力计数落后（23 vs 24）。
2. **非抛出式错误信封不可见**：`omnimux:task-anchor` 与 `omnimux-analytics` 仅检查 `result.isError`，无法识别 `{ ok: false }`、`{ ok: true, applied: false, code }` 和 `{ error }`（`ok !== true`）这类结构化失败返回；`inspiration_delete` 缺少机器码 `confirmation-required`，`resolveAccountId` 未裁剪 `account_id` 空白。
3. **默认目录与残余 P3 媒体安全问题**：`omnimux-tiktok-selection` 在未设 `DSH_HOME` 时回落到 `~/.omnimux` 而非 `~/.dsh/omnimux`；`omnimux-influencer` 与 `omnimux-social` 仍可能将主品牌为 `m4a ` / `m4b ` 且兼容品牌带 `isom`/`mp42` 的纯音频文件判为视频；`sceneValidator.js` 未拦带引号的 Windows 盘符引用 `@"C:\..."`；`host-kit` 的受管媒体目录校验仍使用同步 `lstatSync`/`realpathSync` 且缺少 `.flv`/`.aiff` 魔数校验；`omnimux-video` `analyze.js`/`reverse.js` 未向 `assertLocalVideo` 透传 `sessionId`/`signal`；`omnimux-clip` `recipes/batch.js` 未向 `buildProjectFromRecipeAndProduct` 透传 `signal` 且未循环处理短写；`omnimux-assets` `resolve-local-video.js` 在报错中透出了底层 `fs` 错误消息。
4. **缺少跨插件媒体矩阵回归门禁**：需要一套挂接真实 `createMediaResolver`、`omnimux-assets`、`omnimux-inspiration`、`omnimux-products`、`host-kit` 以及消费侧安全守卫的单一集成回归测试，防止未来改动静默破坏防线。

## 证伪方式

- 若 `cross-plugin-matrix.test.js` 放行了软链、越界路径、伪造 SVG/HTML/FLV/AIFF、`m4a`/`m4b` 视频伪装或带引号 Windows 盘符引用，或在报错中泄露宿主机根目录，说明防线失效。
- 若 `task-anchor` / `omnimux-analytics` 漏报非抛出式失败信封、误判 `{ ok: true, errors: [] }` 或在分析事件中泄露 `message`/`arguments`，说明错误可见性契约失效。
- 若 `test-agent-tools.mjs --all --budget` 报超标/易变段/未门控动态提示，或 `verify:host-kit` 发现任一内嵌副本不一致，说明构建或预算守卫失效。
- 可执行验证命令：`node --test plugins/tests/integration/cross-plugin-media-matrix.test.mjs && corepack pnpm --dir plugins run verify:host-kit && node plugins/scripts/test-agent-tools.mjs --all --budget`。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：完成第 4 批提示词与清单对齐、非抛出式错误信封识别、默认目录对齐、`host-kit` 异步路径校验与 `.flv`/`.aiff` 魔数嗅探、残余 P3 安全修复及跨插件媒体矩阵测试门禁（不改动 `budget-baseline.json`）。

### 对标 1：仓内 `omnimux-social/src/publish/media-store.js` 的 `NON_VIDEO_ISOBMFF_BRANDS` 主品牌拒止模式

- 来源：`plugins/plugins/omnimux-social/src/publish/media-store.js`
- 固定版本：`91349f54b`
- 证据引用：`plugins/plugins/omnimux-social/src/publish/media-store.js`（先查 `NON_VIDEO_ISOBMFF_BRANDS.has(majorBrand)` 再查兼容品牌列表）
- 证据等级：source-read
- 许可证核验：仓内自有代码。
- 借鉴点：在 `omnimux-influencer` 与 `omnimux-social` 中同时把 `m4a `、`m4b ` 纳入非视频主品牌拒止，避免带 `isom`/`mp42` 兼容品牌的纯音频容器被误放行。
- 不采用及原因：不完全禁用 `mp42`/`isom` 兼容品牌检查，以免误伤真实 MP4 视频。
- 反面样本或已知限制：若文件同时篡改 `majorBrand` 与扩展名并伪造完整 `isom` 盒，仍需下游解码器校验。

### 对标 2：仓内 `createDomainGatedPromptText` 按领域门控提示词契约

- 来源：`plugins/packages/host-kit/src/tools.js`
- 固定版本：`91349f54b`
- 证据引用：`plugins/plugins/omnimux-products/src/index.js`（`products:ops` 门控模式）
- 证据等级：source-read
- 许可证核验：仓内自有代码。
- 借鉴点：`omnimux-inspiration` 的 `inspiration:ops` 提示词沿用 `createDomainGatedPromptText(ctx, 'inspiration', ...)`，保证未激活灵感领域时冷启动字符开销为 0，且不会变成易变系统段。
- 不采用及原因：不改为无条件常驻系统提示，以免增加所有无关会话的上下文负担。
- 反面样本或已知限制：无 `systemPrompt` 的隔离测试上下文通过可选 `ctx.inject(['systemPrompt'], ...)` 安全跳过挂载。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（逐插件强行把所有返回值改为抛异常） | 表面统一 `isError` | 破坏 `social_*`、`tiktok_selection_*`、`workbench_open_tab` 与 `workflow_*` 既有多处调用方与测试契约 | 现有客户端与工作流容错分支会大面积回退 | 放弃 |
| 方案 B（仅改提示词文档，不做异步路径校验与矩阵门禁） | 改动面最小 | `m4a`/`m4b` 音频冒充视频、带引号 Windows 引用与 `host-kit` 同步 I/O 仍留存，后续改动缺乏跨插件防回归测试 | 新改动可再次打破单一插件校验而无人察觉 | 放弃 |
| 方案 C（在 `task-anchor`/`analytics` 识别现有结构化失败信封 + 对齐提示词/目录 + 修复残余 P3 并同步 13 份 `host-kit` + 新增跨插件媒体矩阵测试） | 零破坏兼容既有返回契约，补齐错误可见性与残余媒体安全防线，并建立可复现回归矩阵 | 改动涉及多个插件与共享 `host-kit` 副本，需完整构建与全量校验 | 远端云端未在仓内声明的枚举仍依赖运行时报错 | 采用 |

### 证伪条件与最小验证

- 推翻条件：`cross-plugin-media-matrix.test.mjs` 任一用例失败、`verify:host-kit` 检测到副本漂移、`test-agent-tools.mjs --all --budget` 超标或出现非门控动态提示、`verify-product-baseline.mjs` 报错。
- 最小实验：`build:host-kit`、`verify:host-kit`、`build:all`、`registry:build` + `registry-tool.mjs verify`、`typecheck`、`test-agent-tools.mjs --all --budget`、`verify-product-baseline.mjs`、受影响插件测试及双向撤回/恢复验证。
- 原创与许可证声明：全部为仓内原创实现，未复制第三方代码或视觉资产。

## 触发依据

- 来自全量工具调用审计与既定 4 批加固计划（第 4/4 批），对应工单 #1431。

## 对标调研

- 主要参考 1：`plugins/plugins/omnimux-social/src/publish/media-store.js`（`91349f54b`）— 非视频主品牌前置拒止。
- 主要参考 2：`plugins/plugins/omnimux-products/src/index.js`（`91349f54b`）— 领域门控系统提示词模式。

## 备选方案对比

详见上表「备选方案与权衡」。

## 证伪条件

详见上文「证伪方式」与「证伪条件与最小验证」。

## 实施摘要

- 提示词、契约与清单：更新 `PRODUCTS_PROMPT`、`virtual-reference.md`、`timeline-discipline.md`、`DOMAIN_CATALOG_SUMMARIES`、视频分析/反推描述、`display_file` Office 文档说明与 `plugin-agent-tools-inventory.md`（24 项子能力与只读可省 `dest`）；为 `omnimux-inspiration` 新增领域门控 `inspiration:ops` 提示词。
- 错误可见性与确认码：`omnimux:task-anchor` 与 `omnimux-analytics` 识别 `{ ok: false }`、`{ ok: true, applied: false, code }` 与 `{ error }`（`ok !== true`）且不泄露消息/参数；`inspiration_delete` 附加 `code: 'confirmation-required'`；`resolveAccountId` 裁剪 `account_id` 空白。
- 默认目录：`omnimux-tiktok-selection` 在未设 `DSH_HOME` 时回落到 `~/.dsh/omnimux/tiktok-selection`。
- 残余 P3 媒体安全加固：`omnimux-influencer` 与 `omnimux-social` 拒绝 `m4a ` / `m4b ` 主品牌冒充视频；`sceneValidator.js` 拒绝带引号 Windows 盘符引用；`host-kit` `managed-media-provider.js` 改用异步 `lstat`/`realpath` 并新增严格 `.flv`/`.aiff` 魔数校验，同步 `omnimux-products` 扩展列表与 13 份内嵌 `lib/host-kit.js`；`omnimux-video` `analyze.js`/`reverse.js` 透传 `sessionId`/`signal`；`omnimux-clip` `recipes/batch.js` 补充 `writeAllBytes` 与 `signal` 透传；`omnimux-assets` `resolve-local-video.js` 脱敏 `fs` 错误消息。
- 跨插件媒体矩阵门禁：新增 `plugins/tests/integration/cross-plugin-media-matrix.test.mjs`。

## 回归验证

### 跨插件统一媒体解析与消费侧安全矩阵

- 输入范围：合法 PNG/MP4/MP3/FLV/AIFF 媒体经真实 `createMediaResolver` 接入 `omnimux-assets`、`omnimux-inspiration`、`omnimux-products` 与 `host-kit` 提供方；反向输入覆盖叶子/父目录软链、`..` 越界、根目录外文件、伪造 SVG/HTML/FLV/AIFF、纯音频 M4A/M4B（含 `isom`/`mp42` 兼容品牌）、带引号 Windows 盘符引用 `@"C:\..."` 与 `@"C:/..."`、受管目录内的 `.env`/`.git-credentials`/`index.json` 以及 `AbortSignal`/`sessionId` 透传校验。
- 性质：合法文件正常流式读取且 MIME 匹配；所有非法引用、伪造文件、软链与越界访问被拒止且 `path-denied` 不降级为 `not-managed`、报错不包含宿主机根目录。
- 属性用例：plugins/tests/integration/cross-plugin-media-matrix.test.mjs
- 撤回后失败：执行 `git checkout 91349f54b -- plugins/plugins/omnimux-influencer/src/media-security.js plugins/plugins/omnimux-clip/src/motion/sceneValidator.js` 并运行 `node --test plugins/tests/integration/cross-plugin-media-matrix.test.mjs`，输出 `pass 1, fail 1`（`AssertionError [ERR_ASSERTION]: Missing expected exception.`，未拦截带引号的 Windows 盘符引用，`REVERT_EXIT=1`）。
- 恢复后通过：执行 `git checkout HEAD -- plugins/plugins/omnimux-influencer/src/media-security.js plugins/plugins/omnimux-clip/src/motion/sceneValidator.js` 并复跑同一命令，输出 `pass 2, fail 0`（`RESTORE_EXIT=0`）。
