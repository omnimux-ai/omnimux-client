# 工具调用全量加固（第 2 批：统一媒体解析、虚拟引用对齐、托管媒体白名单与泄漏修复）

关联工单：#1423
基准提交：`8337970ff`

## 假设

在全仓 15 个活跃插件、共享 `host-kit` 与 Hub `mediaResolver` 链路的审计中，发现跨插件媒体交接与虚拟引用解析存在多处分裂与安全边界缺口：

1. 各垂直插件重复实现受管目录读取、软链校验与 magic-byte 嗅探，缺少统一的 `host-kit` 托管媒体提供者；`mediaResolver` 仅覆盖旧 scope，未纳入剪辑输出、工作流媒体、达人媒体、TikTok 选品媒体、社媒发布媒体与 Hub 生成目录，且缺少统一的 `resolveReference` 分发契约。
2. 虚拟引用方言（`@product/...`、`@products/...`、`@产品/...`、`@asset/...`、`@角色/...`、`@artifact/...`、`@inspiration/...`、`rival:...`、`@materials/...` 与 `@/<abs-path>`）在附件拼装、参考导航、域激活路由与各消费端之间解析口径不一致；附件拼装丢失 POSIX 前导 `/`；参考导航对图片等非视频引用也误推 `video_analyze`；域激活路由仍引用已更名的 `omnimux-influencer:studio`，且未完整映射工作台占用位与 `omnimux-assets:library` 内嵌商品域。
3. 浏览器上传与达人网关安全白名单未按 `DSH_HOME` 受管媒体子目录精确放行，存在误拒合法受管媒体或遗漏敏感文件名拦截的风险；社媒媒体入库缺少扩展类型 magic-byte 嗅探与 `O_NOFOLLOW`/祖先软链校验；`omnimux-inspiration` 请求路径未在 `finally` 中释放暂存来源；`omnimux-browser` 提示词段未标注按 `browser` 域门控；`omnimux-workflow` 在向工具输出返回 `mediaAssets[].path` 时须维持项目相对路径以防泄露宿主绝对路径。

将共享安全读取原语收敛至 `host-kit` `createManagedMediaDirProvider`、在 Hub `mediaResolver` 统一扩展 6 个托管 scope 与 `resolveReference`（对非托管宿主路径强制返回 `ok: false, reason: 'not-managed'`），并让全部 12 个受影响插件复用同一虚拟引用解析、安全边界与释放契约后，跨插件媒体引用交接可保持 fail-closed 与一致语义。

## 证伪方式

- 若 `mediaResolver.resolveReference` 对任意非托管宿主路径返回 `ok: true`，或 `host-kit` 托管媒体提供者放行软链祖先、SVG/HTML/XML/脚本/伪造魔数或泄露真实宿主路径，说明安全不变量被突破。
- 若 `workflow_run` 在 `mediaAssets[].path` 中泄露宿主绝对路径，或 `omnimux-browser` / `omnimux-influencer` 放行受管白名单外的 `DSH_HOME` 凭据/密钥文件或软链逃逸，说明边界修复失效。
- 可执行验证命令：`node --test plugins/plugins/omnimux/src/host/media-resolver.test.js plugins/packages/host-kit/test/managed-media-provider.test.mjs && node plugins/scripts/test-agent-tools.mjs --all --budget`。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：新增 `host-kit` 托管媒体目录提供者与浏览器安全的虚拟引用解析器，扩展 Hub `mediaResolver` scope 与 `resolveReference` 契约，对齐 12 个插件的消费、白名单、域路由与泄漏释放，同时保持 `workflow_run` 输出相对路径不变量与 `omnimux-clip` schema 预算不超标（不改动 `budget-baseline.json`，不新增跨插件源码直引）。

### 对标 1：仓内工作流媒体提供者 `workflowMediaProviders.ts`

- 来源：`plugins/plugins/omnimux-workflow/src/workflow/media/workflowMediaProviders.ts`
- 固定版本：`8337970ff`
- 证据引用：`plugins/plugins/omnimux-workflow/src/workflow/media/workflowMediaProviders.ts`（`projectAssetProvider`、`canvasNodeProvider` 与 `O_RDONLY | O_NOFOLLOW` 流式校验）
- 证据等级：source-read
- 许可证核验：仓内自有代码，直接对齐联邦式媒体提供者契约。
- 借鉴点：沿用 `stat`/`open` + `O_NOFOLLOW` + 文件身份/SHA-256 校验契约，并为 `projectAssetProvider` 增加 `resolvePath` 供下游消费端将工作区相对 URL 安全解析为受控物理路径，而 `workflow_run` 工具输出本身继续仅保留项目相对 `path`。
- 不采用及原因：不在 `workflow_run` 的 `mediaUrlToPath` 中直接返回宿主绝对路径，以免违反工具输出不泄露宿主路径的既有安全不变量（由 `agent-tools.test.mjs` 守卫）。
- 反面样本或已知限制：若消费端绕过 `projectAssetProvider.resolvePath` 直接拼接 `rel` 查询参数，会出现路径穿越或软链逃逸风险。

