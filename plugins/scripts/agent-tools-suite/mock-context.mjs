/**
 * @file mock-context.mjs
 * @description 构造符合 DSH 规范的隔离测试上下文 (Mock ToolRunContext / Plugin Context)
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const TOOL_SOURCE_DEFINITIONS = Symbol.for('omnimux.toolSource.definitions');

/**
 * 创建隔离的测试上下文
 * @param {object} [options]
 * @param {boolean} [options.isReadOnly=false] 是否为只读沙箱模式
 * @param {string} [options.sessionId='test-session-mock'] 会话 ID
 * @returns {object}
 */
export function createMockToolContext(options = {}) {
  const isReadOnly = options.isReadOnly ?? false;
  const sessionId = options.sessionId ?? `session-${Date.now()}`;
  const tempDir = mkdtempSync(join(tmpdir(), 'dsh-tool-test-'));

  const logs = [];
  const registeredTools = new Map();
  const includedSources = new Set();
  const providedServices = new Map();
  const eventListeners = new Map();
  const disposers = [];
  // 插件注册的系统提示词贡献（section 与 context），供第 5 层上下文预算度量
  const promptContributions = [];

  const collectTools = () => {
    const merged = new Map(registeredTools);
    for (const source of includedSources) {
      const definitions = source?.[TOOL_SOURCE_DEFINITIONS];
      if (!Array.isArray(definitions)) continue;
      for (const tool of definitions) {
        if (tool && typeof tool.name === 'string' && !merged.has(tool.name)) {
          merged.set(tool.name, tool);
        }
      }
    }
    return merged;
  };

  const recordPrompt = (kind) => (contribution) => {
    if (contribution && typeof contribution.name === 'string') {
      promptContributions.push({ kind, ...contribution });
    }
    return () => {};
  };

  const ctx = {
    sessionId,
    workspaceDir: tempDir,
    isReadOnly,
    logs,
    promptContributions,
    tools: {
      register(tool) {
        if (!tool || !tool.name) return;
        registeredTools.set(tool.name, tool);
        return () => registeredTools.delete(tool.name);
      },
      include(source) {
        if (!source || typeof source !== 'object') {
          throw new TypeError('tools.include requires a tool source object');
        }
        includedSources.add(source);
        return () => {
          includedSources.delete(source);
        };
      },
      get(name) {
        return collectTools().get(name);
      },
      has(name) {
        return collectTools().has(name);
      },
      list() {
        return [...collectTools().values()];
      },
      getAll() {
        return [...collectTools().values()];
      },
    },
    systemPrompt: {
      section: recordPrompt('section'),
      context: recordPrompt('context'),
    },
    fs: {
      resolve: async (requestedPath) => ({ displayPath: String(requestedPath || '') }),
      stat: async () => undefined,
    },
    provide(name, api) {
      if (typeof name === 'string') providedServices.set(name, api);
      return () => providedServices.delete(name);
    },
    inject(deps, callback) {
      const wanted = Array.isArray(deps) ? deps : [];
      if (typeof callback === 'function' && wanted.every((dep) => dep === 'systemPrompt' || dep === 'tools' || dep === 'fs')) {
        callback(ctx);
      }
      return () => {};
    },
    effect(fn) {
      if (typeof fn !== 'function') return () => {};
      const dispose = fn();
      if (typeof dispose === 'function') {
        disposers.push(dispose);
        return dispose;
      }
      return () => {};
    },
    on(event, fn) {
      if (typeof event !== 'string' || typeof fn !== 'function') return () => {};
      let listeners = eventListeners.get(event);
      if (!listeners) {
        listeners = new Set();
        eventListeners.set(event, listeners);
      }
      listeners.add(fn);
      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        listeners.delete(fn);
        if (listeners.size === 0 && eventListeners.get(event) === listeners) {
          eventListeners.delete(event);
        }
      };
    },
    get(name) {
      return typeof name === 'string' ? providedServices.get(name) : undefined;
    },
    emit(event, ...args) {
      if (typeof event !== 'string') return;
      const listeners = eventListeners.get(event);
      if (!listeners) return;
      for (const fn of [...listeners]) {
        fn(...args);
      }
    },
    logger: {
      info: (...args) => logs.push({ level: 'info', args }),
      warn: (...args) => logs.push({ level: 'warn', args }),
      error: (...args) => logs.push({ level: 'error', args }),
    },
    // DSH ToolRunContext 标准契约接口
    signal: new AbortController().signal,
    agent: {
      id: sessionId,
      session: {
        id: sessionId,
        header: {
          cwd: tempDir,
        },
      },
      workspace: {
        dir: tempDir,
        readOnly: isReadOnly,
      },
    },
    cleanup() {
      for (const dispose of disposers.splice(0).reverse()) {
        try {
          const result = dispose();
          if (result && typeof result.then === 'function') {
            result.catch((err) => {
              logs.push({ level: 'warn', args: ['cleanup disposer rejected', String(err?.message || err)] });
            });
          }
        } catch (err) {
          logs.push({ level: 'warn', args: ['cleanup disposer failed', String(err?.message || err)] });
        }
      }
      includedSources.clear();
      eventListeners.clear();
      try {
        rmSync(tempDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    },
  };

  return ctx;
}
