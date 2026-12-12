# Fix Spec: Hub 鉴权/路径/能力边界加固、59 工具越权封堵与 analytics/退役 Tab 对齐 (Refs #875)

## 问题背景与根因

1. **Hub 直连生图路由鉴权可被跳过且未收敛 `body.dest` 写盘路径**（`plugins/plugins/omnimux/src/media/direct-http.js`）：路由处理器仅在 `deps.getConnection || peer !== undefined` 时才调用 `requestRejection()`，未传连接对象或认证 `peer` 时发生 fail-open；同时直接将请求体中的 `body.dest` 传给执行器，缺少受管目录与符号链接隔离校验。
2. **目录路由按条件跳过 Host 鉴权**（`plugins/plugins/omnimux/src/catalog/http.js`）：`GET /omnimux/model-catalog`（含 `?view=diagnostics`）仅在 `deps.isAccountScoped?.()` 为真时执行 `requestRejection()`，与同文件 `/omnimux/model-catalog/refresh` 及全仓兄弟路由不对齐。
3. **官方社交平台 Seams 绕过能力开关、`allowPublicTweet` 与取消信号**（`plugins/plugins/omnimux/src/official/mount.js`）：`ctx.provide('youtube' | 'tiktok' | 'instagram' | 'x')` 未经 `assertCapabilityEnabled(gate, toolName, 'tool')` 即直呼 `fetchSocialData`，且 `x.getTweet` 以外方法与 15 个专用工具未统一走带 `allowPublicTweet` 与 `exec?.signal` 的 `fetchSocial`。
4. **Market 专家工具域分类遗漏 59 个新插件工具**（`plugins/plugins/omnimux-market/src/expert-tool-domains.ts`）：`omnimux_bot_*`、`influencer_*`、12 个新版 `browser_*` 与 9 个新版 `clip_*` 工具在 `resolveManagedToolDomain()` 中返回 `null`，导致受限专家通过 `ctx.tools.restrict({ deny })` 时未能隐藏这 59 个工具。
5. **Analytics 工具归属表缺失新插件前缀**（`plugins/plugins/omnimux-analytics/src/config.js`）：`DEFAULT_PLUGIN_MAP` 缺少 `'influencer_'` 与 `'omnimux_bot_'`，导致 `omnimux_bot_*` 被短前缀 `'omnimux_'` 误归类为 `omnimux`，`influencer_*` 落入 `'other'`。
6. **工作台退役 Tab 收编清单遗漏已下线旧社媒插件类型**（`plugins/plugins/omnimux/src/client/workbench/sidebar-controller.js`）：`RETIRED_WORKBENCH_TAB_TYPES` 缺少 `'omnimux-accounts:library'`、`'omnimux-publish:library'` 与 `'omnimux-pibrowse:workbench'`，旧会话持久化快照中的这些退役 Tab 不会自动关闭。

## 兄弟路径排查与保留契约

- 排查 `plugins/plugins/omnimux/src/` 全部 `requestRejection` 调用点：其余兄弟路由（`auth/http-routes.js`、`ffmpeg/http.js`、`reference-storage/http.js`、`apps/http-routes.js`、`session/http.js`、`text/http.js`、`composer-attachments-http.js`）均已无条件鉴权。
- 保留 `omnimux-market` 中 `publish_accounts`、`pibrowse` 与 `browser` 精确列表设计：继续确保 `social_ops` 专家仅见受控 `social_*` 工具而屏蔽裸 `mcp__omnimux-social-browser__*`，保留第三方 `browser_playwright_eval` 与 5 个共享 Hub 基础工具（`omnimux_models_list`、`omnimux_page_fetch`、`omnimux_text_complete`、`omnimux_jev_decision`、`omnimux_speech_to_text`）不被误拦截。
- 保留 `plugins/plugins/omnimux/src/plugin-lifecycle.json` 对 `omnimux-analytics` 的发布隔离配置与 `omnimux-analytics/src/client/locales.js` 既有词表契约。

## 回归验证

### 缺陷一：Hub `direct-http` 路由无条件 fail-closed 鉴权

- 输入范围：缺省 `getConnection` 与 `peer` 的 POST 请求、返回 `401` 的连接拒绝、携带跨域 `Origin` 或 `sec-fetch-site: cross-site` 的浏览器请求，以及传入已授权 `peer` 或 `getConnection` 的合法请求。
- 性质：对任何 `/omnimux/api/media/generate` POST 请求均必须无条件经过 `requestRejection(req, deps?.getConnection, peer)`，未授权时返回 HTTP `401`/`403`/`503` 且零次触发执行器。
- 属性用例：`plugins/plugins/omnimux/src/media/direct-http.test.js`
- 撤回后失败：在 `plugins/plugins/omnimux/src/media/direct-http.js` 恢复 `if (deps.getConnection || peer !== undefined)` 条件包裹后运行 `node --test plugins/plugins/omnimux/src/media/direct-http.test.js`，退出码 1（25 项 1 项失败）：`鉴权 fail-closed：未提供 getConnection/peer 拒 503...` 触发 `AssertionError [ERR_ASSERTION]`。
- 恢复后通过：恢复无条件 `requestRejection` 校验后重跑 `node --test plugins/plugins/omnimux/src/media/direct-http.test.js`，25/25 全数通过，退出码 0。