### 对标 2：仓内剪辑媒体授权校验 `authorizeToolMedia.js`

- 来源：`plugins/plugins/omnimux-clip/src/media/authorizeToolMedia.js`
- 固定版本：`8337970ff`
- 证据引用：`plugins/plugins/omnimux-clip/src/media/authorizeToolMedia.js`（`hasNonOsSymlinkInChain` 与会话用户引用授权）
- 证据等级：source-read
- 许可证核验：仓内自有代码，直接扩展授权链并对齐 macOS 系统目录软链语义。
- 借鉴点：在 `host-kit` 的 `createManagedMediaDirProvider` 中统一逐级祖先 `lstat` 非软链检查（对称兼容 macOS `/var`/`/tmp` 与 `/private/*`）、`O_RDONLY | O_NOFOLLOW` 打开、分块 SHA-256 与错误路径脱敏；在 `omnimux-clip` 中优先走 `mediaResolver.resolveReference`，保留旧会话用户显式引用授权作为受限兼容分支。
- 不采用及原因：不把 `mediaResolver.resolveReference` 放宽为“解析任意绝对宿主路径返回 `ok: true`”，避免未托管路径绕过领域插件 ACL。
- 反面样本或已知限制：仅在文件末端做 `realpath` 检查会漏掉祖先目录被替换为软链时的 TOCTOU 切换。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（逐个插件各自补字符串解析与本地 `fs.readFile` 白名单） | 单文件改动看似局部 | 软链/TOCTOU/魔数校验与引用方言继续分叉，新增引用形态需改 N 处 | 某个插件漏掉祖先软链校验、伪造 BMP/UTF-16LE BOM 拦截或错误脱敏即形成绕过 | 放弃 |
| 方案 B（在 `workflow_run` 直接输出宿主绝对路径供下游读取） | 下游无需调用 `resolvePath` | 破坏“工具输出不泄露宿主绝对路径”安全不变量，违反既有回归测试 | 模型或日志中暴露本机目录结构与用户名，增加提示注入与敏感路径探测风险 | 放弃 |
| 方案 C（收敛 `host-kit` 托管媒体提供者 + 扩展 Hub `mediaResolver` 6 个 scope 与 `resolveReference` + 保持 `workflow_run` 相对路径并用 `projectAssetProvider.resolvePath` 下游解析） | 统一安全不变量与全部虚拟引用方言，零宿主路径泄露，13 个 bundle 同源复用 | 涉及 12 个插件与 `host-kit` 全量构建、契约文档更新与多包单测复核 | 不覆盖第 3 批的 schema 校验缺陷/参数枚举收紧与第 4 批的提示词/元数据清理 | 采用 |

### 证伪条件与最小验证

- 推翻条件：`mediaResolver.resolveReference` 对非托管绝对路径返回 `ok: true`、`host-kit` 放行软链或禁用 MIME、`workflow_run` 泄露宿主路径、或 `omnimux-clip` 工具定义超出 `20616` 字符预算。
- 最小实验：`build:host-kit && verify:host-kit`、`build:all`、`registry:build`、`typecheck`、`test-agent-tools.mjs --all --budget`（209/209 通过，`omnimux-clip` 为 `20418 / 20616`）、各受影响插件单测与 `media-resolver.js` 双向撤回/恢复验证。
- 原创与许可证声明：全部为仓内原创实现，未复制第三方代码或视觉资产。

## 触发依据

- 来自全量工具调用审计与第 1 批合入后的既定批次规划（第 2/4 批）：收口跨插件虚拟引用解析、统一 `mediaResolver` 媒体交接、`host-kit` 安全读取与托管媒体白名单，同步修复参考导航、域激活与暂存来源释放问题。

## 对标调研

- 主要参考 1：`plugins/plugins/omnimux-workflow/src/workflow/media/workflowMediaProviders.ts`（`8337970ff`）— 联邦式 `stat`/`open`/`resolvePath` 与 `O_NOFOLLOW` 身份校验契约。
- 主要参考 2：`plugins/plugins/omnimux-clip/src/media/authorizeToolMedia.js`（`8337970ff`）— 逐级祖先软链检查与会话引用授权语义。

