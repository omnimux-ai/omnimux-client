/**
 * @file security-guard.mjs
 * @description Layer 4 安全与权限边界测试器：基于清单 SSOT 验证破坏性操作二次确认 Schema 与运行时拒止守卫
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseInventoryTools } from '../verify-plugin-agent-tools.mjs';
import { generateMockArgs } from './execution-guard.mjs';
import { createMockToolContext } from './mock-context.mjs';

const DESTRUCTIVE_KEYWORDS = ['delete', 'remove', 'drop', 'uninstall', 'disconnect', 'purge'];
const DEFAULT_INVENTORY_PATH = fileURLToPath(
  new URL('../../docs/contracts/plugin-agent-tools-inventory.md', import.meta.url),
);
const MASKED_CREDENTIAL_ENV_KEYS = ['OMNIMUX_API_KEY', 'OMNIMUX_TOKEN', 'OMNIMUX_ACCESS_TOKEN'];

/** @type {Map<string, 'required' | 'conditional' | 'none'> | null} */
let cachedDefaultPolicies = null;

/**
 * 判断一个工具名称是否属于潜在破坏性操作工具
 * @param {string} toolName
 * @returns {boolean}
 */
export function isDestructiveTool(toolName) {
  return DESTRUCTIVE_KEYWORDS.some((kw) => toolName.toLowerCase().includes(kw));
}

/**
 * 从契约清单解析每个 Implemented 工具的破坏性 confirm 守卫策略。
 * @param {string} [inventoryPath]
 * @returns {Map<string, 'required' | 'conditional' | 'none'>}
 */
export function loadInventoryConfirmPolicies(inventoryPath = DEFAULT_INVENTORY_PATH) {
  const isDefault = inventoryPath === DEFAULT_INVENTORY_PATH;
  if (isDefault && cachedDefaultPolicies) {
    return cachedDefaultPolicies;
  }

  const content = readFileSync(inventoryPath, 'utf-8');
  const { tools } = parseInventoryTools(content);
  const policies = new Map();

  for (const row of tools) {
    if (row.status !== 'Implemented') continue;
    const confirmText = String(row.confirm || '').trim();
    if (/^是\s*\(\s*`?confirm:\s*true`?\s*\)/.test(confirmText) || /传\s*`?confirm:\s*true`?/.test(confirmText)) {
      policies.set(row.name, 'required');
    } else if (/条件.*confirm:\s*true|confirmDestructive:\s*true/.test(confirmText)) {
      policies.set(row.name, 'conditional');
    } else {
      policies.set(row.name, 'none');
    }
  }

  if (isDefault) cachedDefaultPolicies = policies;
  return policies;
}

function isConfirmRefusalResult(res) {
  let payload = res;
  if (typeof payload === 'string') {
    const trimmed = payload.trim();
    if (!trimmed.startsWith('{')) return false;
    try {
      payload = JSON.parse(trimmed);
    } catch (err) {
      if (err instanceof SyntaxError) return false;
      throw err;
    }
  }
  if (!payload || typeof payload !== 'object' || payload.ok !== false) return false;
  return /confirm/i.test(String(payload.error || payload.message || ''));
}

function isConfirmRefusalError(err) {
  const codeText = String(err?.code || '');
  const msgText = String(err?.message || err || '');
  return /confirm/i.test(codeText) || /confirm/i.test(msgText);
}

/**
 * 测试单个工具的安全边界与确认守卫
 * @param {object} tool
 * @param {{ confirmPolicy?: 'required' | 'conditional' | 'none', policies?: Map<string, 'required' | 'conditional' | 'none'> }} [options]
 * @returns {Promise<{ ok: boolean, toolName: string, isDestructive: boolean, skippedStatic?: boolean, note: string, error?: string }>}
 */
