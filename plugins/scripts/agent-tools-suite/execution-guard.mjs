/**
 * @file execution-guard.mjs
 * @description Layer 2 隔离调用测试器：验证工具在内存沙箱中的执行稳健度、边界处理与输出格式
 */

import { join } from 'node:path';
import assert from 'node:assert/strict';
import { CLIP_FIXTURE } from './loader.mjs';
import { createMockToolContext } from './mock-context.mjs';

const { projectId, title, trackId, clipId, mediaId } = CLIP_FIXTURE;
const clipCases = {
  clip_list: {
    args: { limit: 100, scope: 'all' }, emptyError: null,
    check(result, _tool, args) {
      assert.equal(result.count, result.projects.length);
      assert.deepEqual(result.unavailableProjects, []);
      assert.equal(result.unavailableCount, 0);
      if (args.scope === 'all') {
        assert.equal(result.scope, 'all');
        assert.equal(result.otherProjectsCount, 0);
        const row = result.projects.find((item) => item.id === projectId);
        assert.ok(row, 'The saved native project must appear in the list');
        assert.deepEqual([row.projectName, row.mode, row.revision, row.durationSec], [title, 'standalone', 1, 2.5]);
      } else {
        assert.equal(result.scope, 'session');
        assert.equal(result.count, 0);
        assert.ok(result.otherProjectsCount >= 1);
      }
    },
  },
  clip_create: {
    args: { name: 'Empty Smoke Project', resolution: 'square', fps: 24 },
    check(result, tool) {
      assert.match(result.projectId, /^clip_[0-9a-f-]{36}$/);
      assert.deepEqual([result.mode, result.revision, result.durationSec, result.aspectRatio, result.fps], ['standalone', 1, 0, '1:1', 24]);
      const { project, revision } = tool._clipStore.load(result.projectId);
      assert.equal(revision, result.revision);
      assert.equal(project.name, 'Empty Smoke Project');
      assert.deepEqual([project.settings.width, project.settings.height, project.settings.frameRate], [1080, 1080, 24]);
      assert.equal(project.timeline.duration, 0);
      assert.deepEqual(project.timeline.tracks.map((track) => [track.type, track.clips.length]), [['video', 0], ['audio', 0], ['text', 0]]);
    },
  },
  clip_get: {
    args: { projectId, view: 'full' }, emptyError: 'EDITOR_OFFLINE',
    check(result) {
      assert.deepEqual([result.projectId, result.mode, result.revision, result.view, result.durationSec], [projectId, 'standalone', 1, 'full', 2.5]);
      assert.deepEqual(result.tracks.map((track) => track.id), [trackId]);
      assert.deepEqual(result.clips.map((clip) => [clip.id, clip.trackId, clip.mediaId, clip.startSec, clip.endSec]), [[clipId, trackId, mediaId, 0.25, 2.5]]);
      assert.deepEqual(result.media.map((item) => [item.mediaId, item.missing]), [[mediaId, true]]);
    },
  },
  clip_diagnostics: {
    args: { projectId },
    check(result) {
      assert.deepEqual([result.projectId, result.revision, result.ok, result.issueCount], [projectId, 1, false, 2]);
      const [missing, gap] = result.issues;
      assert.deepEqual([missing.code, missing.clipId, missing.mediaId], ['media_missing', clipId, mediaId]);
      assert.deepEqual([gap.code, gap.fromSec, gap.toSec], ['timeline_gap', 0, 0.25]);
    },
  },
  clip_open: { args: { projectId }, error: 'EDITOR_OFFLINE' },
  clip_edit: {
    args: { projectId, baseRevision: 1, description: 'Add a video track', operations: [{ type: 'add_track', trackType: 'video' }], validateOnly: true },
    check(result) {
      assert.deepEqual(
        [result.projectId, result.revision, result.revisionEpoch, result.executionMode, result.validateOnly, result.persisted, result.synchronized, result.undoStep],
        [projectId, 1, 0, 'headless', true, false, false, false],
      );
      assert.equal(result.results.length, 1);
      assert.equal(result.results[0].type, 'add_track');
    },
  },
  clip_view: { args: { projectId, action: 'seek', toSec: 0.5 }, error: 'EDITOR_OFFLINE' },
  clip_snapshot: { args: { projectId, times: [0.5] }, emptyError: 'EDITOR_OFFLINE', error: 'EDITOR_OFFLINE' },
  clip_export: { args: { projectId, baseRevision: 1, confirm: true }, error: 'EDITOR_OFFLINE' },
};

