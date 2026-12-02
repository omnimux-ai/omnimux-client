# 浏览器推文助手按场景精准分流接入 OmniMux 推文专用接口

## 背景

OmniMux 网关新增了 `x-tweet-writer` 任务插件（`POST /x-tweet-writer/v1/jobs` 与 `GET /x-tweet-writer/v1/jobs/:task_id`），提供两类专门面向 X (Twitter) 的编排能力：`reply`（专业观点补充、去 AI 味规则审计与四维涨粉排序）与 `remake`（先抽抽象 `spark` 再重构改写，并经相似度门禁防抄袭）。

浏览器插件的推特就地助手现有四大场景（17 个菜单项）全部走本地桌面宿主会话模型补全，存在以下匹配差异：

1. `REPLY_DETAIL`（推文回帖助手）：「高赞神评生成」「专业深度探讨」「地道英文评论」与 `reply` 管线高度契合；「同行互关建联」「机智幽默回怼」的语气和评价导向与服务端固定人设及 `d4_low_risk` 规则冲突。
2. `POST_NEW`（推特创作助手）：「爆款推文复刻」「地道英文原创」仅在**发帖框无草稿且已采样首页热帖种子**时与 `remake` 契合；有草稿润色、无热帖纯原创、以及「行业长推串」「金句观点提炼」「热点借势发帖」均与 `remake` 的单帖去重机制不匹配。
3. `POST_QUOTE`（引用转发助手）：「增量视角补充」「批判碰撞探讨」本身携带被引原推 `quotedTweetText`，与服务端 `Quote-tweeting` 上下文构造完全契合；「核心要点提炼」「真诚背书推荐」保留原会话模型。
4. `REPLY_FEED`（快捷互动助手）：要求 20–40 字短平快破冰，与专业深度评分规则不匹配，保留原会话模型。

同时，原有 `injector.ts` 会在填入前再次调用 `sanitizeTweetText()`，把多段中文强行压成单段并截断至 120 字，且菜单项未体现哪些操作走推文专用接口。

## 假设

- 所有与 OmniMux 网关 `x-tweet-writer` 交互的 HTTP 提交、退避轮询、凭据解析与配额/登录错误分类均收口在执行中枢 `plugins/plugins/omnimux/`（通过 `ctx.provide('tweetWriter', api)` 暴露），`omnimux-browser` 仅负责 WS Bridge 校验透传，完全满足 Hub 单一出口架构边界且**不在对话 Agent 工具面注册新工具**。
- 在 Chrome 扩展侧按场景、菜单项 ID 与草稿状态做精准分流（方案 A）：
  - `REPLY_DETAIL`：`ai-tweet-reply-high`、`ai-tweet-comment`、`twitter-reply-en` → `tweet-writer` (`mode: 'reply'`)；其余 2 项保留原 `session` 链路。
  - `POST_NEW`：仅当 `!draftText.trim()` 且 `feedHotTweets.length > 0` 时，`ai-hot-tweets`、`twitter-post-en` → `tweet-writer` (`mode: 'remake'`，且不传 `spark` 防止覆盖阶段一抽取)；其余 3 项及有草稿/无热帖态保留原 `session` 链路。
  - `POST_QUOTE`：`ai-retweet`、`ai-quote-debate` → `tweet-writer` (`mode: 'reply'`，`sourceText = quotedTweetText`)；其余 2 项保留原 `session` 链路。
  - `REPLY_FEED`：全部保留原 `session` 链路。
- 命中 `x-tweet-writer` 的菜单项严格遵循 Fail-Loud：遇未登录、未启密钥、额度不足、相似度门禁拒稿、超时或桌面宿主版本过旧时直接展示可操作双语提示，不静默回退旧模型、不触发客户端禁用词二次重试（防双倍扣费），并通过 `preserveFormatting: true` 保留服务端返回的完整多段结构。
- 命中 `x-tweet-writer` 的菜单项在下拉菜单右侧展示单色胶囊角标（中文 `推文专用` / 英文 `Tweet AI`，不含中点 `·`），并在 `POST_NEW` 检测到已有草稿时动态隐藏，确保展示状态与实际路由一致。

## 新用户基线

- 依赖：新用户安装桌面壳与浏览器扩展、登录 OmniMux 账号并在设置中启用账号调用密钥（或通过环境注入 `OMNIMUX_API_KEY`）后即可触发 `x-tweet-writer` 分流路径；不依赖开发机私有路径、本地代理或回环模型地址。
- 缺省与报错：
  - 未登录或未激活账号调用密钥时，中枢通过 `modelKeys.resolve()` 抛出 `needs-omnimux` 或 `official-credential-required`，经 Bridge 映射为 `needs-auth`，扩展向用户展示明确的中文/英文引导提示，绝不静默回退或伪造成功结果。
  - 账户额度不足（HTTP 402/配额异常）映射为 `quota-exceeded`；原帖改写相似度未过门禁映射为 `similarity-rejected`；旧版宿主未提供 `tweetWriter` 能力映射为 `unavailable`，均明确提示用户处理。

## 范围

