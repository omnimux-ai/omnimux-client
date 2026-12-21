# 修复无头 Chrome 启动未禁用 macOS 钥匙串导致反复弹窗

## 背景与根因

在 macOS 上运行无头 Chrome 测试（尤其当测试隔离了 `HOME` 或钥匙串不可用时），`@omnimux/host-kit` 的 `buildHeadlessChromeArgs`、`style-dom-probe.mjs`、`extension-e2e.mjs` 以及仓库内多处 E2E 测试与可复用 QA 启动脚本未传入 `--use-mock-keychain` 与 `--password-store=basic`，导致 Chromium 尝试访问系统登录钥匙串，连续弹出「找不到用于储存“Chrome”的钥匙串」。

## 修改范围与兄弟路径排查

统一向以下 17 个无头 Chrome 启动文件追加 `'--use-mock-keychain'` 与 `'--password-store=basic'`，并更新 2 个单测与全部 13 处 `@omnimux/host-kit` 消费插件的 `lib/host-kit.js` 产物及 `bundle.lock.json`：

- 共享权威源（3 处）：`plugins/packages/host-kit/src/chrome.js`（同步至 13 个消费插件产物）、`plugins/scripts/test-fixtures/style-dom-probe.mjs`、`plugins/scripts/lib/extension-e2e.mjs`（保持 `args.splice(5, 0, '--enable-unsafe-extension-debugging')` 索引不变）。
- 自动化 E2E 用例与 test-support 探针（11 处）：`omnimux-inspiration/src/client/rival-filter-polish.e2e.test.js`（3 处）、`omnimux-market/src/client/plugins-column-nav.e2e.test.js`、`omnimux-products/tests/e2e/form-back-button.e2e.spec.js`、`omnimux-viewer/src/media-viewer/preview-frame-chrome.e2e.test.js`、`omnimux-viewer/src/media-viewer/session-highlights-lineage.e2e.test.js`、`omnimux-workflow/tests/e2e/canvas-toolbar-transfer-buttons-removed.e2e.test.mjs`、`omnimux-workflow/tests/e2e/header-draft-entry-removed.e2e.test.mjs`、`omnimux/tests/e2e/composer-quick-shortcuts-narrow-layout.e2e.test.mjs`、`plugins/tests/e2e/apple-motion-system.e2e.test.mjs`、`omnimux/test-support/cdp-media-probe.mjs`、`omnimux-viewer/test-support/slot-multiselect-476/slot-multiselect-qa.mjs`。
- 可复用 worktree QA 启动器（3 处）：`plugins/scripts/worktree-web-qa.mjs`（4 处）、`plugins/scripts/worktree-app-qa.mjs`、`plugins/scripts/worktree-default-mode-qa.mjs`。
- 明确不在本次范围：
  - `omnimux-viewer/src/convert.ts` 与 `convert.test.ts`（调用 LibreOffice `--headless`，非 Chrome）。
  - Playwright `chromium.launch` / `launchPersistentContext` 调用点（Playwright 默认已注入 `--password-store=basic` 与 `--use-mock-keychain`）。
  - 历史一次性 `plugins/scripts/verify-*.mjs` 与单项特性 `*-qa.mjs` 脚本。

## 旧标准变更

- `plugins/scripts/style-dom-probe.test.mjs` :: `success keeps the original JSON and arguments with independent temporary profiles`
  - 原断言：`assert.deepEqual(call.args, ['--headless=new', '--incognito', \`--user-data-dir=${call.profile}\`, '--disable-gpu', '--disable-extensions', '--no-first-run', '--no-default-browser-check', '--window-size=1600,800', '--virtual-time-budget=1500', '--dump-dom', \`file://${call.page}\`])`。
  - 必须改的理由：`style-dom-probe.mjs` 必须在无头 Chrome 参数中包含 `--use-mock-keychain` 与 `--password-store=basic` 以禁用 macOS 钥匙串访问，原有全量参数数组严格相等断言需同步纳入这两个标志位。
  - 新期望证据：`'--no-default-browser-check'` 后紧跟 `'--use-mock-keychain', '--password-store=basic'`，其余参数与顺序保持不变，且 `node --test plugins/scripts/style-dom-probe.test.mjs` 全部通过（撤回实现改动时 `deepStrictEqual` 精确报缺失该两项参数）。

## 回归验证

### `buildHeadlessChromeArgs` 默认包含模拟钥匙串参数

- 输入范围：basic proxy 模式与 hardened airgap（`webgl`、`disableDevShmUsage`、`disableNonProxiedUdp`、`extraArgs`）模式下的 `buildHeadlessChromeArgs(userDataDir, opts)` 调用。
- 性质：两种模式返回的参数数组均同时包含 `'--use-mock-keychain'` 与 `'--password-store=basic'`，且原有参数与结尾 `'about:blank'` 不变。
- 属性用例：`plugins/packages/host-kit/test/chrome.test.mjs`
- 撤回后失败：用 `git apply -R` 暂时撤回 `plugins/packages/host-kit/src/chrome.js` 与 `plugins/scripts/test-fixtures/style-dom-probe.mjs` 改动后执行 `node --test plugins/packages/host-kit/test/chrome.test.mjs plugins/scripts/style-dom-probe.test.mjs plugins/scripts/style-dom-probe-retry.test.mjs`，退出码 `1`（`28/30` 通过，`2` 失败）：`builds standardized headless args for both basic proxy and hardened airgap modes` 在 `assert.ok(basicArgs.includes('--use-mock-keychain'))` 处抛 `AssertionError`。
- 恢复后通过：恢复补丁后执行同一测试命令，退出码 `0`（`30/30` 全部通过）。

### `style-dom-probe` 默认包含模拟钥匙串参数

- 输入范围：`runStyleDomProbe` 通过合成 Chrome 进程执行一次标准 DOM 探测。
- 性质：传递给 Chrome 的参数数组在 `'--no-default-browser-check'` 之后包含 `'--use-mock-keychain'` 与 `'--password-store=basic'`，原有参数与顺序不变。
- 属性用例：`plugins/scripts/style-dom-probe.test.mjs`
- 撤回后失败：同上撤回补丁后，`success keeps the original JSON and arguments with independent temporary profiles` 抛 `AssertionError [ERR_ASSERTION]`（`deepStrictEqual` 实际输出缺少 `'--use-mock-keychain'` 与 `'--password-store=basic'`）。
- 恢复后通过：恢复补丁后执行同一测试命令，退出码 `0`（`30/30` 全部通过）。
