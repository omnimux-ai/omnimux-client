/**
 * @file loader.mjs
 * @description 全局工具动态加载器：从各插件中扫描并收集全量 DSH Agent 工具
 */

import { randomBytes } from 'node:crypto';
import { readdirSync, existsSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createMockToolContext } from './mock-context.mjs';

const DEFAULT_PLUGINS_WORKSPACE = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const ISOLATED_ENV_DELETE = ['OMNIMUX_API_KEY', 'OMNIMUX_TOKEN', 'OMNIMUX_ACCESS_TOKEN'];

const CLIP_PLUGIN = 'omnimux-clip';
const BOTS_PLUGIN = 'omnimux-bots';
const BROWSER_PLUGIN = 'omnimux-browser';
const MIN_BOTS_TOOLS = 33;
const MIN_BROWSER_TOOLS = 27;
export const BOTS_FIXTURE = Object.freeze({
  botId: 'bot_fixture_main',
  sessionId: 'budget-probe',
});
const CLIP_TOOL_NAMES = [
  'clip_list', 'clip_create', 'clip_open', 'clip_get', 'clip_edit',
  'clip_view', 'clip_snapshot', 'clip_diagnostics', 'clip_export',
];
export const CLIP_FIXTURE = Object.freeze({
  projectId: 'clip_fixture_saved',
  title: 'Saved Native Smoke Project',
  trackId: 'fixture-picture',
  clipId: 'fixture-shot',
  mediaId: 'fixture-media',
});

async function mountClipFixture(pluginDir, ctx) {
  const disposers = [];
  const cleanup = () => {
    try {
      for (const dispose of disposers.reverse()) dispose();
    } finally {
      ctx.cleanup();
    }
  };
  try {
    const { apply, createProjectStore, resolveClipPaths } = await import(pathToFileURL(join(pluginDir, 'src/index.js')).href);
    ctx.effect = (factory) => {
      const dispose = factory();
      if (typeof dispose === 'function') disposers.push(dispose);
    };
    // apply resolves its data directory synchronously. Keep the real registration and
    // broker, with no connected window in this offline context.
    const savedHome = process.env.DSH_HOME;
    process.env.DSH_HOME = ctx.workspaceDir;
    try {
      apply(ctx);
    } finally {
      if (savedHome === undefined) delete process.env.DSH_HOME;
      else process.env.DSH_HOME = savedHome;
    }
    const missing = CLIP_TOOL_NAMES.filter((name) => !ctx.tools.has(name));
    if (missing.length) throw new Error(`Clip Host tools missing from registration: ${missing.join(', ')}`);

    const store = createProjectStore({ paths: resolveClipPaths({ homeDir: ctx.workspaceDir }) });
    const { projectId, title, trackId, clipId, mediaId } = CLIP_FIXTURE;
    store.create(projectId, {
      id: projectId, name: title, createdAt: 1, modifiedAt: 1,
      settings: { width: 1280, height: 720, frameRate: 24, sampleRate: 48000, channels: 2 },
      timeline: {
        duration: 2.5, subtitles: [], markers: [],
        tracks: [{ id: trackId, type: 'video', clips: [{ id: clipId, mediaId, startTime: 0.25, duration: 2.25 }] }],
      },
      mediaLibrary: { items: [{ id: mediaId, type: 'video', name: 'Unlinked Fixture Media', metadata: { duration: 3 } }] },
    });
    ctx.tools.get('clip_create')._clipStore = store;
    // The returned handlers still use this directory after discovery completes.
    process.once('exit', cleanup);
  } catch (error) {
    cleanup();
    throw new Error('Could not load the Clip Host with an isolated native project', { cause: error });
  }
}