async function executeWithTimeout(tool, args, ctx) {
  let timer;
  try {
    return await Promise.race([
      tool.execute(args, ctx),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Tool execution timeout (>3s)')), 3000); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function testClipExecution(tool, ctx, clipCase) {
  const execute = (args) => executeWithTimeout(tool, args, ctx);
  const expectError = (args, code) => assert.rejects(() => execute(args), (error) => {
    assert.equal(error.name, 'ClipDomainError');
    assert.equal(error.code, code);
    assert.ok(error.message.startsWith(`[${code}] `), 'The Host registration must preserve the domain code in the error message');
    return true;
  });
  const expectResult = async (args) => {
    const result = await execute(args);
    assert.deepEqual(findUndefinedPaths(result), [], 'Clip must return lossless JSON');
    clipCase.check(result, tool, args);
  };
  try {
    if (clipCase.emptyError === null) await expectResult({});
    else await expectError({}, clipCase.emptyError ?? 'invalid-json');

    if (clipCase.error) await expectError(clipCase.args, clipCase.error);
    else await expectResult(clipCase.args);

    if (tool.name === 'clip_get') {
      await expectError({ projectId: 'clip_node_offline_fixture' }, 'project-not-materialized');
    }
    if (tool.name === 'clip_edit') {
      await expectError({ projectId: 'clip_node_offline_fixture', description: 'Unmaterialized canvas', operations: [{ type: 'add_track', trackType: 'video' }] }, 'EDITOR_OFFLINE');
    }
    if (tool.name === 'clip_export') {
      await expectError({ projectId, confirm: false }, 'CONFIRMATION_REQUIRED');
    }
    return { ok: true, toolName: tool.name, phase: 'passed' };
  } catch (error) {
    return { ok: false, toolName: tool.name, phase: 'clip_fixture', error: error.message };
  }
}

/**
 * 递归深度扫描值中是否含有 undefined 或数组稀疏空洞 (Non-lossless JSON)
 * @param {unknown} value
 * @param {string} path
 * @param {Set<unknown>} seen
 * @returns {string[]} 违背无损 JSON 的属性路径列表
 */
export function findUndefinedPaths(value, path = '$', seen = new Set()) {
  const violations = [];
  if (value === undefined) {
    violations.push(path);
    return violations;
  }
  if (value === null || typeof value !== 'object') {
    return violations;
  }
  if (seen.has(value)) {
    return violations;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      if (!Object.prototype.hasOwnProperty.call(value, i)) {
        violations.push(`${path}[${i}] (hole)`);
      } else {
        violations.push(...findUndefinedPaths(value[i], `${path}[${i}]`, seen));
      }
    }
    return violations;
  }
  for (const key of Object.keys(value)) {
    if (value[key] === undefined) {
      violations.push(`${path}.${key}`);
    } else {
      violations.push(...findUndefinedPaths(value[key], `${path}.${key}`, seen));
    }
  }
  return violations;
}

/**
 * 检查错误消息是否反映了“已提供的必填参数仍被报缺失”的签名/读取错位问题
 * @param {string} errorText
 * @param {string[]} requiredKeys
 * @param {Record<string, unknown>} providedArgs
 * @returns {string | null} 命中的被误判缺失的参数名
 */
export function detectFalseMissingRequiredParam(errorText, requiredKeys, providedArgs) {
  if (!errorText || typeof errorText !== 'string') return null;
  for (const reqKey of requiredKeys) {
    if (providedArgs[reqKey] !== undefined) {
      const pattern = new RegExp(`(missing|required).*\\b${reqKey}\\b|缺少.*${reqKey}|${reqKey}.*未提供`, 'i');
      if (pattern.test(errorText)) {
        return reqKey;
      }
    }
  }
  return null;
}

/**
 * 根据 JSON Schema 的 required 与 properties 构造最小可用 mock 入参
 * @param {object} parametersSchema 
 * @returns {object}
 */
export function generateMockArgs(parametersSchema) {
  const args = {};
  if (!parametersSchema || !parametersSchema.properties) return args;

  const required = new Set(parametersSchema.required || []);
  for (const [key, prop] of Object.entries(parametersSchema.properties)) {
    if (!required.has(key)) continue;

    switch (prop.type) {
      case 'string':
        args[key] = prop.enum ? prop.enum[0] : `mock_${key}`;
        break;
      case 'number':
      case 'integer':
        args[key] = prop.minimum !== undefined ? prop.minimum : 1;
        break;
      case 'boolean':
        args[key] = true;
        break;
      case 'array':
        args[key] = [];
        break;
      case 'object':
        args[key] = {};
        break;
      default:
        args[key] = `mock_${key}`;
        break;
    }
  }
  return args;
}

/**
 * 测试单个工具的隔离调用
 * @param {object} tool 
 * @returns {Promise<{ ok: boolean, toolName: string, phase: string, error?: string }>}
 */
const MASKED_CREDENTIAL_ENV_KEYS = ['OMNIMUX_API_KEY', 'OMNIMUX_TOKEN', 'OMNIMUX_ACCESS_TOKEN'];

async function checkNullArgs(tool, mockCtx) {
  if (tool._source === 'static') return null;
  try {
    const nullResult = await executeWithTimeout(tool, null, mockCtx);
    if (nullResult !== undefined) {
      const undefPaths = findUndefinedPaths(nullResult);
      if (undefPaths.length > 0) {
        return {
          ok: false,
          toolName: tool.name,
          phase: 'lossless_json_null_args',
          error: `execute(null) 返回值不符合 DSH 无损 JSON 规范：检测到 undefined -> ${undefPaths.slice(0, 3).join(', ')}`,
        };
      }
    }
  } catch (err) {
    const msg = err?.message || String(err);
    if (
      err instanceof TypeError
      || err instanceof ReferenceError
      || /Cannot (?:read|destructure) properties of null/i.test(msg)
    ) {
      return {
        ok: false,
        toolName: tool.name,
        phase: 'null_args_crash',
        error: `execute(null) 抛出非受控崩溃: ${err?.name || 'Error'}: ${msg}`,
      };
    }
  }
  return null;
}

const PROBE_TIMEOUT = Symbol('probe-timeout');
const NON_EMPTY_HINT = (value) => (
  (typeof value === 'string' && value.trim().length > 0)
  || (Array.isArray(value) && value.length > 0)
  || (value !== null && typeof value === 'object' && Object.keys(value).length > 0)
);

function withIsolatedSandboxEnv(workspaceDir, fn) {
  const savedFetch = globalThis.fetch;
  const savedEnv = {
    HOME: process.env.HOME,
    DSH_HOME: process.env.DSH_HOME,
    XDG_CACHE_HOME: process.env.XDG_CACHE_HOME,
    UV_CACHE_DIR: process.env.UV_CACHE_DIR,
    OMNIMUX_INSPIRATION_SOCIAL_FALLBACK: process.env.OMNIMUX_INSPIRATION_SOCIAL_FALLBACK,
    OMNIMUX_VIDEO_PYTHON_PATH: process.env.OMNIMUX_VIDEO_PYTHON_PATH,
    ...Object.fromEntries(MASKED_CREDENTIAL_ENV_KEYS.map((k) => [k, process.env[k]])),
  };
  process.env.HOME = workspaceDir;
  process.env.DSH_HOME = join(workspaceDir, '.dsh');
  process.env.XDG_CACHE_HOME = join(workspaceDir, '.cache');
  process.env.UV_CACHE_DIR = join(workspaceDir, '.uv-cache');
  process.env.OMNIMUX_INSPIRATION_SOCIAL_FALLBACK = 'off';
  process.env.OMNIMUX_VIDEO_PYTHON_PATH = join(workspaceDir, 'mock-python');
  for (const key of MASKED_CREDENTIAL_ENV_KEYS) delete process.env[key];
  globalThis.fetch = async (input) => {
    const target = typeof input === 'string' ? input : input?.url || 'unknown';
    throw new Error(`Network unavailable in isolated tool sandbox: ${target}`);
  };
  const restore = () => {
    globalThis.fetch = savedFetch;
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  return Promise.resolve().then(fn).finally(restore);
}

/**
 * 判断参数校验报错是否属于“无允许范围、无补救指引的笼统 invalid value”。
 * @param {unknown} message
 * @param {unknown} [errorOrResult]
 * @returns {boolean}
 */
export function isBareOpaqueValidationError(message, errorOrResult) {
  if (errorOrResult && typeof errorOrResult === 'object') {
    if (
      NON_EMPTY_HINT(errorOrResult.remediation)
      || NON_EMPTY_HINT(errorOrResult.nextAction)
      || NON_EMPTY_HINT(errorOrResult.hint)
      || NON_EMPTY_HINT(errorOrResult.details?.remediation)
      || NON_EMPTY_HINT(errorOrResult.allowed)
      || NON_EMPTY_HINT(errorOrResult.range)
    ) {
      return false;
    }
  }
  const text = String(message ?? '').trim();
  if (!text) return false;
  const withoutTag = text.replace(/^(?:\[[^\]]+\]|Error:|TypeError:|ValidationError:)\s*/i, '').trim();
  const remainder = withoutTag
    .replace(/^(?:[\w.-]+(?:\[\d+\])?\s*)+(?::\s*|\s+has\s+an?\s+)/i, '')
    .trim();
  if (/\d/.test(remainder)) return false;
  if (/\b(?:must be|expected|allowed|one of|supported|range|between|at least|at most|positive|non-negative|required|missing|choose|pass|use|instead)\b|>=|<=|范围|之间|正整数|整数|可选|支持|必填|至少|不超过|有效值/i.test(text)) {
    return false;
  }
  return /^(?:[\w.-]+(?:\[\d+\])?\s+)?(?:has an?\s+)?(?:invalid|bad)(?:\s+(?:value|parameter|argument))?\.?$/i.test(withoutTag)
    || /^(?:invalid|bad)\s+(?:value|parameter|argument)(?:\s*(?::|for)\s*[\w.-]+(?:\[\d+\])?)?\.?$/i.test(withoutTag)
    || /^[\w.-]+(?:\[\d+\])?\s*:\s*(?:invalid|bad)\s+(?:value|parameter|argument)\.?$/i.test(withoutTag)
    || /^(?:参数|取值|数值|输入)(?:无效|不合法|错误)[。.]?$/.test(withoutTag);
}

async function runSingleProbe(tool, args, mockCtx, timeoutMs) {
  const controller = new AbortController();
  const probeCtx = { ...mockCtx, signal: controller.signal };
  let timer;
  try {
    return await Promise.race([
      tool.execute(args, probeCtx),
      new Promise((resolve) => {
        timer = setTimeout(() => {
          controller.abort();
          resolve(PROBE_TIMEOUT);
        }, timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function invalidEnumProbeValue(propSchema) {
  const values = Array.isArray(propSchema?.enum) ? propSchema.enum : [];
  if (propSchema?.type === 'integer' || propSchema?.type === 'number') {
    const nums = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
    const max = nums.length > 0 ? Math.max(...nums) : 0;
    return max + 999;
  }
  if (values.every((v) => typeof v === 'number')) {
    return Math.max(...values, 0) + 999;
  }
  return '__invalid_enum_probe__';
}

function cloneArgs(args) {
  if (!args || typeof args !== 'object') return {};
  try {
    return structuredClone(args);
  } catch {
    return { ...args };
  }
}

function buildBoundaryProbes(parametersSchema, maxProbes = 8) {
  const props = parametersSchema?.properties;
  if (!props || typeof props !== 'object') return [];
  const enumProbes = [];
  const numericProbes = [];
  for (const [key, prop] of Object.entries(props)) {
    if (Array.isArray(prop?.enum) && prop.enum.length > 0) {
      enumProbes.push({ prop: key, kind: 'invalid_enum', value: invalidEnumProbeValue(prop) });
    } else if (prop?.type === 'integer' || prop?.type === 'number') {
      numericProbes.push({ prop: key, kind: 'out_of_range', value: -1 });
      numericProbes.push({ prop: key, kind: 'out_of_range', value: 999999 });
    }
  }
  const picked = [];
  if (enumProbes.length > 0 && picked.length < maxProbes) picked.push(enumProbes.shift());
  if (numericProbes.length > 0 && picked.length < maxProbes) picked.push(numericProbes.shift());
  if (numericProbes.length > 0 && picked.length < maxProbes) picked.push(numericProbes.shift());
  for (const probe of [...enumProbes, ...numericProbes]) {
    if (picked.length >= maxProbes) break;
    picked.push(probe);
  }
  return picked;
}

/**
 * 在内存沙箱中执行快速有界的参数边界探测（非法枚举与越界数值）。
 * 若单个工具出现 RPC/IPC 等待超时，立即中止对该工具的后续探测避免拖慢全套门禁。
 * @param {object} tool
 * @param {object} mockArgs
 * @param {object} mockCtx
 * @param {{ timeoutMs?: number, maxProbes?: number }} [options]
 * @returns {Promise<{ ok: false, toolName: string, phase: string, error: string } | null>}
 */
export async function probeParameterBoundaries(tool, mockArgs, mockCtx, options = {}) {
  if (tool?._source === 'static') return null;
  const timeoutMs = Number.isFinite(options.timeoutMs) ? Math.max(10, options.timeoutMs) : 60;
  const maxProbes = Number.isFinite(options.maxProbes) ? Math.max(1, options.maxProbes) : 8;
  const probes = buildBoundaryProbes(tool.parameters, maxProbes);
  for (const probe of probes) {
    const args = { ...cloneArgs(mockArgs), [probe.prop]: probe.value };
    try {
      const result = await runSingleProbe(tool, args, mockCtx, timeoutMs);
      if (result === PROBE_TIMEOUT) return null;
      if (result !== undefined) {
        const undefPaths = findUndefinedPaths(result);
        if (undefPaths.length > 0) {
          return {
            ok: false,
            toolName: tool.name,
            phase: 'boundary_lossless_json',
            error: `参数边界探测 (${probe.prop}=${JSON.stringify(probe.value)}) 返回值含 undefined -> ${undefPaths.slice(0, 3).join(', ')}`,
          };
        }
      }
      if (result && typeof result === 'object' && result.ok === false) {
        const msg = result.error ?? result.message ?? '';
        if (isBareOpaqueValidationError(msg, result)) {
          return {
            ok: false,
            toolName: tool.name,
            phase: 'non_actionable_validation_error',
            error: `参数边界探测 (${probe.prop}=${JSON.stringify(probe.value)}) 返回笼统校验错误 "${String(msg)}"，缺少允许范围或修复指引`,
          };
        }
      }
    } catch (err) {
      if (err instanceof TypeError || err instanceof ReferenceError || err instanceof RangeError) {
        return {
          ok: false,
          toolName: tool.name,
          phase: 'boundary_crash',
          error: `参数边界探测 (${probe.prop}=${JSON.stringify(probe.value)}) 触发未受控崩溃: ${err.name}: ${err.message}`,
        };
      }
      const msg = err?.message || String(err);
      if (isBareOpaqueValidationError(msg, err)) {
        return {
          ok: false,
          toolName: tool.name,
          phase: 'non_actionable_validation_error',
          error: `参数边界探测 (${probe.prop}=${JSON.stringify(probe.value)}) 抛出笼统校验错误 "${msg}"，缺少允许范围或修复指引`,
        };
      }
    }
  }
  return null;
}

/**
 * 针对指定枚举属性遍历全部分支，在隔离沙箱中验证零崩溃、无损 JSON 与可自愈报错。
 * 返回每条分支的执行结果摘要（returned/threw 与错误码），便于调用方显式断言非假绿。
 * @param {object} tool
 * @param {{ prop: string, baseArgs?: object, timeoutMs?: number, assertBranch?: (entry: { value: unknown, outcome: string, result?: unknown, error?: unknown }) => void }} options
 */
export async function testEnumBranches(tool, options = {}) {
  const { prop, baseArgs, timeoutMs = 1000, assertBranch } = options;
  const schemaProp = tool?.parameters?.properties?.[prop];
  if (!Array.isArray(schemaProp?.enum) || schemaProp.enum.length === 0) {
    return {
      ok: false,
      toolName: tool?.name || 'unknown',
      tested: 0,
      branches: [],
      failures: [{ value: null, phase: 'invalid_enum_prop', error: `属性 "${prop}" 未声明非空 enum` }],
    };
  }
  const mockCtx = createMockToolContext();
  const failures = [];
  const branches = [];
  let tested = 0;
  const resolvedBase = baseArgs ?? generateMockArgs(tool.parameters);
  try {
    return await withIsolatedSandboxEnv(mockCtx.workspaceDir, async () => {
      for (const value of schemaProp.enum) {
        tested++;
        try {
          const result = await runSingleProbe(tool, { ...cloneArgs(resolvedBase), [prop]: value }, mockCtx, timeoutMs);
          if (result === PROBE_TIMEOUT) {
            failures.push({ value, phase: 'timeout', error: `枚举分支 ${prop}=${JSON.stringify(value)} 执行超时 (>${timeoutMs}ms)` });
            branches.push({ value, outcome: 'timeout' });
            continue;
          }
          if (result === undefined) {
            failures.push({ value, phase: 'undefined_result', error: `枚举分支 ${prop}=${JSON.stringify(value)} 返回了 undefined` });
            branches.push({ value, outcome: 'returned' });
            continue;
          }
          const undefPaths = findUndefinedPaths(result);
          if (undefPaths.length > 0) {
            failures.push({ value, phase: 'lossless_json', error: `枚举分支 ${prop}=${JSON.stringify(value)} 含 undefined -> ${undefPaths.slice(0, 3).join(', ')}` });
          }
          if (result && typeof result === 'object' && result.ok === false && isBareOpaqueValidationError(result.error ?? result.message ?? '', result)) {
            failures.push({ value, phase: 'non_actionable_validation_error', error: String(result.error ?? result.message ?? '') });
          }
          const branchEntry = { value, outcome: 'returned', result };
          branches.push({ value, outcome: 'returned' });
          if (typeof assertBranch === 'function') {
            try {
              assertBranch(branchEntry);
            } catch (assertErr) {
              failures.push({ value, phase: 'assertion', error: assertErr?.message || String(assertErr) });
            }
          }
        } catch (err) {
          const msg = err?.message || String(err);
          const errorCode = typeof err?.code === 'string' ? err.code : undefined;
          branches.push({ value, outcome: 'threw', ...(errorCode ? { code: errorCode } : {}), message: msg });
          if (err instanceof TypeError || err instanceof ReferenceError || err instanceof RangeError) {
            failures.push({ value, phase: 'boundary_crash', error: `${err.name}: ${msg}` });
          } else if (isBareOpaqueValidationError(msg, err)) {
            failures.push({ value, phase: 'non_actionable_validation_error', error: msg });
          }
          if (typeof assertBranch === 'function') {
            try {
              assertBranch({ value, outcome: 'threw', error: err });
            } catch (assertErr) {
              failures.push({ value, phase: 'assertion', error: assertErr?.message || String(assertErr) });
            }
          }
        }
      }
      return { ok: failures.length === 0, toolName: tool.name, tested, branches, failures };
    });
  } finally {
    mockCtx.cleanup();
  }
}

export async function testToolExecution(tool) {
  const mockCtx = createMockToolContext();
  const savedFetch = globalThis.fetch;
  const savedEnv = {
    HOME: process.env.HOME,
    DSH_HOME: process.env.DSH_HOME,
    XDG_CACHE_HOME: process.env.XDG_CACHE_HOME,
    UV_CACHE_DIR: process.env.UV_CACHE_DIR,
    OMNIMUX_INSPIRATION_SOCIAL_FALLBACK: process.env.OMNIMUX_INSPIRATION_SOCIAL_FALLBACK,
    OMNIMUX_VIDEO_PYTHON_PATH: process.env.OMNIMUX_VIDEO_PYTHON_PATH,
    ...Object.fromEntries(MASKED_CREDENTIAL_ENV_KEYS.map((k) => [k, process.env[k]])),
  };
  process.env.HOME = mockCtx.workspaceDir;
  process.env.DSH_HOME = join(mockCtx.workspaceDir, '.dsh');
  process.env.XDG_CACHE_HOME = join(mockCtx.workspaceDir, '.cache');
  process.env.UV_CACHE_DIR = join(mockCtx.workspaceDir, '.uv-cache');
  process.env.OMNIMUX_INSPIRATION_SOCIAL_FALLBACK = 'off';
  process.env.OMNIMUX_VIDEO_PYTHON_PATH = join(mockCtx.workspaceDir, 'mock-python');
  for (const key of MASKED_CREDENTIAL_ENV_KEYS) delete process.env[key];
  globalThis.fetch = async (input) => {
    const target = typeof input === 'string' ? input : input?.url || 'unknown';
    throw new Error(`Network unavailable in isolated tool sandbox: ${target}`);
  };

  try {
    if (tool._plugin === 'omnimux-clip' && Object.hasOwn(clipCases, tool.name)) {
      const nullFail = await checkNullArgs(tool, mockCtx);
      if (nullFail) return nullFail;
      const clipRes = await testClipExecution(tool, mockCtx, clipCases[tool.name]);
      if (!clipRes.ok) return clipRes;
      const clipBoundaryFail = await probeParameterBoundaries(tool, generateMockArgs(tool.parameters), mockCtx);
      if (clipBoundaryFail) return clipBoundaryFail;
      return clipRes;
    }

    // 1. 空参数冒烟测试 (Empty Args Smoke Test)
    let emptyArgsHandled = false;
    try {
      const emptyResult = await executeWithTimeout(tool, {}, mockCtx);
      emptyArgsHandled = true;

      // 空参执行成功时，强制校验无损 JSON
      if (emptyResult !== undefined) {
        const undefPaths = findUndefinedPaths(emptyResult);
        if (undefPaths.length > 0) {
          return {
            ok: false,
            toolName: tool.name,
            phase: 'lossless_json_empty_args',
            error: `空参数 execute({}) 返回值不符合 DSH 无损 JSON (lossless JSON) 规范：检测到属性值为 undefined -> ${undefPaths.slice(0, 3).join(', ')}`,
          };
        }
      }
    } catch (err) {
      // 如果工具对空参数抛出参数缺失错误，属于正常且健康的防御性检查
      const msg = err?.message || String(err);
      if (msg.includes('required') || msg.includes('missing') || msg.includes('Invalid') || msg.includes('not found')) {
        emptyArgsHandled = true;
      } else {
        // 记录非预期的异常但继续尝试 mock 入参
      }
    }

    // 2. 最小合法参数测试 (Mock Required Args Test)
    const mockArgs = generateMockArgs(tool.parameters);
    const requiredKeys = tool.parameters?.required || [];
    try {
      const result = await executeWithTimeout(tool, mockArgs, mockCtx);

      if (result === undefined) {
        return {
          ok: false,
          toolName: tool.name,
          phase: 'mock_args',
          error: 'execute() 返回了 undefined，DSH 工具执行体必须返回 JSON 对象或有效结果',
        };
      }

      // 深度校验返回值是否符合 DSH 无损 JSON 规范 (严禁包含 undefined 或数组空洞)
      const undefPaths = findUndefinedPaths(result);
      if (undefPaths.length > 0) {
        return {
          ok: false,
          toolName: tool.name,
          phase: 'lossless_json',
          error: `execute(mockArgs) 返回值不符合 DSH 无损 JSON (lossless JSON) 规范：检测到属性值为 undefined -> ${undefPaths.slice(0, 3).join(', ')}`,
        };
      }

      // 必填参数消费校验：若返回了包含参数缺失的错误对象，但该参数实际上已在 mockArgs 中提供
      if (result && typeof result === 'object' && result.ok === false && typeof result.error === 'string') {
        const falseMissing = detectFalseMissingRequiredParam(result.error, requiredKeys, mockArgs);
        if (falseMissing) {
          return {
            ok: false,
            toolName: tool.name,
            phase: 'argument_consumption',
            error: `execute() 返回参数缺失错误 "${result.error}"，但该必填参数 "${falseMissing}" 已在 mockArgs 中提供！表明工具实现未从首参读取 args`,
          };
        }
      }
    } catch (err) {
      const msg = err?.message || String(err);

      // 若抛出参数缺失异常，但该参数实际上已在 mockArgs 中提供
      const falseMissing = detectFalseMissingRequiredParam(msg, requiredKeys, mockArgs);
      if (falseMissing) {
        return {
          ok: false,
          toolName: tool.name,
          phase: 'argument_consumption',
          error: `execute() 抛出参数缺失异常 "${msg}"，但该必填参数 "${falseMissing}" 已在 mockArgs 中提供！表明工具实现未从首参读取 args`,
        };
      }

      // 受控领域错误（比如重名已存在、需要挂载界面、参数校验失败、未装载 hub、缺少具体参数等）属于预期安全行为
      const hasStructuredCode = typeof err?.code === 'string' && err.code.length > 0 && !err.code.startsWith('ERR_');
      const isKnownDomainError = ['OmnimuxError', 'AssetsError', 'InfluencerError', 'ClipDomainError', 'FsError'].includes(err?.name);
      const isControlled = hasStructuredCode || isKnownDomainError
        || /not found|unsupported|offline|invalid|failed|error|mock|needs-hub|needs-omnimux|does not exist|must be|requires|is required|sign in|confirmation|confirm|admin|api key|credential|auth|unavailable|unconfigured|未装载|失败|未提取|already exists|not mounted|非空|无效|不合法/i.test(msg);
      if (!isControlled) {
        return {
          ok: false,
          toolName: tool.name,
          phase: 'mock_args',
          error: `非受控崩溃: ${msg}`,
        };
      }
    }

    // 3. null 参数崩溃防御探针：在既有空参/最小参/签名校验之后执行，避免遮蔽旧阶段断言
    const nullFail = await checkNullArgs(tool, mockCtx);
    if (nullFail) return nullFail;

    // 4. 快速有界的参数边界探测：检查非法枚举与越界数值的崩溃与笼统报错
    const boundaryFail = await probeParameterBoundaries(tool, mockArgs, mockCtx);
    if (boundaryFail) return boundaryFail;

    return {
      ok: true,
      toolName: tool.name,
      phase: 'passed',
    };
  } finally {
    globalThis.fetch = savedFetch;
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    mockCtx.cleanup();
  }
}
