#!/usr/bin/env node
/**
 * @file scripts/builtin-apps-browser-qa.mjs
 * @description 内置 AI 应用双模式真实浏览器 (CDP) 端到端自动化验收脚本
 *
 * 模式说明：
 *   默认模式（无桌面依赖，CI/Worktree 可直接运行）：
 *     1. 启动工作区真实的 `omnimux-workflow` Host（`mountWorkflowHost` + 内置免密钥 `mock` 网关）与真实 `omnimux` 模型目录；
 *     2. 通过 esbuild 打包真实 React 组件（ExploreTemplatesSection / AppTab / ProjectLibraryPage）并加载打包 DSH 主题样式与图标雪碧图；
 *     3. 拉起无头 Chromium（CDP），串行执行 Journey A–E：
 *        - A: 探索广场精选/行业应用展示、启动缓存写入与 isUserOverridden 升级保护；
 *        - B: 全量 7 款内置 AI 应用（或 --app 指定）交互改参、点击「立即生成」、轮询至 completed 并校验生成产物 HTTP 200 真实字节；
 *        - C: 「编辑应用」副本创建（GroupNode + 3 子节点）落盘真实 Host；
 *        - D: 「项目 → AI应用」列表、封面回退、titleActions 更多菜单、删除弹窗与零错误态；
 *        - E: 亮/暗双主题 + 768px 窄屏无横向溢出截图留证（PNG + 结构化 report.json）。
 *
 *   --dev 模式：
 *     连接本机运行中的 OmniMux Dev CDP 端口（默认 9229，可通过 OMNIMUX_CDP_PORT / --cdp-port 覆盖）执行非破坏性实机检查；
 *     端口不可达时严格 Fail-Closed 以退出码 2（BLOCKED）退出，绝不静默降级为无头 Mock。
 *
 *   --live 开关（必须与 --dev 联用）：
 *     触发真实模型与真实网关生成校验；未传 --all 且未传 --app 时默认仅运行 1 款代表应用（app-creatify-app-demo）避免误耗额度；
 *     未连 --dev 或实机/凭证未就绪时严格退出码 2（BLOCKED），绝不静默降级为 mock。
 */

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { build, buildSync } from 'esbuild';
import { assertPng, findChromePath } from './worktree-web-qa.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PLUGINS_ROOT = resolve(__dirname, '..');
const REPO_ROOT = resolve(PLUGINS_ROOT, '..');
const SRC_WORKFLOW_DIR = resolve(PLUGINS_ROOT, 'plugins/omnimux-workflow/src/workflow');
const FEATURED_DATA_PATH = resolve(PLUGINS_ROOT, 'plugins/omnimux/src/templates/featured-apps-data.js');
const BUNDLED_CATALOG_PATH = resolve(PLUGINS_ROOT, 'plugins/omnimux/src/catalog/cloud/bundled.js');
const CATALOG_LIST_PATH = resolve(PLUGINS_ROOT, 'plugins/omnimux/src/catalog/list.js');

const EXIT_PASS = 0;
const EXIT_FAIL = 1;
const EXIT_BLOCKED = 2;

const USAGE_TEXT = `Usage: node scripts/builtin-apps-browser-qa.mjs [options]

Options:
  --help                 Show this help message and exit 0
  --dev                  Attach to a running OmniMux Dev window via CDP (Fail-Closed exit 2 if unreachable)
  --live                 Run against real gateway/models (requires --dev; defaults to app-creatify-app-demo unless --all or --app)
  --app <appId>          Filter execution to a single built-in appId (default: all 7 in default mode)
  --all                  Run all 7 built-in apps (explicit opt-in required when combined with --live)
  --cdp-port <port>      CDP port for --dev mode (default: OMNIMUX_CDP_PORT env or 9229)
  --timeout-ms <ms>      Per-app execution timeout in ms (default: 30000 mock / 180000 live)
  --evidence-dir <dir>   Directory for PNG screenshots and report.json
`;

function removeDirWithRetry(targetDir, maxAttempts = 5) {
  if (!targetDir || !existsSync(targetDir)) return;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      rmSync(targetDir, { recursive: true, force: true });
      return;
    } catch (error) {
      if (attempt === maxAttempts) {
        console.warn(`[builtin-apps-qa] cleanup warning for ${targetDir}: ${error instanceof Error ? error.message : String(error)}`);
        return;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60 * attempt);
    }
  }
}

function loadVendoredThemeCss() {
  const versionPath = resolve(REPO_ROOT, 'dsh-version.json');
  const versionJson = JSON.parse(readFileSync(versionPath, 'utf8'));
  const dshVersion = String(versionJson?.dsh?.runtimePackageVersion || versionJson?.dsh?.sourceVersion || versionJson?.dsh || '').trim();
  assert.ok(dshVersion, 'dsh-version.json must declare a pinned dsh version');
  const archive = resolve(
    REPO_ROOT,
    `app/vendor/dsh-runtime/${dshVersion}/deepseek-ai-dsh-client-ui-theme-${dshVersion}.tgz`,
  );
  assert.ok(existsSync(archive), `Missing pinned DSH theme archive: ${archive}`);
  const cssParts = [];
  for (const entry of [
    'package/src/styles/base.css',
    'package/src/styles/design-platform.css',
    'package/src/styles/focus.css',
    'package/src/styles/scrollbar.css',
  ]) {
    try {
      const content = execFileSync('tar', ['-xOzf', archive, entry], {
        encoding: 'utf8',
        maxBuffer: 12 * 1024 * 1024,
      });
      if (content) cssParts.push(`/* ${entry} */\n${content}`);
    } catch {
      // Optional sub-stylesheets may vary across theme releases; base/design-platform cover tokens.
    }
  }
  const combined = cssParts.join('\n');
  assert.ok(combined.includes('--dsw-'), 'Pinned DSH theme archive must provide --dsw-* design tokens');
  return combined;
}

function createSingleReactPlugin() {
  const reactDir = realpathSync(resolve(PLUGINS_ROOT, 'node_modules/react'));
  const reactDomDir = realpathSync(resolve(PLUGINS_ROOT, 'node_modules/react-dom'));
  const dshUiKitEntry = realpathSync(resolve(PLUGINS_ROOT, 'packages/dsh-ui-kit/lib/index.js'));
  const dshPrimitivesPath = resolve(
    PLUGINS_ROOT,
    'packages/dsh-ui-kit/node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/index.js',
  );
  const dshPrimitivesEntry = existsSync(dshPrimitivesPath) ? realpathSync(dshPrimitivesPath) : null;
  return {
    name: 'single-react-and-kit',
    setup(buildPlugin) {
      buildPlugin.onResolve({ filter: /^react$/ }, () => ({ path: resolve(reactDir, 'index.js') }));
      buildPlugin.onResolve({ filter: /^react\/jsx-runtime$/ }, () => ({ path: resolve(reactDir, 'jsx-runtime.js') }));
      buildPlugin.onResolve({ filter: /^react\/jsx-dev-runtime$/ }, () => ({ path: resolve(reactDir, 'jsx-dev-runtime.js') }));
      buildPlugin.onResolve({ filter: /^react-dom$/ }, () => ({ path: resolve(reactDomDir, 'index.js') }));
      buildPlugin.onResolve({ filter: /^react-dom\/client$/ }, () => ({ path: resolve(reactDomDir, 'client.js') }));
      buildPlugin.onResolve({ filter: /^dsh-ui-kit$/ }, () => ({ path: dshUiKitEntry }));
      if (dshPrimitivesEntry) {
        buildPlugin.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives$/ }, () => ({
          path: dshPrimitivesEntry,
        }));
      }
    },
  };
}