## 备选方案对比

详见上表「备选方案与权衡」。

## 证伪条件

详见上文「证伪方式」与「证伪条件与最小验证」。

## 实施摘要

- `plugins/packages/host-kit/`：新增 `src/managed-media-provider.js`（`createManagedMediaDirProvider`、`sniffManagedMediaMime`、`ALLOWED_MANAGED_MEDIA_MIME_BY_EXT`），导出与 TS 声明对齐并重编校验全部 13 个 `lib/host-kit.js`（`213e0c1d0969`）。
- `plugins/plugins/omnimux/`：新增浏览器安全的 `src/workbench/virtual-ref-parser.js`，更新 `reference-navigation.js`（仅对可能为视频的引用推荐 `video_analyze`）、`prompt-assembly.ts`（保留 POSIX 前导 `/`）、`workbench/contract.js`（`WORKBENCH_OCCUPANTS` 8 -> 12）、`tools/domains.js`（更正 `omnimux-influencer:workbench`，纳入 `omnimux-assets:library` 的 `products` 域及工作台映射）；扩展 `src/host/media-resolver.js` 新增 6 个受管 scope 与 `resolveReference`（非托管路径返回 `not-managed`）；新增 `src/media/resolve-input.js` 并接入媒体、STT 与文本入口，补齐 `media/execute.js` 完成返回中的 `dest`。
- 11 个垂直插件：`omnimux-inspiration`（虚拟引用解析与 `finally` 中 `disposeSource()` 防泄漏）、`omnimux-assets`（虚拟引用解析并拒绝无效 `@...`）、`omnimux-products`（虚拟引用与 `ref` 字段）、`omnimux-clip`（`clip-output` 提供者、授权链复用 `mediaResolver`、`clip_motion_clip` 支持商品/灵感/虚拟引用、`recipeBatch` 规范化与 `O_NOFOLLOW`）、`omnimux-workflow`（`workflow-media` 提供者、`projectAssetProvider.resolvePath`、媒体源解析，保留 `workflow_run` 相对路径）、`omnimux-influencer`（`influencer-media` 提供者与 14 子目录受管白名单）、`omnimux-tiktok-selection`（`tiktok-selection-media` 提供者）、`omnimux-social`（`social-media` 提供者、魔数嗅探与 `O_NOFOLLOW` 读取）、`omnimux-video`（接入 `mediaResolver`/`productsLibrary` 并解包 `@/<abs-path>`）、`omnimux-viewer`（`read-target.ts` 接入 `mediaResolver.resolveReference`）、`omnimux-browser`（14 子目录受管白名单、`DSH_HOME` 选项、敏感键拦截、`browser_upload` 虚拟引用解析与 `tool:bridge-browser` 域门控）。
- 契约清单：同步更新 `plugins/docs/contracts/plugin-agent-tools-inventory.md` 中的 `omnimux_speech_to_text`、`clip_motion_clip` 与 `browser_upload`。

## 旧标准变更

- `plugins/plugins/omnimux/src/client/attachments/prompt-assembly.test.ts` :: `*`
  - 原断言：`/leading/slash/path.png` 的期望丢失前导 `/`（历史行为）。
  - 变更原因：修复 POSIX 绝对路径拼装 bug，保留前导 `/` 并合并重复斜杠。
  - 新期望证据：更新期望为 `@/leading/slash/path.png`，`prompt-assembly.test.ts` 全部通过。
- `plugins/plugins/omnimux/src/tools/activation.test.js` :: `resolves workbench tabs (including canvas + active clip), virtual refs, skills, and requestHeader declared tools`
  - 原断言：将达人工作台标签页标识断言为已更名的 `omnimux-influencer:studio`。
  - 变更原因：对齐实际注册的工作台标签页标识 `omnimux-influencer:workbench`。
  - 新期望证据：更新为 `omnimux-influencer:workbench`，`activation.test.js` 全部通过。
- `plugins/plugins/omnimux/src/tools/activation.test.js` :: `attaches collapsed activation notice on implicit skill and workbench_open_tab unlocks without duplicates`
  - 原断言：`omnimux-assets:library` 期望激活域为 `['assets', 'media_gen']`（计数 `3`）。
  - 变更原因：`omnimux-assets:library` 已内嵌商品库界面，需要同步解锁 `products` 域。
  - 新期望证据：更新为 `['assets', 'products', 'media_gen']`（计数 `5`，对应测试样例工具 `assets_list`、`assets_create`、`products_list`、`products_get`、`omnimux_image_submit`），`activation.test.js` 全部通过。