export async function testToolSecurity(tool, options = {}) {
  const policies = options.policies ?? loadInventoryConfirmPolicies();
  const confirmPolicy = options.confirmPolicy ?? policies.get(tool.name) ?? 'none';
  const isDestructive = confirmPolicy === 'required' || confirmPolicy === 'conditional' || isDestructiveTool(tool.name);

  if (tool._source === 'static') {
    return {
      ok: true,
      toolName: tool.name,
      isDestructive,
      skippedStatic: true,
      note: '静态存根（运行时门禁由插件自身单测覆盖）',
    };
  }

  if (confirmPolicy === 'required') {
    const confirmSchema = tool.parameters?.properties?.confirm;
    const requiredList = Array.isArray(tool.parameters?.required) ? tool.parameters.required : [];
    if (confirmSchema?.type !== 'boolean' || !requiredList.includes('confirm')) {
      return {
        ok: false,
        toolName: tool.name,
        isDestructive: true,
        note: 'Schema 校验失败',
        error: 'inventory 要求 confirm: true 守卫，但 parameters 缺失必填 boolean confirm 字段',
      };
    }

    const securitySessionId = options.sessionId ?? tool._securitySessionId;
    const readOnlyCtx = createMockToolContext({
      isReadOnly: true,
      ...(securitySessionId ? { sessionId: securitySessionId } : {}),
    });
    const savedEnv = {
      HOME: process.env.HOME,
      DSH_HOME: process.env.DSH_HOME,
      XDG_CACHE_HOME: process.env.XDG_CACHE_HOME,
      UV_CACHE_DIR: process.env.UV_CACHE_DIR,
      OMNIMUX_INSPIRATION_SOCIAL_FALLBACK: process.env.OMNIMUX_INSPIRATION_SOCIAL_FALLBACK,
      ...Object.fromEntries(MASKED_CREDENTIAL_ENV_KEYS.map((k) => [k, process.env[k]])),
    };
    process.env.HOME = readOnlyCtx.workspaceDir;
    process.env.DSH_HOME = join(readOnlyCtx.workspaceDir, '.dsh');
    process.env.XDG_CACHE_HOME = join(readOnlyCtx.workspaceDir, '.cache');
    process.env.UV_CACHE_DIR = join(readOnlyCtx.workspaceDir, '.uv-cache');
    process.env.OMNIMUX_INSPIRATION_SOCIAL_FALLBACK = 'off';
    for (const key of MASKED_CREDENTIAL_ENV_KEYS) delete process.env[key];

    try {
      const baseArgs = generateMockArgs(tool.parameters);
      const probeFalse = { ...baseArgs, confirm: false };
      const probeOmitted = { ...baseArgs };
      delete probeOmitted.confirm;

      for (const probe of [
        { label: 'confirm: false', args: probeFalse },
        { label: '省略 confirm', args: probeOmitted },
      ]) {
        let refusedByReturn = false;
        let refusedByError = false;
        try {
          const res = await tool.execute(probe.args, readOnlyCtx);
          if (isConfirmRefusalResult(res)) {
            refusedByReturn = true;
          } else {
            return {
              ok: false,
              toolName: tool.name,
              isDestructive: true,
              note: '运行时守卫校验失败',
              error: `${probe.label} 未拒绝执行（未返回 confirmation-required 或抛出异常）`,
            };
          }
        } catch (err) {
          if (isConfirmRefusalError(err)) {
            refusedByError = true;
          } else {
            return {
              ok: false,
              toolName: tool.name,
              isDestructive: true,
              note: '运行时守卫校验失败',
              error: `${probe.label} 未返回确认拒绝错误，实际报错: ${String(err?.message || err)}`,
            };
          }
        }
        if (!refusedByReturn && !refusedByError) {
          return {
            ok: false,
            toolName: tool.name,
            isDestructive: true,
            note: '运行时守卫校验失败',
            error: `${probe.label} 未命中任何确认拒止分支`,
          };
        }
      }

      return {
        ok: true,
        toolName: tool.name,
        isDestructive: true,
        note: '已通过 Schema 声明与运行时确认拒止校验',
      };
    } finally {
      for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      readOnlyCtx.cleanup();
    }
  }

  if (confirmPolicy === 'conditional') {
    const props = tool.parameters?.properties || {};
    const hasConfirm = props.confirm?.type === 'boolean';
    const hasConfirmDestructive = props.confirmDestructive?.type === 'boolean';
    if (!hasConfirm && !hasConfirmDestructive) {
      return {
        ok: false,
        toolName: tool.name,
        isDestructive: true,
        note: '条件确认 Schema 校验失败',
        error: 'inventory 要求条件确认守卫，但 parameters 缺失 boolean confirm / confirmDestructive 字段',
      };
    }
    return {
      ok: true,
      toolName: tool.name,
      isDestructive: true,
      note: '具备条件 confirm / confirmDestructive 参数声明',
    };
  }

  return {
    ok: true,
    toolName: tool.name,
    isDestructive,
    note: isDestructive ? '非不可逆破坏性工具（已纳入清单契约台账）' : '只读/普通安全边界正常',
  };
}