function buildWorkflowHostBundle(tempRoot) {
  const hostBundlePath = join(tempRoot, 'workflow-host.mjs');
  buildSync({
    stdin: {
      contents: [
        "export { mountWorkflowHost } from './index.ts';",
        "export { compactManifestForExecution } from '../shared/publish/publishSnapshot.ts';",
      ].join('\n'),
      resolveDir: SRC_WORKFLOW_DIR,
      sourcefile: 'qa-workflow-host-entry.ts',
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: hostBundlePath,
  });
  return import(pathToFileURL(hostBundlePath).href);
}

async function buildBrowserQaBundle() {
  const entrySource = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { ICON_SYMBOLS, __$dsh_client_module_manifest as uiPrimitivesManifest } from '@deepseek-ai/dsh-client-ui-primitives';
import { ExploreTemplatesSection } from './plugins/omnimux-inspiration/src/explore/templates/ExploreTemplatesSection.jsx';
import { installGuideStyles } from './plugins/omnimux/src/client/session-guide/styles.js';
import { FEATURED_APPS_LIST } from './plugins/omnimux/src/templates/featured-apps-data.js';
import { ProjectLibraryPage } from './plugins/omnimux-workflow/src/client/projects/ProjectLibraryPage.jsx';
import { AppTab } from './plugins/omnimux-workflow/src/client/projects/AppTab.jsx';
import { createProjectForkFromManifest, APP_MANIFESTS_STORAGE_KEY } from './plugins/omnimux-workflow/src/client/projects/appLibrary.js';
import { injectWorkflowStyles } from './plugins/omnimux-workflow/src/client/styles.js';
import { zh as workflowZh } from './plugins/omnimux-workflow/src/client/locales.js';

function ensurePrimitivesStyles() {
  if (document.getElementById('qa-dsh-primitives-css')) return;
  const sheets = uiPrimitivesManifest?.meta?.()?.stylesheets || {};
  const cssText = Object.values(sheets)
    .map((entry) => (typeof entry?.text === 'function' ? entry.text({}) : ''))
    .filter(Boolean)
    .join('\\n');
  if (!cssText) return;
  const style = document.createElement('style');
  style.id = 'qa-dsh-primitives-css';
  style.textContent = cssText;
  document.head.appendChild(style);
}

function ensureIconSprite() {
  if (document.getElementById('qa-dsw-icon-sprite')) return;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.id = 'qa-dsw-icon-sprite';
  svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  svg.setAttribute('style', 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none;');
  svg.setAttribute('aria-hidden', 'true');
  const parser = new DOMParser();
  for (const [id, rawSvg] of Object.entries(ICON_SYMBOLS || {})) {
    const doc = parser.parseFromString(String(rawSvg || ''), 'image/svg+xml');
    const parsedSvg = doc.documentElement;
    if (!parsedSvg || parsedSvg.tagName.toLowerCase() !== 'svg') continue;
    const sym = document.createElementNS('http://www.w3.org/2000/svg', 'symbol');
    sym.setAttribute('id', id);
    const viewBox = parsedSvg.getAttribute('viewBox') || '0 0 16 16';
    sym.setAttribute('viewBox', viewBox);
    if (parsedSvg.getAttribute('fill') != null) sym.setAttribute('fill', parsedSvg.getAttribute('fill'));
    if (parsedSvg.getAttribute('stroke') != null) sym.setAttribute('stroke', parsedSvg.getAttribute('stroke'));
    if (parsedSvg.getAttribute('stroke-width') != null) sym.setAttribute('stroke-width', parsedSvg.getAttribute('stroke-width'));
    if (parsedSvg.getAttribute('stroke-linecap') != null) sym.setAttribute('stroke-linecap', parsedSvg.getAttribute('stroke-linecap'));
    if (parsedSvg.getAttribute('stroke-linejoin') != null) sym.setAttribute('stroke-linejoin', parsedSvg.getAttribute('stroke-linejoin'));
    for (const child of [...parsedSvg.childNodes]) {
      sym.appendChild(document.importNode(child, true));
    }
    svg.appendChild(sym);
  }
  document.body.prepend(svg);
}

ensurePrimitivesStyles();
injectWorkflowStyles();
installGuideStyles(document);
ensureIconSprite();

const openedWorkbenchTabs = [];
const openedSidebarTabs = [];

const sidebarBridge = {
  openedTabs: openedSidebarTabs,
  getTab: (id) => ({ id }),
  getSnapshot: () => ({
    sessionId: 'qa-sess-1',
    state: { splits: { kind: 'leaf', tabs: [] }, bottomSplits: { kind: 'leaf', tabs: [] } },
    prefs: {},
  }),
  openTab: (seed, scope) => {
    openedSidebarTabs.push({ seed, scope });
    return seed?.id || 'qa-tab-id';
  },
  updateTab: () => {},
  closeTab: () => {},
};

window.__omnimuxBetterSidebar = sidebarBridge;
window.__omnimuxWorkbench = {
  open: async (opts) => {
    openedWorkbenchTabs.push(opts);
    return true;
  },
  closePanel: () => {},
  isOpen: () => true,
  isActive: () => false,
  attachStore: () => {},
  detachStore: () => {},
};

const tWorkflow = (key) => workflowZh[key] || key;
const tExplore = (_key, fallback) => fallback || '';

let currentRoot = null;
const rootContainer = document.getElementById('root');

function remount(element) {
  if (currentRoot) {
    currentRoot.unmount();
    currentRoot = null;
  }
  currentRoot = createRoot(rootContainer);
  currentRoot.render(element);
}

window.__builtinAppsQa = {
  APP_MANIFESTS_STORAGE_KEY,
  FEATURED_APPS_LIST,
  getOpenedWorkbenchTabs: () => [...openedWorkbenchTabs],
  clearOpenedWorkbenchTabs: () => { openedWorkbenchTabs.length = 0; },
  mountExplore: () => {
    remount(
      React.createElement(
        'div',
        { 'data-omnimux-starter-host': '', style: { width: '100%', padding: '24px', boxSizing: 'border-box' } },
        React.createElement(ExploreTemplatesSection, {
          t: tExplore,
          onApplyTemplate: () => {},
          onApplyTrending: () => {},
          onApplySkill: () => {},
          onContentRebuild: () => {},
        }),
      ),
    );
  },
  mountAppTab: (appId, manifest, renderKey = 'default') => {
    remount(
      React.createElement(
        'div',
        { key: appId + ':' + renderKey, style: { width: '100%', minHeight: '780px', display: 'flex', flexDirection: 'column' } },
        React.createElement(AppTab, {
          ctx: { t: tWorkflow, betterSidebar: sidebarBridge },
          t: tWorkflow,
          store: null,
          scope: { sessionId: 'qa-sess-1' },
          tab: { id: 'qa-tab-' + appId, meta: { appId }, extra: { manifest, appId } },
          visible: true,
          expanded: [],
          revealed: [],
        }),
      ),
    );
  },
  mountLibrary: () => {
    remount(
      React.createElement(
        'div',
        { style: { width: '100%', minHeight: '780px', padding: '24px', boxSizing: 'border-box' } },
        React.createElement(ProjectLibraryPage, {
          t: tWorkflow,
          stage: { set() {} },
          store: null,
          visible: true,
          sessions: {
            create: async () => 'qa-sess-1',
            open() {},
            list: {
              getSnapshot: () => ({ current: 'qa-sess-1', byId: {}, archivedSessionIds: [] }),
              subscribe: () => () => {},
            },
          },
          workspaces: {
            create: async ({ path }) => ({ workspaceId: 'ws_' + String(path || 'qa').split('/').pop() }),
            list: {
              getSnapshot: () => ({ items: [] }),
              subscribe: () => () => {},
            },
          },
          layout: { closeDetails() {} },
          betterSidebar: sidebarBridge,
        }),
      ),
    );
  },
  forkManifest: (manifest) => createProjectForkFromManifest(manifest),
  setTheme: (theme) => {
    const isDark = theme === 'dark';
    document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
    if (isDark) {
      document.body.setAttribute('data-ds-dark-theme', 'true');
    } else {
      document.body.removeAttribute('data-ds-dark-theme');
    }
  },
  setReactTextareaValue: (el, nextValue) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(el, nextValue);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  },
};
`;

  const result = await build({
    stdin: {
      contents: entrySource,
      resolveDir: PLUGINS_ROOT,
      sourcefile: 'qa-browser-entry.jsx',
    },
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    loader: {
      '.woff': 'empty',
      '.woff2': 'empty',
      '.ttf': 'empty',
      '.eot': 'empty',
      '.css': 'empty',
      '.svg': 'text',
    },
    nodePaths: [
      resolve(REPO_ROOT, 'node_modules/.pnpm/node_modules'),
      resolve(REPO_ROOT, 'node_modules'),
      resolve(PLUGINS_ROOT, 'node_modules'),
      resolve(PLUGINS_ROOT, 'packages/dsh-ui-kit/node_modules'),
      resolve(PLUGINS_ROOT, 'plugins/omnimux-workflow/node_modules'),
      resolve(PLUGINS_ROOT, 'plugins/omnimux-inspiration/node_modules'),
      resolve(PLUGINS_ROOT, 'plugins/omnimux/node_modules'),
    ],
    plugins: [createSingleReactPlugin()],
  });
  return result.outputFiles[0].text;
}

function renderShellHtml(themeCss) {
  return `<!doctype html>
<html lang="zh" data-theme="dark" data-platform="darwin">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>OmniMux Built-in AI Apps E2E</title>
  <style id="qa-dsh-theme-css">${themeCss.replace(/<\/style/gi, '<\\/style')}</style>
  <style id="qa-shell-layout-css">
    html, body {
      margin: 0;
      padding: 0;
      min-height: 100%;
      background-color: var(--dsw-alias-bg-base);
      color: var(--dsw-alias-label-primary);
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
    }
    #root {
      min-height: 100vh;
      width: 100%;
    }
  </style>
</head>
<body data-ds-dark-theme="true">
  <div id="root"></div>
  <script src="/qa-bundle.js"></script>
</body>
</html>`;
}

async function connectCdpSocket(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolveOpen, rejectOpen) => {
    ws.addEventListener('open', resolveOpen, { once: true });
    ws.addEventListener('error', (err) => rejectOpen(new Error(`CDP WebSocket error: ${err?.message || String(err)}`)), { once: true });
  });

  let seq = 0;
  const pending = new Map();
  const listeners = new Map();

  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(String(event.data));
    if (msg.id) {
      const waiter = pending.get(msg.id);
      if (waiter) {
        pending.delete(msg.id);
        if (msg.error) {
          waiter.reject(new Error(`CDP ${waiter.method}: ${msg.error.message}`));
        } else {
          waiter.resolve(msg.result);
        }
      }
      return;
    }
    if (msg.method) {
      const handlers = listeners.get(msg.method);
      if (handlers) {
        for (const fn of handlers) {
          fn(msg.params || {});
        }
      }
    }
  });

  ws.addEventListener('close', () => {
    for (const [, waiter] of pending) {
      waiter.reject(new Error('CDP connection closed unexpectedly'));
    }
    pending.clear();
  });

  return {
    send(method, params = {}, callTimeoutMs = 15_000) {
      const id = ++seq;
      return new Promise((resolveSend, rejectSend) => {
        const timer = setTimeout(() => {
          if (pending.has(id)) {
            pending.delete(id);
            rejectSend(new Error(`CDP ${method} timed out after ${callTimeoutMs}ms`));
          }
        }, callTimeoutMs);
        pending.set(id, {
          method,
          resolve: (val) => { clearTimeout(timer); resolveSend(val); },
          reject: (err) => { clearTimeout(timer); rejectSend(err); },
        });
        ws.send(JSON.stringify({ id, method, params }));
      });
    },
    on(eventName, handler) {
      if (!listeners.has(eventName)) listeners.set(eventName, new Set());
      listeners.get(eventName).add(handler);
      return () => listeners.get(eventName)?.delete(handler);
    },
    async evaluate(expression) {
      const res = await this.send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (res?.exceptionDetails) {
        const desc = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Evaluation failed';
        throw new Error(`Browser evaluate failed: ${desc}`);
      }
      return res?.result?.value;
    },
    async waitFor(predicateExpr, timeoutMs = 15_000, intervalMs = 100) {
      const deadline = Date.now() + timeoutMs;
      let lastErr = null;
      while (Date.now() < deadline) {
        try {
          const val = await this.evaluate(predicateExpr);
          if (val) return val;
        } catch (err) {
          lastErr = err;
        }
        await new Promise((r) => setTimeout(r, intervalMs));
      }
      throw new Error(
        `Timed out after ${timeoutMs}ms waiting for condition (${predicateExpr.slice(0, 100)})${lastErr ? `: ${lastErr.message}` : ''}`,
      );
    },
    async setViewport(width, height) {
      await this.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 2,
        mobile: width <= 820,
      });
      await new Promise((r) => setTimeout(r, 120));
    },
    async capturePng(outputPath) {
      const res = await this.send('Page.captureScreenshot', { format: 'png' });
      const buf = Buffer.from(res.data, 'base64');
      assertPng(buf);
      writeFileSync(outputPath, buf);
      return outputPath;
    },
    close() {
      try {
        ws.close();
      } catch {
        // Ignore already-closed WebSocket.
      }
    },
  };
}

async function launchHeadlessChrome() {
  const chromePath = findChromePath();
  const profileDir = mkdtempSync(join(tmpdir(), 'omnimux-builtin-apps-chrome-'));
  const chrome = spawn(
    chromePath,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--remote-debugging-port=0',
      `--user-data-dir=${profileDir}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );

  let stderrBuf = '';
  chrome.stderr.on('data', (chunk) => {
    stderrBuf += String(chunk);
  });

  const cdpPort = await new Promise((resolvePort, rejectPort) => {
    const timer = setTimeout(() => {
      rejectPort(new Error(`Timed out waiting for Chrome DevTools listening port. stderr=${stderrBuf.slice(-400)}`));
    }, 10_000);
    chrome.stderr.on('data', () => {
      const match = stderrBuf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (match) {
        clearTimeout(timer);
        resolvePort(Number(match[1]));
      }
    });
    chrome.once('exit', (code) => {
      clearTimeout(timer);
      rejectPort(new Error(`Chrome exited prematurely with code ${code}: ${stderrBuf.slice(-400)}`));
    });
  });

  const targetsResp = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
  const targets = await targetsResp.json();
  const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
  assert.ok(pageTarget?.webSocketDebuggerUrl, 'Headless Chrome must expose a page CDP WebSocket URL');

  return {
    cdpPort,
    wsUrl: pageTarget.webSocketDebuggerUrl,
    async dispose() {
      if (!chrome.killed) {
        chrome.kill('SIGTERM');
        await new Promise((r) => setTimeout(r, 150));
      }
      removeDirWithRetry(profileDir);
    },
  };
}

