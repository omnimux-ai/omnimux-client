# X 账号主页更多菜单「加入灵感库」走账号监控添加路径

## 背景与目标

在 X / Twitter 账号主页点击头像右侧的更多（`...`）菜单时，菜单同时包含「复制链接到个人资料」与「通过聊天发送」「分享 @<handle>，通过...」。现有 `twitter-share-menu/menu.ts` 中的 `isTweetShareMenu` 误命中这些信号并在菜单底部插入「加入灵感库」，但点击后执行的是帖子分享保存链路（`DSH_X_SHARE_TO_INSPIRATION`），只接收 `/status/<id>` 并写入 `/omnimux/inspiration/local/{capture,import-url,}`，从未走账号监控添加接口 `POST /omnimux/inspiration/local/rival-accounts`。

本修复（关联 #1504）将 X 账号主页更多菜单识别为独立的 `profile-more` 类型，点击「加入灵感库」时严格经由账号监控添加路径提交 `POST /omnimux/inspiration/local/rival-accounts`（`{ url: "https://x.com/<handle>", background: true }`），不回退到灵感库作品保存接口，也不写入本地灵感媒体缓存；同时保持帖子分享菜单保存链路不变，且不干扰帖子更多菜单、侧边栏更多菜单、账号切换菜单及列表分享菜单。

## 假设

1. `omnimux-inspiration` 服务端已在 `EXTENSION_BRIDGE_POST_PATHS` 放行 `POST /omnimux/inspiration/local/rival-accounts`，经 `loopbackFetch`（`credentials: 'omit'` + `X-OmniMux-Bridge-Token`）提交 `{ url: "https://x.com/<handle>", background: true }` 后，首次新增返回 `201 { data: account, job }`，重复添加返回 `200 { data: account, existing: true, is_duplicate: true }`。无需改动 `omnimux-inspiration` 服务端契约。
2. X 账号主页更多菜单可以通过明确的个人资料菜单项文案（`复制链接到个人资料` / `Copy link to profile`、`关于此账号` / `About this account`、`分享 @handle`、`关闭转帖` / `开启转帖`）、`[data-testid="userActions"]` 触发器或跨语言结构兜底（无 `data-share-menu` 且同时含 `icon-link` 与 `@handle`）与帖子分享菜单、帖子更多菜单、侧边栏更多菜单和列表分享菜单准确区分。
3. 在执行 `closeShareMenu` 触发 `Escape` 关闭弹窗前先从菜单项文本中提取目标 `@handle`，可以避免 React / Base UI 立即卸载菜单导致丢失账号信息；子页签路径（如 `/<handle>/with_replies`、`/media`）统一归一为 `https://x.com/<handle>`。

## 证伪方式

1. 若实测或自动化验证中出现以下任一情形，即证伪上述假设：
   - 账号主页更多菜单仍被 `isTweetShareMenu` 命中，或点击「加入灵感库」仍发送 `DSH_X_SHARE_TO_INSPIRATION` / 请求 `/omnimux/inspiration/local/{capture,import-url,}`；
   - 账号主页子页签（如 `/<handle>/with_replies`、`/media`）未能归一到 `https://x.com/<handle>`，或非 X 域名、`/status/<id>`、保留路径被账号监控处理器放行；
   - 账号主页点击「加入灵感库」失败时静默回退到灵感库保存路径，或请求携带了 `Cookie` 头 / 缺失 `X-OmniMux-Bridge-Token`；
   - 帖子更多菜单（含主页上带 `@handle` 的帖子更多菜单）、侧边栏更多菜单、账号切换菜单或列表分享菜单被误注入「加入灵感库」；
   - 帖子分享菜单原有的「添加到书签文件夹」上方注入位置与图文/视频/纯文字入库链路出现回归。
2. 可执行验证命令：
   - `cd plugins/plugins/omnimux-browser/extension && node scripts/build.mjs`
   - `cd plugins/plugins/omnimux-browser/extension && pnpm typecheck && pnpm test`
   - `node --test plugins/plugins/omnimux-browser/tests/zero-middot.test.ts`
   - `cd plugins/plugins/omnimux-browser && pnpm exec vitest run --config vitest.e2e.config.ts tests/e2e/x-share-menu-inspiration.e2e.spec.ts`

## 免调研声明

本次改动为 `omnimux-browser` 扩展单模块内的缺陷修复（`L1` 级修复），直接沿用既有规格 `specs/twitter-share-menu-inspiration.spec.md` 的菜单注入模式以及 `omnimux-inspiration` 已有的 `POST /omnimux/inspiration/local/rival-accounts` 接口与 `readAccountImportOutcome` 响应解析契约，不新增依赖、插件或公共协议。

## 回归验证

### 账号主页更多菜单误走帖子灵感库路径

- 输入范围：X 账号主页（含中文、英文、繁体中文、日文个人资料更多菜单，`data-testid="userActions"` 触发器，以及 `/with_replies`、`/highlights`、`/articles`、`/media`、`/likes` 子页签）中的更多菜单，与同页帖子更多菜单、侧边栏更多菜单、账号切换菜单、列表分享菜单、非 X 域名及 `/status/<id>` 链接。
- 性质：账号主页更多菜单分类为 `profile-more` 且不被 `isTweetShareMenu` 命中；点击「加入灵感库」仅发送 `DSH_X_PROFILE_TO_ACCOUNT_MONITOR` 并向 `POST /omnimux/inspiration/local/rival-accounts` 提交 `{ url: "https://x.com/<handle>", background: true }`（无 `Cookie`、带 `X-OmniMux-Bridge-Token`），不请求 `/capture`、`/import-url`、`/local` 且不写灵感媒体缓存；非目标菜单不注入。
- 属性用例：`plugins/plugins/omnimux-browser/extension/tests/twitter-share-inspiration.spec.ts`
- 撤回后失败：临时仅撤回 `menu.ts` 中 `isProfileMoreMenu` 分类判定（固定返回 `false`）与 `index.ts` 中 `inspectMenu` 到 `handleSaveProfile` 的分流后运行 `corepack pnpm exec vitest run tests/twitter-share-inspiration.spec.ts`，2/21 断言失败（退出码 1）：`zh-cn: expected false to be true`，且点击账号主页更多菜单后实际派发 `DSH_X_SHARE_TO_INSPIRATION`（载荷为此前点击过的帖子 `https://x.com/KOF97AI/status/2137494587354874351`）而非 `DSH_X_PROFILE_TO_ACCOUNT_MONITOR`。
- 恢复后通过：恢复完整修复后执行同一命令 `corepack pnpm exec vitest run tests/twitter-share-inspiration.spec.ts`，21/21 全部通过（退出码 0）。