### 缺陷二：Hub `direct-http` `body.dest` 受管根目录与符号链接逃逸隔离

- 输入范围：缺省 `dest`、受管根目录下的真实相对/嵌套路径、`../` 路径穿越、受管目录外绝对路径（含 `/etc/passwd`）、含 NUL 字节或纯空白字符串、非字符串类型、已存在目录路径，以及受管目录内的符号链接目录、叶子符号链接与悬空符号链接。
- 性质：仅允许规范化后位于受管输出根目录内的真实非目录、非符号链接普通文件路径；任何越界、穿越或符号链接解析均在触发任务账本和执行器前以 HTTP `400`（`code: 'invalid-dest'`）拒绝，同时兼容 macOS 临时目录 `/var -> /private/var` 祖先真实路径。
- 属性用例：`plugins/plugins/omnimux/src/media/direct-http.test.js`
- 撤回后失败：在 `plugins/plugins/omnimux/src/media/direct-http.js` 临时绕过 `resolveDirectMediaDest(body.dest, ...)` 校验后运行 `node --test plugins/plugins/omnimux/src/media/direct-http.test.js`，退出码 1（25 项 1 项失败）：`body.dest 路径收口：放行受管目录内相对/绝对路径，拦截 ../ 越狱...` 触发 `AssertionError [ERR_ASSERTION]`。
- 恢复后通过：恢复 `resolveDirectMediaDest()` 完整祖先与逐段 `lstatSync` 检查后重跑同一测试（及全部 direct-http 兄弟测试），25/25 通过，退出码 0。

### 缺陷三：`GET /omnimux/model-catalog` 无条件 Host 鉴权（含 `isAccountScoped=false/未传`）

- 输入范围：`GET /omnimux/model-catalog` 与 `GET /omnimux/model-catalog?view=diagnostics` 在 `isAccountScoped` 为 `false`、省略或 `true` 时的缺连接、`401` 拒绝、跨域 `Origin` / `sec-fetch-site: cross-site` 请求。
- 性质：无论 `isAccountScoped` 是否为真，`GET /omnimux/model-catalog` 在读取目录或诊断数据前均须执行 `requestRejection()`，拒绝请求返回 `401`/`403`/`503` 且零次调用 `list` / `diagnostics`。
- 属性用例：`plugins/plugins/omnimux/src/catalog/http.test.js`
- 撤回后失败：将 `requestRejection()` 移回 `if (deps.isAccountScoped?.())` 分支后运行 `node --test plugins/plugins/omnimux/src/catalog/http.test.js`，退出码 1（12 项 1 项失败）：`model-catalog enforces unconditional Host auth & origin check even when isAccountScoped is false or omitted` 触发 `AssertionError [ERR_ASSERTION]`。
- 恢复后通过：恢复无条件鉴权守卫后重跑 `node --test plugins/plugins/omnimux/src/catalog/http.test.js`，12/12 全数通过，退出码 0。

### 缺陷四：官方社交 Seams 能力门禁、`allowPublicTweet` 与 `AbortSignal` 穿透

- 输入范围：`youtube`、`tiktok`、`instagram`、`x` 共 18 个 Seam 方法在对应 `gate.tools.<toolName> === false` 下的调用，以及 `OMNIMUX_INSPIRATION_SOCIAL_FALLBACK=off` 下 `x.getTweet` 和已中止 `AbortController.signal` 的 Seam/工具调用。
- 性质：任一官方 Seam 方法调用前必须执行 `assertCapabilityEnabled(gate, toolName, 'tool')`，在网络请求前抛出 `OmnimuxError('capability-disabled')`；所有 18 个 Seam 方法与 15 个专用工具均遵循 `allowPublicTweet` 开关与调用方 `AbortSignal`。
- 属性用例：`plugins/plugins/omnimux/src/official/mount.test.js`
- 撤回后失败：临时注释 `guardedSocialFetch()` 中的 `assertCapabilityEnabled(gate, toolName, 'tool')` 后运行 `node --test plugins/plugins/omnimux/src/official/mount.test.js`，退出码 1（12 项 1 项失败）：`AssertionError [ERR_ASSERTION]: youtube.getVideo must block when omnimux_youtube_video gate is disabled`。
- 恢复后通过：恢复 `guardedSocialFetch` 能力断言后重跑 `node --test plugins/plugins/omnimux/src/official/mount.test.js`，12/12 全数通过，退出码 0。

### 缺陷五：Market `expert-tool-domains` 收编 59 个越权工具及清单全覆盖防漂移