async function mountBotsFixture(pluginDir, ctx, rootDir) {
  const versionPath = resolve(rootDir, '..', 'dsh-version.json');
  const { dsh } = JSON.parse(readFileSync(versionPath, 'utf-8'));
  ctx.clientModules = {
    graph: () => ({ release: { version: dsh.runtimePackageVersion, commit: dsh.commit.slice(0, 7) } }),
  };
  ctx.reflect = { provide: (name, api) => ctx.provide(name, api) };
  ctx.storageDomain = {
    open: async (spec) => {
      const store = new Map();
      const base = spec?.global ? structuredClone(spec.global.initial) : undefined;
      let globalValue = base ? {
        ...base,
        mainBotIds: [BOTS_FIXTURE.botId],
        bots: {
          [BOTS_FIXTURE.botId]: {
            id: BOTS_FIXTURE.botId,
            name: 'Fixture Main Bot',
            role: 'Coordinator',
            instructions: 'Fixture Bot for isolated tool contract and budget verification.',
            sessionId: BOTS_FIXTURE.sessionId,
            workDir: ctx.workspaceDir,
            segments: [],
            tasks: [],
            createdAt: 1,
          },
        },
      } : undefined;
      return {
        ...(spec?.global === undefined ? {} : {
          global: {
            get: () => globalValue,
            set: async (value) => { globalValue = value; },
          },
        }),
        table: () => ({
          get: (k) => store.get(k),
          set: (k, v) => { store.set(k, v); },
          put: (k, v) => { store.set(k, v); },
          delete: (k) => store.delete(k),
          entries: () => store.entries(),
        }),
        close: async () => {},
      };
    },
  };
  ctx.agents = {
    roots: () => [],
    list: () => [],
    get: () => undefined,
    create: async () => ({ agent: { session: {}, whenIdle: async () => {} } }),
    withoutInitiator: async (fn) => fn?.(),
    events: { on: () => () => {} },
  };
  ctx.sessions = { flush: async () => {}, list: () => [], get: () => undefined };
  ctx.sessionQuery = { list: () => [], get: () => undefined };
  ctx.sessionController = {
    cancel: async () => {},
    resolveAgent: async () => undefined,
    selectModel: async () => {},
    prompt: async () => {},
    rename: async () => {},
    events: { on: () => () => {} },
  };
  ctx.workspaceRegistry = { get: () => undefined, list: () => [], resolveByPath: async () => undefined };
  ctx.llm = { listProviders: () => [], listModels: async () => [] };

  const entryFile = join(pluginDir, 'src/index.js');
  const mod = await import(pathToFileURL(entryFile).href);
  if (typeof mod.apply !== 'function') {
    throw new Error('omnimux-bots entry does not export apply');
  }
  await mod.apply(ctx);
  const tools = ctx.tools.list();
  if (tools.length < MIN_BOTS_TOOLS) {
    throw new Error(`omnimux-bots registered ${tools.length} tools, expected at least ${MIN_BOTS_TOOLS}`);
  }
  for (const tool of tools) {
    tool._securitySessionId = BOTS_FIXTURE.sessionId;
  }
  return { dynamicSuccess: true };
}