- `ui-demo/browser-tweet-writer-badge-demo.html`：修改前后对比的高保真 HTML 交互演示（覆盖亮/暗主题、中英文、375px 窄屏、`POST_NEW` 草稿切换显隐角标）。
- `plugins/plugins/omnimux/src/tweet-writer/client.js` 与 `mount.js`、`plugins/plugins/omnimux/src/host/apply.js`：实现并挂载 `ctx.provide('tweetWriter', ...)`（不调用 `ctx.tools.register`）。
- `plugins/plugins/omnimux-browser/src/protocol.ts`、`server.ts`、`index.ts`：新增 `omnimux.tweetWriter` WS RPC、Tagged Outcome、严格白名单参数校验（拒绝 URL 抓取字段）与 90s 超时管理。
- `plugins/plugins/omnimux-browser/extension/src/background/rpc.ts` 与 `index.ts`：支持按调用覆盖 `timeoutMs`（95s）并处理 `DSH_TWITTER_COPILOT_TWEET_WRITER`（校验 `caps.tweetWriter`）。
- `plugins/plugins/omnimux-browser/extension/src/content/twitter-copilot/routing.ts`、`menu.ts`、`styles.css`、`sanitizer.ts`、`injector.ts`：实现精准分流、动态视觉角标、保留段落的轻量净化与结构化报错。
- 自动化测试：`plugins/plugins/omnimux/src/tweet-writer/client.test.js`、`mount.test.js`、`plugins/plugins/omnimux-browser/tests/tweet-writer-bridge.spec.ts`、`plugins/plugins/omnimux-browser/extension/tests/twitter-copilot-routing.spec.ts`、扩展真实浏览器 E2E（Mock 网关）。

不做：不在对话 Agent 工具面注册任何新工具；不修改网关与推文后端仓库契约；不改动 `REPLY_FEED` 链路。

## 证伪方式

1. **架构边界与工具面隔离**：运行 `corepack pnpm --dir plugins check:boundaries`、`verify:product-baseline` 与 `mount.test.js`，若 `omnimux-browser` 出现直连 HTTP/读密钥，或 `mountTweetWriter` 调用了 `ctx.tools.register`，立即判失败。
2. **分流与入参防错位**：运行 `twitter-copilot-routing.spec.ts` 与 `client.test.js`，验证以下反例均被拦截或拒绝：
   - `remake` 分支绝不携带 `spark`；
   - `twitter-reply-en` / `twitter-post-en` 在中文页面仍锁死 `lang: 'en'` 与 `enableRank: false`；
   - `POST_NEW` 有草稿时角标隐藏且路由回 `session`；
   - 任何含 `url` / `tweet_url` 等抓取字段的载荷被 `validateTweetWriterInput`、`parseTweetWriterRequest` 与 `client.js` 拒绝；
   - 命中旧禁用词表不再触发二次扣费重试；失败枚举绝不回退调用 `DSH_TWITTER_COPILOT_GENERATE`。
3. **排版保真与超时阶梯**：200 字 3 段中文回复经 `injectTweetText(..., { preserveFormatting: true })` 注入后必须保留全部段落和长度；`rpc.ts` 覆盖默认 30s 与 95s 自定义超时；Hub 轮询、Bridge 与扩展超时严格满足 85s < 90s < 95s。
4. **视觉与真实浏览器验收**：使用无头 Chromium 在亮/暗双主题、270px 菜单打开态与 375px 窄屏下实测 `ui-demo/browser-tweet-writer-badge-demo.html` 无溢出、无中点、无紫色；使用隔离未打包扩展 + 本地 Mock 网关跑通端到端提交流与报错弹窗。

## 验收

- `corepack pnpm --dir plugins --filter omnimux test`
- `corepack pnpm --dir plugins check:boundaries`
- `corepack pnpm --dir plugins verify:product-baseline`
- `corepack pnpm --dir plugins verify:silent-catch`
- `corepack pnpm --dir plugins --filter omnimux-browser build`
- `corepack pnpm --dir plugins --filter omnimux-browser test`
- `corepack pnpm --dir plugins verify:plugin-load`
- `corepack pnpm --dir plugins test:plugin-load`
- `corepack pnpm --dir plugins run build:all`
- `node scripts/bundle-lock.mjs && node scripts/workspace-check.mjs --check`
- 真实浏览器渲染验收（HTML 演示 + Worktree 未打包扩展 Mock 网关 E2E）

## 旧标准变更

- `plugins/plugins/omnimux/src/host/apply.test.js` :: `registers media, text, identity, attachments, and catalog seams in a stable order`
  - 原断言校验默认挂载的 `provided` 服务列表末尾为 `'mediaResolver'`；本次新增 Hub 中立服务缝隙 `ctx.provide('tweetWriter', api)`（严格不注册任何 `ctx.tools` 对话工具），故同步扩展 `provided` 期望数组末尾包含 `'tweetWriter'`。
- `plugins/plugins/omnimux/src/host/apply.test.js` :: `registers all 55 tools and every provided seam by default`
  - 同上：工具集合 55 项维持完全不变，`provided` 服务列表期望同步追加 `'tweetWriter'`。
- `plugins/plugins/omnimux/src/host/apply.test.js` :: `disables all gated capabilities when gate.enabled is false`
  - 同上：`provided` 服务列表期望同步追加 `'tweetWriter'`（门控仍保持生效并在调用期拦截）。
- `plugins/plugins/omnimux/src/host/apply.test.js` :: `fine-grained disables media, text models, and official tools via gate`
  - 同上：`provided` 服务列表期望同步追加 `'tweetWriter'`。
- `plugins/plugins/omnimux-browser/tests/composition.spec.ts` :: `boots the bridge, authenticates over a real socket, and drives real gateway RPCs`
  - 原断言精确匹配 `hello.ok.caps` 对象未包含 `tweetWriter`；本次在 Bridge 服务端握手响应新增能力标记 `tweetWriter: true` 以供扩展区分新老版本桌面端，同步扩展该精确断言期望（其余原有字段与校验全部保留）。