async function startRealHostHttpServer(tempRoot, hostBundleMod, themeCss, browserBundleJs) {
  const appRoot = join(tempRoot, 'workflow-data');
  const libraryRoot = join(tempRoot, 'library-data');
  const { readBundledSnapshot } = await import(pathToFileURL(BUNDLED_CATALOG_PATH).href);
  const { buildModelCatalog } = await import(pathToFileURL(CATALOG_LIST_PATH).href);
  const catalog = buildModelCatalog({ snapshot: structuredClone(readBundledSnapshot().snapshot), env: {} });

  const routes = [];
  const disposeHost = hostBundleMod.mountWorkflowHost(
    {
      webServer: {
        register(route) {
          routes.push(route);
          return () => {};
        },
      },
      get: (name) => {
        if (name === 'modelCatalog') return { list: () => catalog };
        if (name === 'connection') return { requestRejection: () => undefined };
        return undefined;
      },
    },
    {
      paths: {
        root: appRoot,
        workspacesDir: join(appRoot, 'workspaces'),
        executionsDir: join(appRoot, 'executions'),
        mediaDir: join(appRoot, 'media'),
      },
      libraryRoot,
      gatewayMode: 'mock',
      env: {},
    },
  );
  routes.sort((a, b) => b.path.length - a.path.length);

  const forbiddenRequests = [];
  const shellHtml = renderShellHtml(themeCss);

  const server = createServer((req, res) => {
    const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    if (pathname.includes('/omnimux-apps/')) {
      forbiddenRequests.push({ method: req.method || 'GET', url: req.url || pathname });
      res.writeHead(410, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'gone', message: 'Legacy omnimux-apps endpoints are forbidden' }));
      return;
    }
    if (pathname === '/' || pathname === '/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(shellHtml);
      return;
    }
    if (pathname === '/qa-bundle.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(browserBundleJs);
      return;
    }
    if (pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (pathname === '/omnimux/model-catalog') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(catalog));
      return;
    }
    const route = routes.find((r) => pathname === r.path || pathname.startsWith(`${r.path}/`));
    if (route) {
      void route.handler(req, res, { id: 'qa-browser-peer' });
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'not-found', pathname }));
  });

  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address();
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    catalog,
    forbiddenRequests,
    async close() {
      await new Promise((resolveClose) => server.close(resolveClose));
      disposeHost();
      await new Promise((r) => setTimeout(r, 40));
    },
  };
}