async function mountBrowserFixture(pluginDir, ctx) {
  const entryFile = packageEntry(pluginDir);
  if (!entryFile || !existsSync(entryFile)) {
    return {
      dynamicSuccess: false,
      loadError: `入口产物不存在: ${entryFile || join(pluginDir, 'lib/index.js')}`,
    };
  }
  const upgradeRoutes = [];
  const server = createServer();
  server.on('upgrade', (req, socket, head) => {
    for (const route of upgradeRoutes) {
      if (typeof route?.handler === 'function') {
        route.handler(req, socket, head);
        return;
      }
    }
    socket.destroy();
  });
  let ws;
  let closed = false;
  const streamAbort = new AbortController();
  const probeToken = randomBytes(24).toString('hex');
  const closeFixture = () => {
    if (closed) return;
    closed = true;
    streamAbort.abort();
    if (ws && (ws.readyState === globalThis.WebSocket.OPEN || ws.readyState === globalThis.WebSocket.CONNECTING)) {
      ws.close();
    }
    if (server.listening) {
      server.closeAllConnections?.();
      server.close();
    }
  };
  try {
    await new Promise((resolveListen, rejectListen) => {
      server.once('error', rejectListen);
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', rejectListen);
        resolveListen();
      });
    });
    server.unref();
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    ctx.webServer = {
      port,
      register: () => () => {},
      registerUpgrade: (route) => {
        upgradeRoutes.push(route);
        return () => {
          const idx = upgradeRoutes.indexOf(route);
          if (idx >= 0) upgradeRoutes.splice(idx, 1);
        };
      },
    };
    ctx.agents = { get: () => undefined, list: () => [] };
    ctx.provide('systemPrompt', ctx.systemPrompt);
    ctx.provide('typertGateway', {
      wireStream: {
        open: async (_endpoint, _payload, arg3, _arg4, arg5) => {
          const signal = arg5 ?? arg3;
          return {
            async *[Symbol.asyncIterator]() {
              await new Promise((resolveWait) => {
                if (streamAbort.signal.aborted || signal?.aborted) {
                  resolveWait();
                  return;
                }
                const done = () => {
                  streamAbort.signal.removeEventListener('abort', done);
                  signal?.removeEventListener?.('abort', done);
                  resolveWait();
                };
                streamAbort.signal.addEventListener('abort', done, { once: true });
                signal?.addEventListener?.('abort', done, { once: true });
              });
            },
          };
        },
        failure: (err) => ({ code: 'internal', message: String(err), details: {} }),
      },
      invoke: async () => undefined,
    });
    ctx.provide('connection', {
      createSharedFetchHandler: () => ({ fetch: async () => new Response('not found', { status: 404 }) }),
    });

    const mod = await import(pathToFileURL(entryFile).href);
    if (typeof mod.apply !== 'function') {
      throw new Error('omnimux-browser entry does not export apply');
    }
    await mod.apply(ctx, {
      token: probeToken,
      toolTimeoutMs: 500,
      snapshotMaxChars: 32_000,
      maxInteractiveItems: 60,
      sessionWorkspacePath: '',
    });

    if (typeof globalThis.WebSocket !== 'function') {
      throw new Error('globalThis.WebSocket is unavailable in this Node runtime');
    }
    ws = new globalThis.WebSocket(`ws://127.0.0.1:${port}/ext/bridge`);
    await new Promise((resolveReady, rejectReady) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        rejectReady(new Error('omnimux-browser fixture hello.ok timed out'));
      }, 2000);
      timer.unref?.();
      const settle = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(value);
      };
      ws.addEventListener('open', () => {
        ws.send(JSON.stringify({
          t: 'hello',
          token: probeToken,
          caps: {
            textOnly: true,
            snapshotMaxChars: 12_000,
            maxInteractiveItems: 60,
            screenshot: true,
            devTools: true,
          },
        }));
      });
      ws.addEventListener('message', (event) => {
        let msg;
        try {
          msg = JSON.parse(String(event.data));
        } catch (err) {
          settle(rejectReady, new Error(`omnimux-browser fixture received malformed frame: ${String(err?.message || err)}`));
          return;
        }
        if (msg.t === 'hello.ok') {
          settle(resolveReady, msg);
        } else if (msg.t === 'tool.call') {
          ws.send(JSON.stringify({
            t: 'tool.result',
            id: msg.id,
            ok: false,
            error: { code: 'no-controlled-tab', message: 'Offline suite fixture has no controlled browser tab' },
          }));
        } else if (msg.t === 'ping') {
          ws.send(JSON.stringify({ t: 'pong' }));
        }
      });
      ws.addEventListener('close', () => {
        settle(rejectReady, new Error('omnimux-browser fixture WebSocket closed before hello.ok'));
      }, { once: true });
      ws.addEventListener('error', (err) => {
        settle(rejectReady, new Error(String(err?.message || 'omnimux-browser fixture WebSocket error')));
      });
    });

    ctx.effect(() => closeFixture);
    const tools = ctx.tools.list();
    if (tools.length < MIN_BROWSER_TOOLS) {
      throw new Error(`omnimux-browser registered ${tools.length} tools, expected at least ${MIN_BROWSER_TOOLS}`);
    }
    return { dynamicSuccess: true };
  } catch (error) {
    closeFixture();
    throw error;
  }
}

/**
 * 递归扫描并提取静态声明的工具对象（作为动态加载的保底与补充）
 */
function extractStaticTools(pluginDir) {
  const srcDir = join(pluginDir, 'src');
  if (!existsSync(srcDir)) return [];

  const tools = [];

  function walk(dir) {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const e of entries) {
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        if (['node_modules', 'client', '__tests__', 'dist'].includes(e.name)) continue;
        walk(full);
      } else if (e.name.endsWith('.js') && !e.name.includes('.test.') && !e.name.includes('.spec.')) {
        const code = readFileSync(full, 'utf-8');
        // 匹配 name: 'xxx', description: '...', parameters: {...}
        const toolRegex = /name:\s*['"`]([a-z0-9_]+)['"`][\s\S]*?description:\s*['"`]([\s\S]*?)['"`][\s\S]*?parameters:\s*(\{[\s\S]*?\n\s*\})/g;
        let m;
        while ((m = toolRegex.exec(code)) !== null) {
          const name = m[1];
          const description = m[2];
          tools.push({
            name,
            description,
            parameters: { type: 'object', properties: {} },
            output: {
              schema: { type: 'object' },
              render: () => ({ kind: 'text', content: 'ok' }),
            },
            execute: async () => ({ ok: true }),
            _source: 'static',
            _file: full,
          });
        }
      }
    }
  }

  walk(srcDir);
  return tools;
}

