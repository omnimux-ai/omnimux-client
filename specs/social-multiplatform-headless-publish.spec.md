# Issue #593: Multi-Platform Account Login Auto-Import, Auto-Close & Background CDP Publishing (`omnimux-social`)

- **Related Issue**: #593
- **Tier Status**: `omnimux-social` remains in `tiers.alpha` (`private: true`); shared brand metadata in `dsh-ui-kit/social-platforms` extends platform metadata without altering `CANONICAL_PLATFORMS` compatibility.

## 1. Problem & Observed Runtime Gaps

1. Live end-to-end testing with `fury-agent 0.5.5` revealed four concrete gaps in `omnimux-social`:
   - `PiBrowseDriver.openUrl` launched profiles with `cdp: false` and failed to reuse already-open containers cleanly.
   - `PiBrowseDriver.listOpenPages` called non-existent `pages.list` IPC instead of `page.read` (`fury_read_page`).
   - Account creation required manual placeholder handles and manual window closing without authoritative login polling or `force_reauth` cookie clearing.
   - Publishing had no in-repo loopback isolated-world CDP execution engine: upstream `fury-agent` `page.read` omits `<input type="file">`, `[role="option"]`, and closed-shadow-root controls, blocking file upload, strict private visibility selection, and single-click Post execution in `background: true` mode.
2. Platform coverage stood at 4 platforms (`tiktok`, `x`, `youtube`, `instagram`) instead of covering all 10 major global + domestic creator platforms (`tiktok`, `x`, `youtube`, `instagram`, `facebook`, `douyin`, `xhs`, `kuaishou`, `wechat-channels`, `bilibili`).

## 2. Clean-Room Architecture & Deliverables

1. **Shared Platform Metadata (`dsh-ui-kit/social-platforms`)**:
   - Preserve `CANONICAL_PLATFORMS` (`['tiktok', 'instagram', 'youtube', 'x', 'facebook']`) untouched.
   - Export `EXTENDED_SOCIAL_PLATFORMS` covering all 10 platforms plus canonical aliases (`twitter` -> `x`, `xiaohongshu`/`rednote` -> `xhs`, `wechat_channels`/`wechat_video`/`shipinhao`/`channels` -> `wechat-channels`, `bili` -> `bilibili`) and `PLATFORM_BRAND_META` entries.
2. **Real `fury-agent` IPC & Loopback Isolated-World CDP Session (`src/engine/cdp-session.js`, `src/engine/pibrowse-driver.js`)**:
   - Strict loopback-only WebSocket validation (`127.0.0.1` / `localhost` / `[::1]`).
   - Isolated-world evaluation (`Page.createIsolatedWorld`), **never** calling `Runtime.enable`.
   - Background window focus emulation (`Emulation.setFocusEmulationEnabled({ enabled: true })` when `background: true`, preserving windowed anti-detect fingerprint without stealing desktop focus).
   - Cross-frame/shadow DOM file input discovery + `DOM.setFileInputFiles`, closed shadow-root button discovery + `DOM.getBoxModel` coordinates + trusted mouse clicks, cookie clearing for `forceReauth`, and real `page.read` IPC wiring.
3. **Authoritative Login Auto-Import & Auto-Close (`src/accounts/login-flow.js`, `src/accounts/login-probe.js`, `src/accounts/store.js`)**:
   - `startLogin({ platform, accountId, profileId, proxyId, group, forceReauth, timeoutSeconds, pollIntervalMs })`: opens isolated profile, optionally clears cookies, navigates to `PLATFORM_LOGIN_URLS[platform]`, polls platform-authoritative signals every `500ms`, auto-imports/merges handle + displayName into `accountsStore`, and ALWAYS calls graceful `stopProfile` (`SIGHUP`) in `finally` to flush cookies cleanly.
4. **10-Platform Clean-Room Background Publish Adapters & One-Shot Workflow (`src/publish/adapters/`, `src/publish/orchestrator.js`)**:
   - Clean-room original JS adapters for `tiktok`, `x`, `youtube`, `instagram`, `facebook`, `douyin`, `xhs`, `kuaishou`, `wechat-channels`, and `bilibili`.
   - Shared `common.js` safety guards: strict human-auth / CAPTCHA / slider halt (never bypasses), optional modal dismissal, strict non-public visibility confirmation BEFORE clicking submit (refuses submission if requested `private`/`friends`/`unlisted` cannot be read back), `submitting` watermark persisted BEFORE dispatching single click, `uncertain` never auto-retried, and `finally` graceful `stopProfile`.
   - `orchestrator.publishNow({ recordId, taskId, confirm: true, headless: true, autoClose: true })` executes `preflight -> inject -> single-click submit -> verify -> auto-close` in a single `background: true` session while keeping 4-stage endpoints intact.
5. **UI, HTTP Routes & Agent Tool Contracts**:
   - Expose `start_login`, `login_status`, `cancel_login`, `publish_now`, `visibility`, `headless`, `autoClose` across HTTP routes, `social_accounts_manage` / `social_publish_manage`, and `omnimux-social` React UI tabs (`AddAccountModal`, `AccountsMatrixTab`, `PublishHubTab`), updating `plugins/docs/contracts/plugin-agent-tools-inventory.md`.

## 3. Acceptance & Verification Plan

- Unit & bidirectional-falsification E2E tests covering `dsh-ui-kit/social-platforms`, `cdp-session`, `login-flow`, all 10 publish adapters, `orchestrator.publishNow`, `dispatcher`, `pibrowse-driver`, and React UI flows.
- Repository gates: `build:all`, `verify:plugin-load`, `verify:dsw-tokens`, `verify:licenses`, `verify:stages`, `verify-plugin-agent-tools`, `workspace-check`.
- Live real-world test: run `publishNow` in `background: true` (`headless: true`) against an isolated test TikTok account (`visibility: 'private'`), verify upload + modal dismissal + `Only you` guard + single-click confirmation + graceful `profile.stop` auto-close, and run worktree browser UI QA (`dark`, `light`, `390px` narrow).

## 回归验证

### 平台登录入口直达登录页

- 输入范围：`SUPPORTED_PLATFORMS` 全部 10 个受支持平台（`tiktok`、`x`、`youtube`、`instagram`、`facebook`、`douyin`、`xhs`、`kuaishou`、`wechat-channels`、`bilibili`），覆盖 `PLATFORM_LOGIN_URLS` 配置、`PLATFORM_LOGIN_SPECS.loginUrlRe` 正则、`extractIdentityFromSnapshot` 未登录态判定，以及 `createLoginFlowManager.startLogin()` 针对全 10 个平台传给 `driver.openUrl` 的初始跳转目标与 `waitUntilLoad: false` 参数（Issue `#683`）。
- 性质：所有平台登录入口必须使用 `https://` 直达登录页（不得落在 `/explore` 等公共推荐流或营销落地页），在未持登录 Cookie 时必须判定 `loggedIn: false`，且交互式登录启动时 `driver.openUrl` 必须直接导航到对应平台的 `PLATFORM_LOGIN_URLS[platform]`。
- 属性用例：`plugins/plugins/omnimux-social/src/accounts/login-urls.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux-social/src/accounts/login-urls.test.js`，用例在 `https://www.tiktok.com/` 与预期 `https://www.tiktok.com/login` 比对处失败（`AssertionError [ERR_ASSERTION]: actual 'https://www.tiktok.com/' !== expected 'https://www.tiktok.com/login'`），0 通过、1 失败。
- 恢复后通过：同一命令与同一测试输入通过（1/1 pass，退出码为 0），覆盖全部 10 个平台端到端 `startLogin` 导航断言。