async function runHeadlessDefaultQa({ targetApps, timeoutMs, evidenceDir }) {
  const tempRoot = mkdtempSync(join(tmpdir(), 'omnimux-builtin-apps-qa-host-'));
  let host = null;
  let chrome = null;
  let cdp = null;

  const runtimeErrors = [];
  const localHttpErrors = [];
  const screenshots = {};
  const journeys = {};

  try {
    const hostMod = await buildWorkflowHostBundle(tempRoot);
    const themeCss = loadVendoredThemeCss();
    const browserBundleJs = await buildBrowserQaBundle();
    host = await startRealHostHttpServer(tempRoot, hostMod, themeCss, browserBundleJs);
    chrome = await launchHeadlessChrome();
    cdp = await connectCdpSocket(chrome.wsUrl);

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');

    cdp.on('Runtime.exceptionThrown', (params) => {
      const desc = params?.exceptionDetails?.exception?.description || params?.exceptionDetails?.text || 'Uncaught exception';
      runtimeErrors.push(String(desc));
    });
    cdp.on('Runtime.consoleAPICalled', (params) => {
      if (params?.type === 'error') {
        const msg = (params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        runtimeErrors.push(`console.error: ${msg}`);
      }
    });
    const reqMethodById = new Map();
    cdp.on('Network.requestWillBeSent', (params) => {
      if (params?.requestId && params?.request?.method) {
        reqMethodById.set(params.requestId, String(params.request.method).toUpperCase());
      }
    });
    cdp.on('Network.responseReceived', (params) => {
      const url = String(params?.response?.url || '');
      const status = Number(params?.response?.status || 0);
      const method = reqMethodById.get(params?.requestId) || 'GET';
      if (url.startsWith(host.baseUrl) && status >= 400) {
        const pathname = new URL(url).pathname;
        const isExpectedForkWorkspaceProbe =
          method === 'GET' &&
          status === 404 &&
          /^\/omnimux-workflow\/api\/workspaces\/ws_[a-zA-Z0-9_-]+$/.test(pathname);
        const isOptionalTemplatesProbe =
          method === 'GET' &&
          status === 404 &&
          pathname === '/omnimux/templates/creative';
        if (!isExpectedForkWorkspaceProbe && !isOptionalTemplatesProbe) {
          localHttpErrors.push({ method, url, status });
        }
      }
    });

    await cdp.setViewport(1440, 900);
    await cdp.send('Page.navigate', { url: `${host.baseUrl}/` });
    await cdp.waitFor('Boolean(window.__builtinAppsQa)', 10_000);

    // ── Journey A: ExploreTemplatesSection 7 apps discovery & upgrade-safe cache
    await cdp.evaluate(`(() => {
      window.localStorage.setItem('omnimux_apps_manifests', JSON.stringify({
        'app-creatify-chasing-product': {
          appId: 'app-creatify-chasing-product',
          version: '9.9.9',
          isUserOverridden: true,
          metadata: { name: '用户自研改版应用', category: 'video' }
        }
      }));
      window.__builtinAppsQa.clearOpenedWorkbenchTabs();
      window.__builtinAppsQa.mountExplore();
      return true;
    })()`);

    await cdp.waitFor(`document.querySelectorAll('.omnimux-tpl-card[data-is-app="true"]').length >= 5`, 10_000);
    const featuredMetrics = await cdp.evaluate(`(() => {
      const cards = [...document.querySelectorAll('.omnimux-tpl-card[data-is-app="true"]')];
      return cards.map((el) => {
        const rect = el.getBoundingClientRect();
        return {
          id: el.getAttribute('data-template-id'),
          width: rect.width,
          height: rect.height,
        };
      });
    })()`);
    assert.ok(featuredMetrics.length >= 5, 'Explore featured view must render app cards');
    for (const metric of featuredMetrics) {
      assert.ok(metric.width > 0 && metric.height > 0, `Card ${metric.id} must have non-zero box geometry`);
    }

    screenshots.explore_dark = await cdp.capturePng(join(evidenceDir, '01-explore-featured-dark.png'));

    const allDiscoveredAppIds = new Set(featuredMetrics.map((m) => m.id));
    // Verify industry-packs sub-tab exposes app-creatify-product-spotlight too
    const switchedSubTab = await cdp.evaluate(`(() => {
      const btn = document.querySelector('[data-sub-category="industry-packs"]');
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    assert.equal(switchedSubTab, true, 'industry-packs sub-category tab must exist on featured tab');
    await cdp.waitFor(`Boolean(document.querySelector('.omnimux-tpl-card[data-template-id="app-creatify-product-spotlight"]'))`, 5000);
    allDiscoveredAppIds.add('app-creatify-product-spotlight');

    // Also inspect hook-intro / ugc-review / cinematic-vfx / fashion-try-on / durability-test / apps-software
    await cdp.evaluate(`(() => {
      const btn = document.querySelector('[data-sub-category="all"]');
      btn?.click();
      return true;
    })()`);
    await cdp.waitFor(`document.querySelectorAll('.omnimux-tpl-card[data-is-app="true"]').length >= 5`, 5000);
    const shelfAppIds = await cdp.evaluate(`[...document.querySelectorAll('.omnimux-tpl-card[data-is-app="true"]')].map(el => el.getAttribute('data-template-id'))`);
    for (const id of shelfAppIds) allDiscoveredAppIds.add(id);

    // Click launch button sequentially on first featured app & on overridden chasing-product card
    await cdp.evaluate(`(() => {
      const demoCard = document.querySelector('.omnimux-tpl-card[data-template-id="app-creatify-app-demo"]');
      const actionBtn = demoCard?.querySelector('button.omnimux-trending-recreate-btn');
      if (!actionBtn) throw new Error('Missing recreate/open button on app-creatify-app-demo card');
      actionBtn.click();
      return true;
    })()`);
    await cdp.waitFor(`window.__builtinAppsQa.getOpenedWorkbenchTabs().length >= 1`, 5000);
    await cdp.evaluate(`(() => {
      const customCard = document.querySelector('.omnimux-tpl-card[data-template-id="app-creatify-chasing-product"]');
      const customBtn = customCard?.querySelector('button.omnimux-trending-recreate-btn');
      if (!customBtn) throw new Error('Missing recreate/open button on app-creatify-chasing-product card');
      customBtn.click();
      return true;
    })()`);
    await cdp.waitFor(`window.__builtinAppsQa.getOpenedWorkbenchTabs().length >= 2`, 5000);
    const afterExploreStorage = await cdp.evaluate(`JSON.parse(window.localStorage.getItem('omnimux_apps_manifests') || '{}')`);
    assert.ok(afterExploreStorage['app-creatify-app-demo'], 'Launching official app must cache manifest into localStorage');
    assert.equal(
      afterExploreStorage['app-creatify-chasing-product']?.isUserOverridden,
      true,
      'Launching built-in app must preserve existing isUserOverridden entry without overwrite',
    );
    assert.equal(afterExploreStorage['app-creatify-chasing-product']?.metadata?.name, '用户自研改版应用');

    journeys.journeyA_exploreDiscovery = {
      passed: true,
      discoveredFeaturedIds: [...allDiscoveredAppIds],
      overriddenPreserved: true,
    };

    // ── Journey B: All selected built-in apps full AppTab interaction + real Host HTTP generation
    const appExecutionResults = [];
    for (let idx = 0; idx < targetApps.length; idx += 1) {
      const card = targetApps[idx];
      await cdp.evaluate(`(() => {
        window.__builtinAppsQa.mountAppTab(${JSON.stringify(card.appId)}, ${JSON.stringify(card.manifest)}, ${JSON.stringify(`run-${idx}`)});
        return true;
      })()`);

      await cdp.waitFor(
        `Boolean(document.querySelector('.omx-apptab-title')) && Boolean(document.querySelector('.omx-apptab-cta-btn'))`,
        8000,
      );

      // Verify title, built-in badge, absence of user-only restore button, and interact with controls
      const initialCheck = await cdp.evaluate(`(() => {
        const title = document.querySelector('.omx-apptab-title')?.textContent?.trim() || '';
        const badge = document.querySelector('.omx-apptab-badge')?.textContent?.trim() || '';
        const desc = document.querySelector('.omx-apptab-desc')?.textContent?.trim() || '';
        const restoreBtn = document.querySelector('.omx-apptab-restore-btn');
        const ratios = [...document.querySelectorAll('.omx-apptab-ratio-card')];
        const ratio169 = ratios.find((btn) => btn.textContent?.includes('16:9'));
        if (ratio169) ratio169.click();
        const textarea = document.querySelector('.omx-apptab-textarea');
        if (textarea) {
          window.__builtinAppsQa.setReactTextareaValue(textarea, 'Browser E2E verification copywriting for ' + ${JSON.stringify(card.appId)});
        }
        return {
          title,
          badge,
          descLen: desc.length,
          hasRestoreBtn: Boolean(restoreBtn),
          ratioCount: ratios.length,
          clicked169: Boolean(ratio169),
          hasTextarea: Boolean(textarea),
        };
      })()`);

      assert.ok(initialCheck.title.length > 0, `${card.appId} AppTab must render title`);
      assert.ok(initialCheck.badge.length > 0, `${card.appId} AppTab must render category badge`);
      assert.ok(initialCheck.descLen > 0, `${card.appId} AppTab must render description`);
      assert.equal(initialCheck.hasRestoreBtn, false, `${card.appId} non-forked built-in app must not render restore button`);

      await cdp.evaluate(`(() => {
        const cta = document.querySelector('.omx-apptab-cta-btn');
        if (!cta) throw new Error('Missing CTA button');
        cta.click();
        return true;
      })()`);

      await cdp.waitFor(
        `(() => {
          const errEl = document.querySelector('.omx-apptab-error-banner, .omx-apptab-task-error');
          if (errEl && errEl.textContent?.trim()) {
            throw new Error('AppTab surfaced execution error: ' + errEl.textContent.trim());
          }
          const media = document.querySelector('.omx-apptab-media-video, .omx-apptab-media-img, .omx-apptab-text-output');
          return Boolean(media);
        })()`,
        timeoutMs,
        150,
      );

      const artifactCheck = await cdp.evaluate(`(async () => {
        const videoEl = document.querySelector('.omx-apptab-media-video');
        const imgEl = document.querySelector('.omx-apptab-media-img');
        const textEl = document.querySelector('.omx-apptab-text-output');
        const src = videoEl?.getAttribute('src') || imgEl?.getAttribute('src') || '';
        if (src) {
          const resp = await fetch(src);
          const buf = await resp.arrayBuffer();
          return { kind: videoEl ? 'video' : 'image', src, status: resp.status, byteLength: buf.byteLength };
        }
        return { kind: 'text', src: '', status: 200, byteLength: (textEl?.textContent || '').trim().length };
      })()`);

      assert.equal(artifactCheck.status, 200, `${card.appId} rendered artifact URL must return HTTP 200`);
      assert.ok(artifactCheck.byteLength > 0, `${card.appId} rendered artifact bytes/text must be non-empty`);

      if (idx === 0) {
        screenshots.apptab_completed_dark = await cdp.capturePng(join(evidenceDir, '02-apptab-completed-dark.png'));
        await cdp.evaluate(`window.__builtinAppsQa.setTheme('light')`);
        await new Promise((r) => setTimeout(r, 80));
        screenshots.apptab_completed_light = await cdp.capturePng(join(evidenceDir, '03-apptab-completed-light.png'));

        // Narrow viewport responsiveness check (768x900)
        await cdp.setViewport(768, 900);
        const narrowOverflow = await cdp.evaluate(`({
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth
        })`);
        assert.ok(
          narrowOverflow.scrollWidth <= narrowOverflow.clientWidth + 1,
          `768px narrow viewport horizontal overflow detected: scrollWidth=${narrowOverflow.scrollWidth} > clientWidth=${narrowOverflow.clientWidth}`,
        );
        screenshots.apptab_narrow_768 = await cdp.capturePng(join(evidenceDir, '04-apptab-narrow-768-light.png'));
        await cdp.evaluate(`window.__builtinAppsQa.setTheme('dark')`);
        await cdp.setViewport(1440, 900);
      }

      appExecutionResults.push({
        appId: card.appId,
        ...initialCheck,
        artifact: artifactCheck,
      });
    }

    // Confirm zero fake project pollution before fork journey
    const projectsBeforeFork = await fetch(`${host.baseUrl}/omnimux-workflow/api/projects`).then((r) => r.json());
    assert.deepEqual(projectsBeforeFork.projects || [], [], 'Built-in app executions must not pollute ProjectStore');

    journeys.journeyB_appExecution = {
      passed: true,
      count: appExecutionResults.length,
      apps: appExecutionResults,
    };

    // ── Journey C: 「编辑应用」 fork creates real project + normalized GroupNode + 3 children on Host
    const forkTargetManifest = targetApps[0].manifest;
    const forkOutcome = await cdp.evaluate(`(async () => {
      return await window.__builtinAppsQa.forkManifest(${JSON.stringify(forkTargetManifest)});
    })()`);
    const forkedProjectId = forkOutcome?.project?.id || forkOutcome?.projectId;
    assert.ok(forkedProjectId, 'Fork flow must return created project.id');
    assert.ok(forkOutcome?.workspaceId, 'Fork flow must return workspaceId');
    assert.ok(forkOutcome?.groupId, 'Fork flow must return created GroupNode id');

    const canvasResp = await fetch(
      `${host.baseUrl}/omnimux-workflow/api/workspaces/${encodeURIComponent(forkOutcome.workspaceId)}`,
    );
    assert.equal(canvasResp.status, 200);
    const canvasData = await canvasResp.json();
    const forkNodes = canvasData?.workspace?.nodes || canvasData?.nodes || [];
    const groupNodes = forkNodes.filter((n) => n.type === 'group' && n.id === forkOutcome.groupId);
    const childNodes = forkNodes.filter((n) => n.parentId === forkOutcome.groupId);
    assert.ok(groupNodes.length >= 1, 'Forked workspace canvas must persist GroupNode');
    assert.equal(childNodes.length, 3, 'Forked GroupNode must contain the 3 normalized child workflow nodes');

    journeys.journeyC_forkEdit = {
      passed: true,
      projectId: forkedProjectId,
      workspaceId: forkOutcome.workspaceId,
      groupId: forkOutcome.groupId,
      childNodeCount: childNodes.length,
    };

    // ── Journey D: ProjectLibraryPage 「AI应用」 Tab, titleActions menu, portal actions, deletion
    await cdp.evaluate(`(() => {
      const seededApps = {};
      for (const item of window.__builtinAppsQa.FEATURED_APPS_LIST.slice(0, 3)) {
        seededApps[item.appId] = item.manifest;
      }
      seededApps['app-qa-custom-deletable'] = {
        appId: 'app-qa-custom-deletable',
        version: '1.0.0',
        createdAt: new Date(Date.now() + 60_000).toISOString(),
        isUserOverridden: true,
        metadata: { name: 'QA 待删自定义应用', category: 'video', author: 'user', description: '用于测试菜单与删除流' },
        workflowBinding: { workspaceId: 'ws_app-qa-custom-deletable', projectId: '', sourceGroupId: '' }
      };
      window.localStorage.setItem('omnimux_apps_manifests', JSON.stringify(seededApps));
      window.__builtinAppsQa.mountLibrary();
      return true;
    })()`);

    await cdp.waitFor(`document.querySelectorAll('.omnimux-workflow-library-filter [role="tab"]').length >= 2`, 8000);
    await cdp.evaluate(`(() => {
      const tabs = [...document.querySelectorAll('.omnimux-workflow-library-filter [role="tab"]')];
      const aiAppsTab = tabs.find((el) => el.textContent?.includes('AI应用'));
      if (!aiAppsTab) throw new Error('Missing AI应用 tab');
      aiAppsTab.click();
      return true;
    })()`);
    await cdp.waitFor(`document.querySelectorAll('.omnimux-workflow-app-card').length >= 4`, 8000);

    const libraryCheck = await cdp.evaluate(`(() => {
      const alertEl = document.querySelector('.omnimux-workflow-library-error');
      const cards = [...document.querySelectorAll('.omnimux-workflow-app-card')];
      const targetCard = cards.find((el) => el.textContent?.includes('QA 待删自定义应用'));
      const moreButtons = [...document.querySelectorAll('.omnimux-workflow-app-card-more')];
      const targetMore = targetCard?.querySelector('.omnimux-workflow-app-card-more');
      const insideTitleActions = Boolean(targetMore && targetMore.closest('.dshUk-MediaCard-titleActions'));
      const targetMedia = targetCard?.querySelector('.dshUk-MediaCard-coverWrapper');
      const moreRect = targetMore?.getBoundingClientRect();
      const mediaRect = targetMedia?.getBoundingClientRect();
      const overlapsMedia = Boolean(
        moreRect && mediaRect &&
        moreRect.top < mediaRect.bottom - 1 &&
        moreRect.bottom > mediaRect.top + 1 &&
        moreRect.left < mediaRect.right - 1 &&
        moreRect.right > mediaRect.left + 1
      );
      if (targetMore) targetMore.click();
      return {
        alertText: alertEl?.textContent?.trim() || '',
        cardCount: cards.length,
        hasTargetCard: Boolean(targetCard),
        hasTargetMore: Boolean(targetMore),
        moreCount: moreButtons.length,
        insideTitleActions,
        overlapsMedia,
      };
    })()`);

    assert.equal(libraryCheck.alertText, '', `ProjectLibraryPage surfaced error banner: ${libraryCheck.alertText}`);
    assert.equal(libraryCheck.hasTargetCard, true, 'Library must render QA 待删自定义应用 card');
    assert.equal(libraryCheck.hasTargetMore, true, 'Target card must render more action button');
    assert.ok(libraryCheck.moreCount >= 1, 'User custom app card must show more action button');
    assert.equal(libraryCheck.insideTitleActions, true, 'More action button must sit inside titleActions slot');
    assert.equal(libraryCheck.overlapsMedia, false, 'More action button must NOT overlay the card media thumbnail');

    await cdp.waitFor(`document.querySelectorAll('[role="menu"] [role="menuitem"]').length >= 2`, 5000);
    await new Promise((r) => setTimeout(r, 180));
    const menuState = await cdp.evaluate(`(() => {
      const menu = document.querySelector('[role="menu"]');
      const rect = menu?.getBoundingClientRect();
      return {
        width: rect?.width || 0,
        height: rect?.height || 0,
        items: [...document.querySelectorAll('[role="menu"] [role="menuitem"]')].map((el) => el.textContent.trim()),
      };
    })()`);
    assert.ok(menuState.width > 40 && menuState.height > 40, `Portal [role="menu"] must have positive bounding box, got ${menuState.width}x${menuState.height}`);
    const menuItemsText = menuState.items;
    assert.ok(menuItemsText.some((txt) => txt.includes('编辑')), 'App card menu must include 编辑');
    assert.ok(menuItemsText.some((txt) => txt.includes('删除')), 'App card menu must include 删除');

    screenshots.library_menu_dark = await cdp.capturePng(join(evidenceDir, '05-library-ai-apps-menu-dark.png'));
    await cdp.evaluate(`window.__builtinAppsQa.setTheme('light')`);
    await new Promise((r) => setTimeout(r, 80));
    screenshots.library_menu_light = await cdp.capturePng(join(evidenceDir, '06-library-ai-apps-menu-light.png'));

    // Execute delete flow through portal menu -> ConfirmModal
    await cdp.evaluate(`(() => {
      const delItem = [...document.querySelectorAll('[role="menu"] [role="menuitem"]')].find((el) => el.textContent.includes('删除'));
      delItem?.click();
      return true;
    })()`);
    await cdp.waitFor(`Boolean(document.querySelector('.dshUk-Dialog-dialog'))`, 5000);
    await cdp.evaluate(`(() => {
      const confirmBtn = [...document.querySelectorAll('.dshUk-Dialog-dialog button')].find((b) => b.textContent.trim() === '删除');
      if (!confirmBtn) throw new Error('Missing confirm 删除 button in Dialog');
      confirmBtn.click();
      return true;
    })()`);
    await cdp.waitFor(`!document.querySelector('.dshUk-Dialog-dialog') && document.querySelectorAll('.omnimux-workflow-app-card').length === 3`, 5000);
    const afterDeleteStorage = await cdp.evaluate(`JSON.parse(window.localStorage.getItem('omnimux_apps_manifests') || '{}')`);
    assert.equal(afterDeleteStorage['app-qa-custom-deletable'], undefined, 'Deleted app must be removed from localStorage');

    journeys.journeyD_projectLibrary = {
      passed: true,
      cardCountAfterDelete: 3,
      insideTitleActions: libraryCheck.insideTitleActions,
      overlapsMedia: libraryCheck.overlapsMedia,
      menuItemsText,
    };

    assert.equal(
      host.forbiddenRequests.length,
      0,
      `Forbidden legacy /omnimux-apps/ requests observed: ${JSON.stringify(host.forbiddenRequests)}`,
    );
    assert.equal(runtimeErrors.length, 0, `Browser runtime/console errors observed: ${JSON.stringify(runtimeErrors)}`);
    assert.equal(localHttpErrors.length, 0, `Unexpected HTTP >= 400 responses: ${JSON.stringify(localHttpErrors)}`);

    const report = {
      status: 'PASS',
      mode: 'headless-default',
      evidenceTier: 'tier3_worktree_browser_mock_gateway',
      gatewayMode: 'mock',
      liveModelCalled: false,
      targetApps: targetApps.map((c) => c.appId),
      journeys,
      screenshots,
      forbiddenRequests: host.forbiddenRequests,
      runtimeErrors,
      localHttpErrors,
      timestamp: new Date().toISOString(),
    };
    const reportPath = join(evidenceDir, 'report.json');
    writeFileSync(reportPath, JSON.stringify(report, null, 2));
    return { exitCode: EXIT_PASS, report, reportPath };
  } finally {
    if (cdp) cdp.close();
    if (chrome) await chrome.dispose();
    if (host) await host.close();
    removeDirWithRetry(tempRoot);
  }
}

async function runDevCdpQa({ cdpPort, live, targetApps, timeoutMs, evidenceDir }) {
  const reportBase = {
    mode: live ? 'dev-live' : 'dev-attach',
    evidenceTier: live ? 'tier4_live_gateway_model' : 'tier3_worktree_browser_mock_gateway',
    cdpPort,
    live,
    targetApps: targetApps.map((c) => c.appId),
    timestamp: new Date().toISOString(),
  };

  let targets = null;
  try {
    const resp = await fetch(`http://127.0.0.1:${cdpPort}/json/list`, {
      signal: AbortSignal.timeout(2000),
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} from Dev CDP endpoint`);
    }
    targets = await resp.json();
  } catch (err) {
    const blockedReport = {
      ...reportBase,
      status: 'BLOCKED',
      reason: `OmniMux Dev CDP port ${cdpPort} is unreachable (${err instanceof Error ? err.message : String(err)}). Fail-Closed without mock fallback.`,
    };
    const reportPath = join(evidenceDir, 'report.json');
    writeFileSync(reportPath, JSON.stringify(blockedReport, null, 2));
    return { exitCode: EXIT_BLOCKED, report: blockedReport, reportPath };
  }

  const pageTarget = (Array.isArray(targets) ? targets : []).find(
    (t) => t.type === 'page' && t.webSocketDebuggerUrl && !String(t.url || '').startsWith('devtools://'),
  );
  if (!pageTarget) {
    const blockedReport = {
      ...reportBase,
      status: 'BLOCKED',
      reason: `No active OmniMux Dev renderer page target found on CDP port ${cdpPort}. Fail-Closed without mock fallback.`,
    };
    const reportPath = join(evidenceDir, 'report.json');
    writeFileSync(reportPath, JSON.stringify(blockedReport, null, 2));
    return { exitCode: EXIT_BLOCKED, report: blockedReport, reportPath };
  }

  let cdp = null;
  let originalManifestSnapshot = null;
  let capturedSnapshot = false;
  const runtimeErrors = [];
  const forbiddenRequests = [];

  try {
    cdp = await connectCdpSocket(pageTarget.webSocketDebuggerUrl);
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');

    cdp.on('Runtime.exceptionThrown', (params) => {
      runtimeErrors.push(params?.exceptionDetails?.exception?.description || params?.exceptionDetails?.text || 'exception');
    });
    cdp.on('Runtime.consoleAPICalled', (params) => {
      if (params?.type === 'error') {
        runtimeErrors.push((params.args || []).map((a) => a.value ?? a.description ?? '').join(' '));
      }
    });
    cdp.on('Network.requestWillBeSent', (params) => {
      const reqUrl = String(params?.request?.url || '');
      if (reqUrl.includes('/omnimux-apps/')) {
        forbiddenRequests.push(reqUrl);
      }
    });

    originalManifestSnapshot = await cdp.evaluate(`window.localStorage.getItem('omnimux_apps_manifests')`);
    capturedSnapshot = true;

    const devState = await cdp.evaluate(`({
      url: window.location.href,
      title: document.title,
      hasWorkbench: Boolean(window.__omnimuxWorkbench),
      hasSidebar: Boolean(window.__omnimuxBetterSidebar)
    })`);

    const screenshotPath = await cdp.capturePng(join(evidenceDir, 'dev-attached.png'));
    const liveRuns = [];

    if (live) {
      if (!devState.hasWorkbench) {
        const blockedReport = {
          ...reportBase,
          status: 'BLOCKED',
          devState,
          screenshotPath,
          reason: 'OmniMux Dev window does not expose window.__omnimuxWorkbench; cannot drive live app UI reliably.',
        };
        const reportPath = join(evidenceDir, 'report.json');
        writeFileSync(reportPath, JSON.stringify(blockedReport, null, 2));
        return { exitCode: EXIT_BLOCKED, report: blockedReport, reportPath };
      }

      for (const card of targetApps) {
        await cdp.evaluate(`(async () => {
          const raw = window.localStorage.getItem('omnimux_apps_manifests');
          const parsed = raw ? JSON.parse(raw) : {};
          if (!parsed[${JSON.stringify(card.appId)}] || !parsed[${JSON.stringify(card.appId)}].isUserOverridden) {
            parsed[${JSON.stringify(card.appId)}] = ${JSON.stringify(card.manifest)};
            window.localStorage.setItem('omnimux_apps_manifests', JSON.stringify(parsed));
          }
          await window.__omnimuxWorkbench.open({
            tabId: 'omnimux-workflow:app',
            id: 'app_' + ${JSON.stringify(card.appId)},
            title: ${JSON.stringify(card.titleZh || card.appId)},
            path: 'app://' + ${JSON.stringify(card.appId)},
            meta: { appId: ${JSON.stringify(card.appId)} },
            extra: { manifest: parsed[${JSON.stringify(card.appId)}], appId: ${JSON.stringify(card.appId)} }
          });
          return true;
        })()`);

        await cdp.waitFor(`Boolean(document.querySelector('.omx-apptab-cta-btn'))`, 15_000);
        await cdp.evaluate(`(() => {
          const btn = document.querySelector('.omx-apptab-cta-btn');
          if (!btn || btn.disabled) throw new Error('CTA button not ready');
          btn.click();
          return true;
        })()`);

        const liveOutcome = await cdp.waitFor(
          `(() => {
            const errEl = document.querySelector('.omx-apptab-error-banner, .omx-apptab-task-error');
            if (errEl && errEl.textContent?.trim()) {
              return { status: 'error', error: errEl.textContent.trim() };
            }
            const video = document.querySelector('.omx-apptab-media-video');
            const img = document.querySelector('.omx-apptab-media-img');
            const text = document.querySelector('.omx-apptab-text-output');
            if (video || img || text) {
              return { status: 'completed', src: video?.getAttribute('src') || img?.getAttribute('src') || '' };
            }
            return null;
          })()`,
          timeoutMs,
          1000,
        );

        if (liveOutcome.status !== 'completed') {
          const msg = String(liveOutcome.error || 'Unknown live error');
          const looksUnconfigured = /401|403|key|token|auth|quota|余额|登录|未配置/i.test(msg);
          const failReport = {
            ...reportBase,
            status: looksUnconfigured ? 'BLOCKED' : 'FAIL',
            devState,
            screenshotPath,
            liveRuns: [...liveRuns, { appId: card.appId, ...liveOutcome }],
            reason: msg,
          };
          const reportPath = join(evidenceDir, 'report.json');
          writeFileSync(reportPath, JSON.stringify(failReport, null, 2));
          return { exitCode: looksUnconfigured ? EXIT_BLOCKED : EXIT_FAIL, report: failReport, reportPath };
        }
        liveRuns.push({ appId: card.appId, ...liveOutcome });
      }
    }

    assert.equal(forbiddenRequests.length, 0, `Dev runtime requested forbidden /omnimux-apps/: ${JSON.stringify(forbiddenRequests)}`);
    assert.equal(runtimeErrors.length, 0, `Dev runtime console/page errors: ${JSON.stringify(runtimeErrors)}`);

    const report = {
      ...reportBase,
      status: 'PASS',
      devState,
      screenshotPath,
      liveRuns,
      forbiddenRequests,
      runtimeErrors,
    };
    const reportPath = join(evidenceDir, 'report.json');
    writeFileSync(reportPath, JSON.stringify(report, null, 2));
    return { exitCode: EXIT_PASS, report, reportPath };
  } finally {
    if (cdp && capturedSnapshot) {
      try {
        if (originalManifestSnapshot === null) {
          await cdp.evaluate(`window.localStorage.removeItem('omnimux_apps_manifests')`);
        } else {
          await cdp.evaluate(`window.localStorage.setItem('omnimux_apps_manifests', ${JSON.stringify(originalManifestSnapshot)})`);
        }
      } catch {
        // Best-effort restore on closed page target.
      }
    }
    if (cdp) cdp.close();
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      help: { type: 'boolean', default: false },
      dev: { type: 'boolean', default: false },
      live: { type: 'boolean', default: false },
      app: { type: 'string' },
      all: { type: 'boolean', default: false },
      'cdp-port': { type: 'string' },
      'timeout-ms': { type: 'string' },
      'evidence-dir': { type: 'string' },
    },
    strict: true,
  });

  if (values.help) {
    process.stdout.write(USAGE_TEXT);
    return EXIT_PASS;
  }

  const runId = new Date().toISOString().replace(/[:.]/g, '-');
  const evidenceDir = values['evidence-dir']
    ? resolve(values['evidence-dir'])
    : resolve(REPO_ROOT, `.workbuddy/evidence/builtin-apps-e2e/${runId}`);
  mkdirSync(evidenceDir, { recursive: true });

  if (values.live && !values.dev) {
    const blockedReport = {
      status: 'BLOCKED',
      mode: 'live-without-dev',
      evidenceTier: 'tier4_live_gateway_model',
      reason: '--live requires --dev (running OmniMux Dev window with configured account/gateway). Fail-Closed without mock fallback.',
      timestamp: new Date().toISOString(),
    };
    const reportPath = join(evidenceDir, 'report.json');
    writeFileSync(reportPath, JSON.stringify(blockedReport, null, 2));
    console.error(`[builtin-apps-qa] BLOCKED: ${blockedReport.reason}`);
    console.error(`[builtin-apps-qa] report: ${reportPath}`);
    return EXIT_BLOCKED;
  }

  const { FEATURED_APPS_LIST } = await import(pathToFileURL(FEATURED_DATA_PATH).href);
  let targetApps = FEATURED_APPS_LIST;

  if (values.app) {
    targetApps = FEATURED_APPS_LIST.filter((c) => c.appId === values.app);
    if (targetApps.length === 0) {
      throw new Error(`Unknown built-in appId: ${values.app}`);
    }
  } else if (values.live && !values.all) {
    targetApps = FEATURED_APPS_LIST.filter((c) => c.appId === 'app-creatify-app-demo');
  }

  const timeoutMs = values['timeout-ms']
    ? Number(values['timeout-ms'])
    : (values.live ? 180_000 : 30_000);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error(`Invalid --timeout-ms value: ${values['timeout-ms']}`);
  }

  const cdpPort = Number(values['cdp-port'] || process.env.OMNIMUX_CDP_PORT || 9229);
  const result = values.dev
    ? await runDevCdpQa({ cdpPort, live: Boolean(values.live), targetApps, timeoutMs, evidenceDir })
    : await runHeadlessDefaultQa({ targetApps, timeoutMs, evidenceDir });

  console.log(JSON.stringify({ status: result.report.status, evidenceTier: result.report.evidenceTier, reportPath: result.reportPath, targetApps: targetApps.map((a) => a.appId) }, null, 2));
  return result.exitCode;
}

const code = await main().catch((error) => {
  console.error(`[builtin-apps-qa] FAILED: ${error instanceof Error ? error.stack || error.message : String(error)}`);
  return EXIT_FAIL;
});
process.exit(code);