/**
 * 动态挂载单个插件到指定隔离测试上下文（供回归测试复用，避免测试文件直接导入插件 apply 入口）。
 * @param {string} pluginName
 * @param {{ rootDir?: string, config?: object, ctx?: object }} [options]
 */
export async function mountPluginSurface(pluginName, {
  rootDir = DEFAULT_PLUGINS_WORKSPACE,
  config = { catalog: { remote: false }, apps: { remote: false }, tool: true },
  ctx,
} = {}) {
  if (
    typeof pluginName !== 'string'
    || pluginName === '.'
    || pluginName === '..'
    || !/^[a-z0-9][a-z0-9._-]*$/i.test(pluginName)
  ) {
    throw new Error(`Invalid plugin name: ${String(pluginName)}`);
  }
  const pluginsRoot = resolve(rootDir, 'plugins');
  const pluginDir = resolve(pluginsRoot, pluginName);
  if (!pluginDir.startsWith(`${pluginsRoot}/`)) {
    throw new Error(`Plugin path escapes workspace: ${pluginName}`);
  }
  const ownsCtx = ctx === undefined;
  const activeCtx = ownsCtx ? createMockToolContext() : ctx;
  try {
    const pkgEntry = packageEntry(pluginDir);
    const candidates = [...new Set([
      pkgEntry,
      join(pluginDir, 'src/index.js'),
      join(pluginDir, 'src/tools.js'),
    ].filter(Boolean))];
    for (const entryFile of candidates) {
      const resolvedEntry = resolve(entryFile);
      if (!resolvedEntry.startsWith(`${pluginDir}/`)) {
        throw new Error(`Plugin entry escapes plugin directory: ${pluginName}`);
      }
      if (!existsSync(resolvedEntry)) continue;
      const mod = await import(pathToFileURL(resolvedEntry).href);
      if (typeof mod.apply === 'function') {
        await mod.apply(activeCtx, config);
        return { ctx: activeCtx, tools: activeCtx.tools };
      }
    }
    throw new Error(`Plugin "${pluginName}" has no mountable apply() entry`);
  } catch (error) {
    if (ownsCtx) activeCtx.cleanup();
    throw error;
  }
}

/**
 * 动态装配并加载工作区内全部插件导出的工具列表
 * @param {string} rootDir plugins 工作区根目录
 * @returns {Promise<Map<string, object>>} toolName -> ToolObject
 */
export async function loadAllPluginTools(rootDir = DEFAULT_PLUGINS_WORKSPACE) {
  const { tools } = await loadAllPluginSurfaces(rootDir);
  return tools;
}

/**
 * 一次装配同时收集工具与系统提示词贡献（第 1–5 层共用）
 * @param {string} rootDir plugins 工作区根目录
 * @returns {Promise<{ tools: Map<string, object>, prompts: Array<object>, plugins: Array<{ name: string, dynamic: boolean, loadError?: string }>, cleanup: () => void }>}
 */