- `plugins/plugins/omnimux/src/client/workbench.test.js` :: `default focus matrix: canvas and all libraries default to gui (Issue #2006)`
  - 原断言：`WORKBENCH_OCCUPANTS.length` 期望为 `8`。
  - 变更原因：补齐 4 个活跃工作台占用位（`omnimux-influencer:workbench`、`omnimux-tiktok-selection:workbench`、`omnimux:media-viewer`、`omnimux:asset-hub`）。
  - 新期望证据：更新期望为 `12`，`workbench.test.js` 全部通过。
- `plugins/plugins/omnimux/tests/e2e/retire-forms-social-harvest.e2e.test.js` :: `E2E: retired plugins have zero active UI/runtime entry while session-prefill stays operational`
  - 原断言：`WORKBENCH_OCCUPANTS.length` 期望为 `8`。
  - 变更原因：与 `workbench.test.js` 同源，反映新增 4 个活跃工作台占用位（同文件第 235 行在基准提交 `8337970ff` 即已存在既有失败，未改动）。
  - 新期望证据：更新期望为 `12`，本条 E2E 用例通过。
- `plugins/plugins/omnimux-video/src/understand/virtual-reference.test.js` :: `resolves @inspiration/... and @asset/... via seats and fails closed when unavailable or unsupported`
  - 原断言：`assertLocalVideo('@product/prod_1')` 未挂载服务时抛错匹配 `/unsupported virtual reference/`。
  - 变更原因：`@product/...` 现已通过 `productsLibrary` 正式支持，缺失服务时须显式报错 `/productsLibrary/`。
  - 新期望证据：更新 `@product/prod_1` 断言为 `/productsLibrary/`，并在紧邻处新增 `@unknown/item_1` 断言继续覆盖 `/unsupported virtual reference/`，`omnimux-video` 300/300 测试通过。

## 回归验证

### Hub `mediaResolver` 扩展 scope 与 `resolveReference` 安全不变量

- 输入范围：合法输入覆盖全部既有及 6 个新增受管 scope（`clip-output`、`workflow-media`、`influencer-media`、`tiktok-selection-media`、`social-media`、`hub-generation`）与各虚拟引用方言；反向输入覆盖非法桶名/分类/穿越路径、未注册 provider 及任意非托管宿主绝对路径。
- 性质：`mediaResolver` 校验全部合法 handle 并把各虚拟引用路由到对应领域 provider；对非托管宿主路径始终返回 `{ ok: false, reason: 'not-managed', unwrappedPath }`，永不返回 `ok: true`。
- 属性用例：plugins/plugins/omnimux/src/host/media-resolver.test.js
- 撤回后失败：临时将 `plugins/plugins/omnimux/src/host/media-resolver.js` 还原至基准提交 `8337970ff` 并执行 `node --test plugins/plugins/omnimux/src/host/media-resolver.test.js`，输出 `pass 2, fail 2`（报错 `Media handle must be a valid v1 handle with a known scope.` 与 `Media provider requires a known scope and stat/open functions.`，`REVERT_EXIT=1`）。
- 恢复后通过：恢复工作副本后以同一命令复跑，输出 `pass 4, fail 0`（`RESTORE_EXIT=0`）。

兄弟路径同步覆盖：`@omnimux/host-kit`（`managed-media-provider.test.mjs`）、`omnimux`（`reference-navigation.test.js`、`prompt-assembly.test.ts`、`activation.test.js`、`workbench.test.js` 与隔离 `HOME`/`DSH_HOME` 下 `apply.test.js` 15/15）、`omnimux-inspiration`（`batch2-media-ref-and-leak.test.js`）、`omnimux-assets`（`batch2-virtual-ref.test.js`）、`omnimux-products`（`batch2-virtual-ref.test.js`）、`omnimux-clip`（`batch2-media-handoff.test.js` 与全包测试）、`omnimux-workflow`（`batch2-virtual-ref.test.mjs` 含 `projectAssetProvider.resolvePath` 与 `agent-tools.test.mjs` 在内的 4406/4406 测试）、`omnimux-influencer`（`media-security-allowlist.test.js`）、`omnimux-tiktok-selection`（全包测试）、`omnimux-social`（`batch2-media-store.test.js`）、`omnimux-video`（`batch2-virtual-ref.test.js` 与 `virtual-reference.test.js` 在内的 300/300 测试）、`omnimux-viewer`（`read-target-virtual-ref.test.ts` 在内的 361/361 测试）、`omnimux-browser`（`upload-security-managed-media.test.ts` 含 `tool:bridge-browser` 域门控断言及全包 Vitest/Node/扩展测试）。