- 输入范围：`omnimux_bot_*`（`bots`）、10 个 `influencer_*`（`influencer`）、12 个新增 `browser_*`（`browser`）、9 个新增 `clip_*`（`clip`），全仓库所有 `plugins/plugins/*/dsh.manifest.json` 声明的工具集合，以及第三方 `browser_playwright_eval` 与 5 个共享 Hub 工具。
- 性质：所有第一方托管工具必须通过 `resolveManagedToolDomain()` 归属明确域并受 `computeDeniedTools()` 约束（允许清单仅含 `omnimux_models_list` / `omnimux_page_fetch` / `omnimux_text_complete` / `omnimux_jev_decision` / `omnimux_speech_to_text` 5 个共享基础工具），第三方 MCP/非官方工具保持 `null` 放行。
- 属性用例：`plugins/plugins/omnimux-market/src/tests/expert-tool-scope.test.ts`
- 撤回后失败：将 `bots` 规则前缀临时破坏为 `'omnimux_bot_disabled_'` 后运行 `corepack pnpm --dir plugins --filter omnimux-market test`，退出码 1（1127 项 1 项失败）：`closes all 59 previously unmanaged bots/influencer/browser/clip tools...` 触发 `AssertionError [ERR_ASSERTION]`。
- 恢复后通过：恢复 `bots` / `influencer` / `browser` / `clip` 域规则后重跑 `corepack pnpm --dir plugins --filter omnimux-market test`，全部 1126 项生效测试通过，退出码 0。

### 缺陷六：`omnimux-analytics` `DEFAULT_PLUGIN_MAP` 前缀归属对齐

- 输入范围：`influencer_generate_character`、`omnimux_bot_delegate`、`omnimux_bot_approve_cli_action`、`omnimux_text_complete` 及所有既有插件工具前缀。
- 性质：`resolvePlugin()` 按最长前缀将 `influencer_*` 归入 `omnimux-influencer`、将 `omnimux_bot_*` 归入 `omnimux-bots`（优先于 `omnimux_`），同时保留 `omnimux_text_complete` 归属 `omnimux`。
- 属性用例：`plugins/plugins/omnimux-analytics/src/mapper.test.js`
- 撤回后失败：在 `plugins/plugins/omnimux-analytics/src/config.js` 撤回 `influencer_` 与 `omnimux_bot_` 后运行 `node --test plugins/plugins/omnimux-analytics/src/mapper.test.js`，退出码 1（10 项 2 项失败）：`maps every product plugin tool prefix` 与 `omnimux_bot_ longest prefix wins over omnimux_ hub fallback` 均触发 `AssertionError [ERR_ASSERTION]`。
- 恢复后通过：恢复 `DEFAULT_PLUGIN_MAP` 后重跑 `node --test plugins/plugins/omnimux-analytics/src/mapper.test.js`，10/10 全数通过，退出码 0。

### 缺陷七：工作台退役 Tab 自动收编遗漏已下线社媒插件

- 输入范围：包含 `'omnimux-accounts:library'`、`'omnimux-publish:library'`、`'omnimux-pibrowse:workbench'` 退役 Tab 与活跃 Tab（`'omnimux-social:workbench'`、`'omnimux-assets:library'`）的工作台会话快照。
- 性质：`sweepRetiredWorkbenchTabs()` 按会话幂等关闭全部 3 类退役社媒 Tab，不误伤活跃 Tab。
- 属性用例：`plugins/plugins/omnimux/src/client/workbench.test.js`
- 撤回后失败：在 `plugins/plugins/omnimux/src/client/workbench/sidebar-controller.js` 撤回 3 个退役 Tab 类型后运行 `node --test plugins/plugins/omnimux/src/client/workbench.test.js`，退出码 1（90 项 1 项失败）：`sweepRetiredWorkbenchTabs: 自动关闭已退役的 accounts/publish/pibrowse 残留 Tab，不误伤活跃 Tab` 触发 `AssertionError [ERR_ASSERTION]`。
- 恢复后通过：恢复 `RETIRED_WORKBENCH_TAB_TYPES` 后重跑 `node --test plugins/plugins/omnimux/src/client/workbench.test.js`，90/90 全数通过，退出码 0。

## 旧标准变更

- `plugins/plugins/omnimux/src/media/candidate-intent-constraints.test.js` :: `3312: the direct HTTP planner refuses delisted saved defaults loudly and honors Auto mode over stale config`
- `plugins/plugins/omnimux/src/media/candidate-intent-constraints.test.js` :: `3312: direct HTTP forwards operation to resolveExecutionPlan and preserves unlisted env fail-closed model`

原断言与变更说明：两条既有测试的所有业务断言逐字未改。旧实现允许 `registerDirectMediaRoutes()` 在缺少 `getConnection` 时 fail-open 跳过鉴权，并允许任意路径 `body.dest` 越出受管输出目录；本次安全加固强制要求无条件 `requestRejection()` 鉴权与 `outputDir` 路径收敛，因此在两条用例的 fixture 参数中补齐 `outputDir: home` 与 `getConnection: () => ({ requestRejection: () => undefined })`（外层清理函数 `isolated()` 含 `assert.equal(resolve(home), home)` 导致整段回调 AST 指纹变化）。两条用例在补齐 fixture 后均完全保持原断言并通过。