export async function loadAllPluginSurfaces(rootDir = DEFAULT_PLUGINS_WORKSPACE) {
  const pluginsDir = join(rootDir, 'plugins');
  const allTools = new Map();
  const prompts = [];
  const plugins = [];
  const activeContexts = [];
  const isolatedHome = mkdtempSync(join(tmpdir(), 'dsh-tools-suite-home-'));
  let cleanedUp = false;

  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    process.removeListener('exit', cleanup);
    for (const ctx of activeContexts.splice(0).reverse()) {
      ctx.cleanup();
    }
    try {
      rmSync(isolatedHome, { recursive: true, force: true });
    } catch {
      // ignore
    }
  };
  process.once('exit', cleanup);

  if (!existsSync(pluginsDir)) return { tools: allTools, prompts, plugins, cleanup };

  const pluginFolders = readdirSync(pluginsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.') && existsSync(join(pluginsDir, d.name, 'package.json')))
    .map((d) => d.name)
    .sort();

  const savedEnv = {
    HOME: process.env.HOME,
    DSH_HOME: process.env.DSH_HOME,
    OMNIMUX_INSPIRATION_SOCIAL_FALLBACK: process.env.OMNIMUX_INSPIRATION_SOCIAL_FALLBACK,
    ...Object.fromEntries(ISOLATED_ENV_DELETE.map((k) => [k, process.env[k]])),
  };

  process.env.HOME = isolatedHome;
  process.env.DSH_HOME = join(isolatedHome, '.dsh');
  process.env.OMNIMUX_INSPIRATION_SOCIAL_FALLBACK = 'off';
  for (const key of ISOLATED_ENV_DELETE) delete process.env[key];

  try {
    for (const pluginName of pluginFolders) {
      const pluginDir = join(pluginsDir, pluginName);
      const mockCtx = createMockToolContext();
      const isClip = pluginName === CLIP_PLUGIN;
      let dynamicSuccess = false;
      let loadError;

      if (isClip) {
        await mountClipFixture(pluginDir, mockCtx);
        dynamicSuccess = true;
      } else if (pluginName === BOTS_PLUGIN) {
        try {
          const mounted = await mountBotsFixture(pluginDir, mockCtx, rootDir);
          dynamicSuccess = mounted.dynamicSuccess;
          loadError = mounted.loadError;
        } catch (err) {
          loadError = String(err?.message || err).split('\n')[0].slice(0, 160);
        }
      } else if (pluginName === BROWSER_PLUGIN) {
        try {
          const mounted = await mountBrowserFixture(pluginDir, mockCtx);
          dynamicSuccess = mounted.dynamicSuccess;
          loadError = mounted.loadError;
        } catch (err) {
          loadError = String(err?.message || err).split('\n')[0].slice(0, 160);
        }
      } else {
        const pkgEntry = packageEntry(pluginDir);
        const candidates = [...new Set([
          pkgEntry,
          join(pluginDir, 'src/index.js'),
          join(pluginDir, 'src/tools.js'),
        ].filter(Boolean))];

        if (candidates.length === 0) {
          loadError = 'package.json 未声明入口';
        } else if (pkgEntry && !existsSync(pkgEntry) && candidates.every((entry) => !existsSync(entry))) {
          loadError = `入口产物不存在: ${pkgEntry}`;
        }

        for (const entryFile of candidates) {
          if (!existsSync(entryFile)) continue;
          try {
            const mod = await import(pathToFileURL(entryFile).href);
            if (typeof mod.apply === 'function') {
              const pluginConfig = pluginName === 'omnimux-market'
                ? {
                    apiBase: 'http://127.0.0.1:1',
                    webBase: 'http://127.0.0.1:1',
                    aggregateChannels: ['custom', 'workbuddy'],
                    timeoutMs: 1000,
                  }
                : { catalog: { remote: false }, apps: { remote: false }, tool: true };
              await mod.apply(mockCtx, pluginConfig);
              dynamicSuccess = true;
              loadError = undefined;
              break;
            }
          } catch (err) {
            loadError = String(err?.message || err).split('\n')[0].slice(0, 160);
          }
        }
        if (!dynamicSuccess && !loadError) {
          loadError = '入口未导出 apply';
        }
      }

      if (dynamicSuccess) {
        for (const tool of mockCtx.tools.list()) {
          tool._plugin = pluginName;
          tool._source = 'dynamic';
          allTools.set(tool.name, tool);
        }
        for (const contribution of mockCtx.promptContributions) {
          prompts.push({ ...contribution, plugin: pluginName, _ctx: mockCtx });
        }
        activeContexts.push(mockCtx);
      } else {
        // 动态加载失败时仅对非 Clip 插件转入静态扫描兜底，不伪造动态工具
        if (!isClip) {
          for (const st of extractStaticTools(pluginDir)) {
            if (!allTools.has(st.name)) {
              st._plugin = pluginName;
              allTools.set(st.name, st);
            }
          }
        }
        mockCtx.cleanup();
      }

      plugins.push({
        name: pluginName,
        dynamic: dynamicSuccess,
        ...(loadError ? { loadError } : {}),
      });
    }
  } finally {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }

  return { tools: allTools, prompts, plugins, cleanup };
}

function packageEntry(pluginDir) {
  const pkgPath = join(pluginDir, 'package.json');
  if (!existsSync(pkgPath)) return null;
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'));
  const root = pkg.exports?.['.'];
  const rel = typeof root === 'string' ? root : root?.default || root?.import || pkg.main;
  return rel ? join(pluginDir, rel) : null;
}

/**
 * 第 5 层专用装配：直接复用 loadAllPluginSurfaces 的真实动态装配结果。
 * @param {string} rootDir plugins 工作区根目录
 * @param {Awaited<ReturnType<typeof loadAllPluginSurfaces>>} [loaded] 已装配结果，传入可避免重复装载
 */
export async function loadBudgetSurfaces(rootDir = DEFAULT_PLUGINS_WORKSPACE, loaded) {
  const base = loaded ?? (await loadAllPluginSurfaces(rootDir));
  return {
    tools: new Map(base.tools),
    prompts: [...base.prompts],
    plugins: [...base.plugins],
  };
}
