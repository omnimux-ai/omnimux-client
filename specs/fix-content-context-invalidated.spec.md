# 修复内容脚本 `Extension context invalidated.` 未捕获异常

## 背景

在 Chrome MV3 下，用户重新加载或更新已解压/本地安装的 `omnimux-browser` 扩展后，原先已打开的页面标签页中的内容脚本仍保留旧的孤儿隔离世界（DOM 监听器、`SelectionWatcher` 定时器、SPA 路由轮询器、`MutationObserver` 与 `subscribeFlag` 监听）。当用户在新触发选中划线或页面状态变更时，内容脚本调用 `chrome.runtime.sendMessage`、`chrome.runtime.getURL`、`chrome.i18n.getUILanguage` 或监听器的 `addListener`/`removeListener`，浏览器会**同步抛出** `Error: Extension context invalidated.`（而非返回 rejected Promise），导致 `.catch(() => {})` 无法接住而在 Chrome 扩展错误页报 `Uncaught Error: Extension context invalidated.`（栈追踪指向打包后 `content.js:15 (匿名函数)`）。

## 假设

1. 根因在于 `extension/src/content/index.ts` 中 `SelectionWatcher` 回调直接执行 `void chrome.runtime.sendMessage({ type: 'DSH_SELECTION', selection }).catch(() => {})`，当 `sendMessage` 同步抛错时绕过 Promise `.catch`，且未调用 `selectionWatcher.dispose()` 终止后续触发。
2. 同批次存在同类同步/异步未防护兄弟调用点：`content/index.ts`（`DSH_CONTENT_READY`、`onMessage.addListener`、异步 `sendResponse`）、`content/fab-companion.ts`（`getURL` 未先检查且晚于宿主 DOM 挂载、`ISSUE_FLOAT_MEDIA_GRANT` 未防同步抛错、`PAGE_CONTEXT_UPDATE` 失效未停定时器与监听、`onMessage` 监听未在 `unsubscribe` 卸载）、`content/media-hover/actions.ts`、`feature-flags.ts`、`i18n.ts`、`tiktok-scene/transport.ts`、`twitter-copilot/menu.ts`（`detectCopilotLocale`、`sendCopilotLog`）以及 `twitter-poster`（`compose.ts`、`index.ts`、`opinion.ts`）。
3. 判断扩展上下文是否失效时，**不能**仅因 `'id'` 属性未出现在 `chrome.runtime` 对象上就拒发（部分现有 JSDOM 单元测试 mock `chrome.runtime` 时未提供 `id` 字段），应使用 `'id' in runtime && !runtime.id` 并始终配合 `try/catch` 捕获同步与异步异常。

## 新用户基线

首次安装或刚重新加载扩展后的已打开标签页上，划词选中、展开或关闭悬浮工作台、SPA 路由切换及 X/TikTok 页面辅助面板均不应向扩展错误面板或控制台抛出未捕获的 `Extension context invalidated.`；旧孤儿内容脚本在首次感知扩展上下文失效后自动注销监听、停止定时轮询并摘除无用定时器，同时不留空 `#omnimux-companion-root` 占位节点。

## 范围

- 新增共享上下文守卫模块 `plugins/plugins/omnimux-browser/extension/src/shared/extension-context.ts`。
- 新增纯生命周期注册模块 `plugins/plugins/omnimux-browser/extension/src/content/runtime-lifecycle.ts`。
- 加固并清理以下调用点：
  - `plugins/plugins/omnimux-browser/extension/src/content/index.ts`
  - `plugins/plugins/omnimux-browser/extension/src/content/fab-companion.ts`
  - `plugins/plugins/omnimux-browser/extension/src/content/media-hover/actions.ts`
  - `plugins/plugins/omnimux-browser/extension/src/feature-flags.ts`
  - `plugins/plugins/omnimux-browser/extension/src/i18n.ts`
  - `plugins/plugins/omnimux-browser/extension/src/content/tiktok-scene/transport.ts`
  - `plugins/plugins/omnimux-browser/extension/src/content/twitter-copilot/menu.ts`
  - `plugins/plugins/omnimux-browser/extension/src/content/twitter-poster/compose.ts`
  - `plugins/plugins/omnimux-browser/extension/src/content/twitter-poster/index.ts`
  - `plugins/plugins/omnimux-browser/extension/src/content/twitter-poster/opinion.ts`
- 新增双向证伪回归测试 `plugins/plugins/omnimux-browser/extension/tests/content-context-invalidated.spec.ts`（不修改既有测试断言）。

## 证伪方式

1. 在 `content-context-invalidated.spec.ts` 中构造真实扩展失效场景（`chrome.runtime.sendMessage` / `getURL` / `getUILanguage` / `onMessage.addListener` / `removeListener` / `storage.local` 同步抛出 `new Error('Extension context invalidated.')`，以及 `chrome.runtime.id === undefined` 与 `getURL` 返回 `chrome-extension://invalid/...`）。
2. 回退核心守卫实现后运行新测试，确认测试用例明确因 `Error: Extension context invalidated.` 未捕获抛错而失败；恢复修复后全套测试通过。
3. 构建 `extension/dist/content.js` 并静态核查打包产物中不再存在裸露的 `chrome.runtime.sendMessage({type:"DSH_SELECTION"...}).catch(...)` 与未防护 `chrome.runtime.getURL`。

## 验收

- `corepack pnpm --dir plugins --filter omnimux-browser build` 与 `test` 全部通过（含新增回归测试）。
- `corepack pnpm --dir plugins verify:silent-catch`、`run build:all`、`check:boundaries`、`verify:product-baseline`、`verify:dsw-tokens`、`verify:plugin-load`、`test:plugin-load` 通过。
- `node scripts/bundle-lock.mjs` 与 `node scripts/workspace-check.mjs --check` 通过。
- 提交后 `verify-fix-regression-test.mjs`、`verify-test-standard-declarations.mjs`、`check-tracked-artifacts.mjs`、`auto-qa-gate.mjs` 通过，且在独立工作树完成 Chromium 解压扩展实测或真实构建核验并合入 Dev 复核通过。
