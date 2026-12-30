#!/usr/bin/env node
/**
 * @file verify-plugin-agent-tools.mjs
 * @description OmniMux 全量插件 Agent 工具与双面交付静态扫描与契约验证门禁
 *
 * 核心检查维度：
 * 1. Dimension A: 声明与注入契约 (Manifest & Inject Contract)
 * 2. Dimension B: 双面交付对齐审计 (HTTP Write Endpoints vs Registered Tools)
 * 3. Dimension C: Tool Schema 与破坏性操作安全守卫 (Schema & Destructive Confirm Guard)
 * 4. Dimension D: 文档契约与代码真源一致性 (Inventory Document Parity)
 *
 * --base <commit> --head <commit> 对两个已提交树执行清单差异检查。
 */

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, resolve, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compareDocTrees, reportDocDelta } from './lib/git-doc-tree.mjs';

const WORKSPACE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = WORKSPACE_ROOT;
const PLUGINS_DIR = join(WORKSPACE_ROOT, 'plugins');
const INVENTORY_PATH = 'docs/contracts/plugin-agent-tools-inventory.md';
const TRACKED_INVENTORY = `plugins/${INVENTORY_PATH}`;
const ROUTE_PARITY_PATH = 'docs/contracts/plugin-route-tool-parity.json';
const TRACKED_ROUTE_PARITY = `plugins/${ROUTE_PARITY_PATH}`;
const DOMAINS_PATH = 'plugins/omnimux/src/tools/domains.js';
const TRACKED_DOMAINS = `plugins/${DOMAINS_PATH}`;

const ignoredSourceFolders = new Set(['client', 'node_modules', '__tests__']);
const ignoredRouteFolders = new Set(['client', 'node_modules', '__tests__', 'tests']);
const isToolSource = file => /\.(?:js|ts)$/.test(file) && !/\.(?:test|spec)\./.test(file);

/**
 * Shared Hub meta/utility tools that intentionally stay visible across omni-agent
 * and market expert scopes rather than living inside a lazy vertical domain.
 */
export const INTENTIONALLY_UNMANAGED_HUB_UTILITIES = Object.freeze(new Set([
  'omnimux_activate_tools',
  'omnimux_catalog_search',
  'omnimux_models_list',
  'omnimux_page_fetch',
  'omnimux_text_complete',
  'omnimux_jev_decision',
  'omnimux_speech_to_text',
]));

const MIN_UI_ONLY_REASON_CHARS = 10;

// 颜色输出
const colors = {
  reset: '\x1b[0m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
  bold: '\x1b[1m',
};

const log = {
  info: (msg) => console.log(`${colors.cyan}ℹ${colors.reset} ${msg}`),
  pass: (msg) => console.log(`${colors.green}✔${colors.reset} ${msg}`),
  warn: (msg) => console.log(`${colors.yellow}⚠${colors.reset} ${msg}`),
  fail: (msg) => console.log(`${colors.red}✖${colors.reset} ${msg}`),
  header: (msg) => console.log(`\n${colors.bold}${colors.magenta}=== ${msg} ===${colors.reset}`),
};

// 工具发现与代码解析
function getPluginList() {
  if (!existsSync(PLUGINS_DIR)) return [];
  return readdirSync(PLUGINS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => d.name)
    .sort();
}

export function parseInventoryTools(content) {
  const tableRowRegex = /\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*`([^`]+?)`\s*\|\s*([^|]+?)\s*\|\s*`([^`]+?)`\s*\|\s*([^|]+?)\s*\|/g;
  
  const tools = [];
  let match;
  while ((match = tableRowRegex.exec(content)) !== null) {
    const [_, desc, route, toolName, level, status, confirm] = match;
    if (toolName === 'Tool Name' || toolName.includes('---')) continue;
    
    // 可能存在一个格子里换行多个工具
    const toolNames = toolName.split(/<br>|\n/).map((t) => t.replace(/[`\s]/g, '')).filter(Boolean);
    for (const name of toolNames) {
      tools.push({
        name,
        desc: desc.trim(),
        route: route.trim(),
        level: level.trim(),
        status: status.trim(),
        confirm: confirm.trim(),
      });
    }
  }
  return { tools };
}

function extractCallObject(code, callIndex) {
  const openParen = code.indexOf('(', callIndex);
  if (openParen === -1) return null;
  const firstBrace = code.indexOf('{', openParen);
  if (firstBrace === -1) return null;

  let depth = 0;
  let inString = null;
  let inComment = false;
  const start = firstBrace;

  for (let i = firstBrace; i < code.length; i++) {
    const ch = code[i];
    const prev = code[i - 1];

    if (inComment) {
      if (inComment === 'line' && ch === '\n') inComment = false;
      else if (inComment === 'block' && prev === '*' && ch === '/') inComment = false;
      continue;
    }
    if (!inString) {
      if (ch === '/' && code[i + 1] === '/') { inComment = 'line'; i++; continue; }
      if (ch === '/' && code[i + 1] === '*') { inComment = 'block'; i++; continue; }
    }

    if (inString) {
      if (ch === inString && prev !== '\\') inString = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      inString = ch;
      continue;
    }

    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return code.slice(start, i + 1);
      }
    }
  }
  return null;
}

function stripCommentsPreserveStrings(code) {
  let out = '';
  let inString = null;
  let inComment = false;

  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    const prev = code[i - 1];

    if (inComment) {
      if (inComment === 'line' && ch === '\n') {
        inComment = false;
        out += '\n';
      } else if (inComment === 'block' && prev === '*' && ch === '/') {
        inComment = false;
        out += ' ';
      } else {
        out += ch === '\n' ? '\n' : ' ';
      }
      continue;
    }

    if (!inString) {
      if (ch === '/' && code[i + 1] === '/') {
        inComment = 'line';
        out += '  ';
        i++;
        continue;
      }
      if (ch === '/' && code[i + 1] === '*') {
        inComment = 'block';
        out += '  ';
        i++;
        continue;
      }
    }

    out += ch;
    if (inString) {
      if (ch === inString && prev !== '\\') inString = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      inString = ch;
    }
  }
  return out;
}

function collectStringConstants(cleanCode) {
  const map = new Map();
  const constRegex = /(?:^|[;\n])\s*(?:export\s+)?const\s+([A-Za-z_$][\w$]*)(?:\s*:\s*[^=]+)?\s*=\s*(['"`])([a-zA-Z0-9_-]+)\2/g;
  let match;
  while ((match = constRegex.exec(cleanCode)) !== null) {
    map.set(match[1], match[3]);
  }
  return map;
}

function collectRouteConstants(cleanCode) {
  const map = new Map();
  const constRegex = /(?:^|[;\n])\s*(?:export\s+)?const\s+([A-Za-z_$][\w$]*)(?:\s*:\s*[^=]+)?\s*=\s*(['"`])(\/[A-Za-z0-9_/-]*)\2/g;
  let match;
  while ((match = constRegex.exec(cleanCode)) !== null) {
    map.set(match[1], match[3]);
  }
  return map;
}

/**
 * Extract declarative HTTP write/action routes (`POST`/`PUT`/`PATCH`/`DELETE`)
 * from server source files while ignoring comments and generic method guards.
 * @param {string} code
 * @returns {string[]} sorted unique route keys (`<METHOD> kind:<k>` or `<METHOD> <path>`)
 */
export function scanHttpWriteRoutesInSource(code) {
  const cleanCode = stripCommentsPreserveStrings(code);
  const consts = collectRouteConstants(cleanCode);
  const routes = new Set();
  const methodFirst = /\b(?:req\.)?method\s*===\s*['"](POST|PUT|PATCH|DELETE)['"]\s*&&\s*(?:parsed\.kind\s*===\s*['"]([^'"]+)['"]|(?:pathname|path)\s*===\s*(?:['"]([^'"]+)['"]|([A-Z_][A-Z0-9_]*)))/g;
  const pathFirst = /(?:parsed\.kind\s*===\s*['"]([^'"]+)['"]|(?:pathname|path)\s*===\s*(?:['"]([^'"]+)['"]|([A-Z_][A-Z0-9_]*)))\s*&&\s*\b(?:req\.)?method\s*===\s*['"](POST|PUT|PATCH|DELETE)['"]/g;

  let match;
  while ((match = methodFirst.exec(cleanCode)) !== null) {
    const method = match[1];
    if (match[2]) routes.add(`${method} kind:${match[2]}`);
    else if (match[3]) routes.add(`${method} ${match[3]}`);
    else if (match[4] && consts.has(match[4])) routes.add(`${method} ${consts.get(match[4])}`);
  }
  while ((match = pathFirst.exec(cleanCode)) !== null) {
    const method = match[4];
    if (match[1]) routes.add(`${method} kind:${match[1]}`);
    else if (match[2]) routes.add(`${method} ${match[2]}`);
    else if (match[3] && consts.has(match[3])) routes.add(`${method} ${consts.get(match[3])}`);
  }
  return [...routes].sort();
}

function scanCodeHttpWriteRoutes(pluginName) {
  const srcDir = join(PLUGINS_DIR, pluginName, 'src');
  if (!existsSync(srcDir)) return [];
  const routes = new Set();
  function walk(dir) {
    for (const file of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = join(dir, file.name);
      if (file.isDirectory()) {
        if (!ignoredRouteFolders.has(file.name)) walk(fullPath);
      } else if (isToolSource(file.name)) {
        for (const route of scanHttpWriteRoutesInSource(readFileSync(fullPath, 'utf-8'))) {
          routes.add(route);
        }
      }
    }
  }
  walk(srcDir);
  return [...routes].sort();
}

function extractStringLiterals(snippet) {
  const values = [];
  const re = /['"]([^'"]+)['"]/g;
  let m;
  while ((m = re.exec(snippet)) !== null) values.push(m[1]);
  return values;
}

/**
 * Parse `MANAGED_DOMAIN_RULES` from `domains.js` source text into a pure
 * resolver function without importing runtime modules (works in git-tree diff mode).
 * @param {string} domainsSource
 * @returns {(toolName: string) => string | null}
 */
export function parseManagedDomainResolver(domainsSource) {
  const clean = stripCommentsPreserveStrings(domainsSource);
  const start = clean.indexOf('export const MANAGED_DOMAIN_RULES');
  if (start === -1) return () => null;
  const objText = extractCallObject(`(${clean.slice(start)})`, 0);
  if (!objText) return () => null;

  /** @type {Array<{ domain: string, exact: string[], prefixes: string[] }>} */
  const rules = [];
  const domainHeaderRe = /^\s{2}([a-z_][a-z0-9_]*)\s*:\s*Object\.freeze\s*\(\s*\{/gm;
  let m;
  while ((m = domainHeaderRe.exec(objText)) !== null) {
    const domain = m[1];
    const block = extractCallObject(objText, m.index + m[0].indexOf('Object.freeze'));
    if (!block) continue;
    const exactMatch = block.match(/\bexact\s*:\s*Object\.freeze\s*\(\s*\[([\s\S]*?)\]\s*\)/);
    const prefixesMatch = block.match(/\bprefixes\s*:\s*Object\.freeze\s*\(\s*\[([\s\S]*?)\]\s*\)/);
    rules.push({
      domain,
      exact: exactMatch ? extractStringLiterals(exactMatch[1]) : [],
      prefixes: prefixesMatch ? extractStringLiterals(prefixesMatch[1]) : [],
    });
  }
  return (toolName) => {
    if (typeof toolName !== 'string' || !toolName) return null;
    for (const rule of rules) {
      if (rule.exact.includes(toolName)) return rule.domain;
      if (rule.prefixes.some((prefix) => toolName.startsWith(prefix))) return rule.domain;
    }
    return null;
  };
}

/**
 * Audit HTTP write/action routes against `plugin-route-tool-parity.json`.
 * @param {{
 *   plugin: string,
 *   scannedRoutes: string[],
 *   parityPluginMap?: Record<string, { kind?: string, tools?: string[], reason?: string }> | null,
 *   allRegisteredTools: Set<string>,
 * }} input
 * @returns {{ errors: string[], warnings: string[], ratchetRoutes: string[] }}
 */
export function auditRouteParity({ plugin, scannedRoutes, parityPluginMap, allRegisteredTools }) {
  const errors = [];
  const warnings = [];
  const ratchetRoutes = [];
  const map = parityPluginMap === null || parityPluginMap === undefined
    ? {}
    : parityPluginMap;
  if (typeof map !== 'object' || Array.isArray(map)) {
    errors.push(`[${plugin}] plugin-route-tool-parity.json 中该插件映射必须为普通对象`);
    return { errors, warnings, ratchetRoutes };
  }
  const scannedSet = new Set(scannedRoutes);

  for (const route of scannedRoutes) {
    if (!Object.hasOwn(map, route)) {
      errors.push(`[${plugin}] HTTP 写/动作路由未在 plugin-route-tool-parity.json 登记: ${route}（须映射为 tool 或附 >=${MIN_UI_ONLY_REASON_CHARS} 字理由的 ui-only）`);
      continue;
    }
    const entry = map[route];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      errors.push(`[${plugin}] 路由映射格式非法: ${route}`);
      continue;
    }
    if (entry.kind === 'tool') {
      const tools = Array.isArray(entry.tools) ? entry.tools.filter((t) => typeof t === 'string' && t.trim()) : [];
      if (tools.length === 0) {
        errors.push(`[${plugin}] 路由映射 kind=tool 必须声明非空 tools 数组: ${route}`);
        continue;
      }
      for (const toolName of tools) {
        if (!allRegisteredTools.has(toolName)) {
          errors.push(`[${plugin}] 路由 ${route} 映射到未注册工具: ${toolName}`);
        }
      }
    } else if (entry.kind === 'ui-only') {
      const reason = typeof entry.reason === 'string' ? entry.reason.replace(/\s+/g, '') : '';
      if (reason.length < MIN_UI_ONLY_REASON_CHARS) {
        errors.push(`[${plugin}] 路由 ${route} 声明 ui-only 但缺少理由（至少 ${MIN_UI_ONLY_REASON_CHARS} 个非空字符）`);
      }
    } else if (entry.kind === 'legacy-ratchet') {
      ratchetRoutes.push(route);
      warnings.push(`[${plugin}] 存量未审计 HTTP 路由 (legacy-ratchet): ${route}`);
    } else {
      errors.push(`[${plugin}] 路由 ${route} 使用未知 kind="${String(entry.kind)}"（仅允许 tool / ui-only / legacy-ratchet）`);
    }
  }

  for (const registeredRoute of Object.keys(map).sort()) {
    if (!scannedSet.has(registeredRoute)) {
      errors.push(`[${plugin}] plugin-route-tool-parity.json 存在过期路由映射（源码已不存在）: ${registeredRoute}`);
    }
  }

  return { errors, warnings, ratchetRoutes };
}

/**
 * Ensure every registered plugin tool (outside shared Hub utilities) resolves
 * to a managed domain in `domains.js` so vertical tools stay lazily loaded.
 * @param {{
 *   plugin: string,
 *   codeTools: string[],
 *   resolveDomain: (toolName: string) => string | null,
 *   allowUnmanaged?: Set<string> | ReadonlySet<string>,
 * }} input
 * @returns {{ errors: string[] }}
 */
export function auditLazyDomainCoverage({
  plugin,
  codeTools,
  resolveDomain,
  allowUnmanaged = INTENTIONALLY_UNMANAGED_HUB_UTILITIES,
}) {
  const errors = [];
  for (const toolName of [...codeTools].sort()) {
    if (allowUnmanaged.has(toolName)) continue;
    if (resolveDomain(toolName) === null) {
      errors.push(`[${plugin}] 工具 "${toolName}" 未归入 plugins/plugins/omnimux/src/tools/domains.js 受管域（将导致首轮常驻膨胀）`);
    }
  }
  return { errors };
}

function collectRatchetKeys(parityDoc) {
  const out = new Set();
  const plugins = parityDoc?.plugins && typeof parityDoc.plugins === 'object' ? parityDoc.plugins : {};
  for (const [plugin, routes] of Object.entries(plugins)) {
    if (!routes || typeof routes !== 'object') continue;
    for (const [route, entry] of Object.entries(routes)) {
      if (entry?.kind === 'legacy-ratchet') out.add(`${plugin}::${route}`);
    }
  }
  return out;
}

function resolveToolNameInObject(obj, stringConsts) {
  const literalMatch = obj.match(/\bname:\s*['"`]([a-zA-Z0-9_-]+)['"`]/);
  if (literalMatch) return literalMatch[1];
  const identMatch = obj.match(/\bname:\s*([A-Za-z_$][\w$]*)\b/);
  if (identMatch && stringConsts.has(identMatch[1])) {
    return stringConsts.get(identMatch[1]);
  }
  return null;
}

function upsertToolDetail(detailsByName, detail) {
  const existing = detailsByName.get(detail.name);
  if (!existing || (!existing.outputValid && detail.outputValid)) {
    detailsByName.set(detail.name, detail);
  }
}

function scanToolSource(code, relPath, foundTools, detailsByName) {
  const cleanCode = stripCommentsPreserveStrings(code);
  const stringConsts = collectStringConstants(cleanCode);

  // 1. 结构化审计：提取通过 ctx.tools.register / defineTool 传入的工具配置对象
  const callRegex = /\b(?:tools(?:\.|\?\.)register(?:\?\.)?|defineTool)\s*\(/g;
  let match;
  while ((match = callRegex.exec(cleanCode)) !== null) {
    const obj = extractCallObject(cleanCode, match.index);
    if (!obj) continue;

    const toolName = resolveToolNameInObject(obj, stringConsts);
    if (!toolName) continue;

    foundTools.add(toolName);

    const hasOutput = /\boutput\s*:|^\s*output\s*[,}]/m.test(obj);
    let outputValid = true;
    let outputError = '';

    if (!hasOutput) {
      outputValid = false;
      outputError = '未声明 output 契约字段（DSH 要求工具必须显式声明 output { schema, render }）';
    } else {
      // 校验 output 内部定义或所指向的定义
      const outputMatch = obj.match(/\boutput\s*:\s*([^,\n}]+)/);
      const outputVal = outputMatch ? outputMatch[1].trim() : '';
      if (outputVal.startsWith('{') && !obj.includes('render')) {
        outputValid = false;
        outputError = 'output 对象字面量缺失 render 函数';
      }
    }

    upsertToolDetail(detailsByName, {
      name: toolName,
      file: relPath,
      hasOutput,
      outputValid,
      outputError,
    });
  }

  // 2. 匹配 tool('xxx', ...) 辅助函数定义 (在 omnimux/src/official/mount.js 中统一声明 output: deps.jsonOut)
  const toolHelperRegex = /\btool\s*\(\s*['"`]([a-zA-Z0-9_-]+)['"`]/g;
  let thm;
  while ((thm = toolHelperRegex.exec(cleanCode)) !== null) {
    if (!['test', 'it', 'describe'].includes(thm[1])) {
      const toolName = thm[1];
      foundTools.add(toolName);
      upsertToolDetail(detailsByName, {
        name: toolName,
        file: relPath,
        hasOutput: true,
        outputValid: true,
        viaHelper: true,
      });
    }
  }

  // 3. 匹配通用导出名 (如 workflow 批量工具与 clip 批量工具)
  const rawToolNameRegex = /name:\s*['"`](workflow_[a-z0-9_]+|canvas_[a-z0-9_]+|clip_[a-z0-9_]+|plaza_[a-z0-9_]+|plugin_[a-z0-9_]+|connector_[a-z0-9_]+|skillhub_[a-z0-9_]+)['"`]/g;
  let rm;
  while ((rm = rawToolNameRegex.exec(cleanCode)) !== null) {
    const toolName = rm[1];
    foundTools.add(toolName);
  }

  // Browser tools pass literal names to local defineTool factories.
  const declarations = /\bconst\s+([A-Za-z_]\w*)\s*=\s*\(\s*name\b[^()]*\)\s*(?::\s*\w+)?\s*=>\s*defineTool\s*\(\s*\{\s*name\s*,/g;
  for (const [, factory] of cleanCode.matchAll(declarations)) {
    const calls = new RegExp("\\b" + factory + "\\s*\\(\\s*(['\"])([\\w-]+)\\1", 'g');
    for (const [, , name] of cleanCode.matchAll(calls)) foundTools.add(name);
  }

  // 4. 匹配动态模板字面量 omnimux_${kind}_submit
  if (cleanCode.includes('omnimux_${kind}_submit')) {
    foundTools.add('omnimux_video_submit');
    foundTools.add('omnimux_image_submit');
    foundTools.add('omnimux_audio_submit');
  }
}

export function findToolNamesInSource(code) {
  const names = new Set();
  scanToolSource(code, '', names, new Map());
  return names;
}

function scanCodeRegisteredTools(pluginName) {
  const srcDir = join(PLUGINS_DIR, pluginName, 'src');
  if (!existsSync(srcDir)) return { tools: [], toolDetails: [] };

  const foundTools = new Set();
  const detailsByName = new Map();

  function walk(dir) {
    for (const file of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = join(dir, file.name);
      if (file.isDirectory()) {
        if (!ignoredSourceFolders.has(file.name)) walk(fullPath);
      } else if (isToolSource(file.name)) {
        const code = readFileSync(fullPath, 'utf-8');
        const relPath = relative(REPO_ROOT, fullPath).replace(/\\/g, '/');
        scanToolSource(code, relPath, foundTools, detailsByName);
      }
    }
  }

  walk(srcDir);
  return { tools: [...foundTools], toolDetails: [...detailsByName.values()] };
}

function isTrackedToolSource(file, mode, entries) {
  if (!mode.startsWith('100') || !file.startsWith('plugins/plugins/')) return false;
  const [, , plugin, folder, ...source] = file.split('/');
  const name = source.at(-1);
  return !plugin.startsWith('.') && folder === 'src' && name && isToolSource(name)
    && !source.slice(0, -1).some(part => ignoredSourceFolders.has(part))
    && entries.has(`plugins/plugins/${plugin}/package.json`);
}

function isTrackedRouteSource(file, mode, entries) {
  if (!mode.startsWith('100') || !file.startsWith('plugins/plugins/')) return false;
  const [, , plugin, folder, ...source] = file.split('/');
  const name = source.at(-1);
  return !plugin.startsWith('.') && folder === 'src' && name && isToolSource(name)
    && !source.slice(0, -1).some(part => ignoredRouteFolders.has(part))
    && entries.has(`plugins/plugins/${plugin}/package.json`);
}

function readJsonFromTree(tree, trackedPath) {
  if (!/^100/.test(tree.entries.get(trackedPath)?.mode || '')) return { ok: false, data: null };
  try {
    return { ok: true, data: JSON.parse(tree.readText([trackedPath]).get(trackedPath)) };
  } catch {
    return { ok: false, data: null };
  }
}

/**
 * Validate `plugin-route-tool-parity.json` structure consistently across live
 * and git-tree diff modes.
 * @param {unknown} doc
 * @returns {string | null} error message when invalid, else null
 */
export function validateRouteParityDoc(doc) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return '根节点必须为普通对象';
  }
  if (doc.version !== 1) {
    return `version 必须为 1（当前为 ${String(doc.version)}）`;
  }
  if (!doc.plugins || typeof doc.plugins !== 'object' || Array.isArray(doc.plugins)) {
    return 'plugins 必须为非数组普通对象';
  }
  return null;
}

function inventoryProblems(tree, cache, { requireDomains = false, requireParity = false } = {}) {
  if (!/^100/.test(tree.entries.get(TRACKED_INVENTORY)?.mode || '')) {
    return { problems: [`缺少工具契约清单 ${TRACKED_INVENTORY}`], ratchetKeys: new Set() };
  }
  const sources = [...tree.entries].filter(([file, { mode }]) => isTrackedToolSource(file, mode, tree.entries));
  const routeSources = [...tree.entries].filter(([file, { mode }]) => isTrackedRouteSource(file, mode, tree.entries));
  const needed = new Set();
  for (const [file, { object }] of sources) {
    if (!cache.has(object)) needed.add(file);
  }
  for (const [file, { object }] of routeSources) {
    if (!cache.has(`route:${object}`)) needed.add(file);
  }
  const hasDomains = /^100/.test(tree.entries.get(TRACKED_DOMAINS)?.mode || '');
  const hasParity = /^100/.test(tree.entries.get(TRACKED_ROUTE_PARITY)?.mode || '');
  const toRead = [TRACKED_INVENTORY, ...(hasDomains ? [TRACKED_DOMAINS] : []), ...needed];
  const texts = tree.readText(toRead);
  const registered = new Set();
  const pluginTools = new Map();
  for (const [file, { object }] of sources) {
    const plugin = file.split('/')[2];
    let names = cache.get(object);
    if (!names) {
      names = findToolNamesInSource(texts.get(file));
      cache.set(object, names);
    }
    let set = pluginTools.get(plugin);
    if (!set) {
      set = new Set();
      pluginTools.set(plugin, set);
    }
    for (const name of names) {
      registered.add(name);
      set.add(name);
    }
  }

  const implemented = new Set(parseInventoryTools(texts.get(TRACKED_INVENTORY)).tools
    .filter(tool => tool.status === 'Implemented').map(tool => tool.name));
  const problems = [
    ...[...registered].filter(name => !implemented.has(name)).map(name => `已注册但未登记为 Implemented ${name}`),
    ...[...implemented].filter(name => !registered.has(name)).map(name => `登记为 Implemented 但未注册 ${name}`),
  ];

  // Lazy-domain coverage audit when domains.js exists in tree (fail closed if deleted from base)
  if (!hasDomains) {
    if (requireDomains) problems.push(`缺少按需领域白名单真源 ${TRACKED_DOMAINS}`);
  } else {
    const resolveDomain = parseManagedDomainResolver(texts.get(TRACKED_DOMAINS));
    for (const [plugin, tools] of pluginTools) {
      const domainAudit = auditLazyDomainCoverage({ plugin, codeTools: [...tools], resolveDomain });
      problems.push(...domainAudit.errors);
    }
  }

  // Route-to-tool parity audit when registry exists in tree (fail closed if deleted or malformed)
  let ratchetKeys = new Set();
  if (!hasParity) {
    if (requireParity) problems.push(`缺少路由对齐台账 ${TRACKED_ROUTE_PARITY}`);
  } else {
    const parityRes = readJsonFromTree(tree, TRACKED_ROUTE_PARITY);
    if (!parityRes.ok) {
      problems.push(`无法解析路由对齐台账 ${TRACKED_ROUTE_PARITY}`);
    } else {
      const schemaError = validateRouteParityDoc(parityRes.data);
      if (schemaError) {
        problems.push(`路由对齐台账格式无效 ${TRACKED_ROUTE_PARITY}: ${schemaError}`);
      } else {
        const pluginRoutes = new Map();
        for (const [file, { object }] of routeSources) {
          const plugin = file.split('/')[2];
          let routes = cache.get(`route:${object}`);
          if (!routes) {
            routes = scanHttpWriteRoutesInSource(texts.get(file));
            cache.set(`route:${object}`, routes);
          }
          let set = pluginRoutes.get(plugin);
          if (!set) {
            set = new Set();
            pluginRoutes.set(plugin, set);
          }
          for (const r of routes) set.add(r);
        }
        const parityPlugins = parityRes.data.plugins;
        const allPlugins = new Set([...pluginRoutes.keys(), ...Object.keys(parityPlugins)]);
        for (const plugin of [...allPlugins].sort()) {
          const audit = auditRouteParity({
            plugin,
            scannedRoutes: [...(pluginRoutes.get(plugin) || [])].sort(),
            parityPluginMap: Object.hasOwn(parityPlugins, plugin) ? parityPlugins[plugin] : null,
            allRegisteredTools: registered,
          });
          problems.push(...audit.errors);
        }
        ratchetKeys = collectRatchetKeys(parityRes.data);
      }
    }
  }

  return { problems, ratchetKeys };
}

/**
 * Pre-existing `dsh.manifest.json#capabilities.tools` drift ratchet.
 * Drained to empty once all active plugin manifests match source registrations.
 */
export const MANIFEST_TOOLS_RATCHET = Object.freeze({})

/**
 * Audit alignment between source-registered tools and `dsh.manifest.json#capabilities.tools`.
 * @param {{
 *   plugin: string,
 *   codeTools: string[],
 *   manifest: { capabilities?: { tools?: Array<string | { name?: string }> } } | null,
 *   ratchet?: Record<string, { missing?: Set<string>, extra?: Set<string> }>,
 * }} input
 * @returns {{ errors: string[], warnings: string[], manifestToolCount: number }}
 */
export function auditManifestTools({ plugin, codeTools, manifest, ratchet = MANIFEST_TOOLS_RATCHET }) {
  const errors = []
  const warnings = []
  if (!manifest) {
    errors.push(`[${plugin}] 缺少或无法解析 dsh.manifest.json`)
    return { errors, warnings, manifestToolCount: 0 }
  }
  const declaredList = Array.isArray(manifest.capabilities?.tools) ? manifest.capabilities.tools : []
  const manifestSet = new Set(
    declaredList.map((entry) => (typeof entry === 'string' ? entry : entry?.name)).filter(Boolean),
  )
  const codeSet = new Set(codeTools)
  const pluginRatchet = ratchet?.[plugin]

  const missingInManifest = [...codeSet].filter((t) => !manifestSet.has(t)).sort()
  const extraInManifest = [...manifestSet].filter((t) => !codeSet.has(t)).sort()

  const newMissing = missingInManifest.filter((t) => !pluginRatchet?.missing?.has(t))
  const ratchetedMissing = missingInManifest.filter((t) => pluginRatchet?.missing?.has(t))
  const newExtra = extraInManifest.filter((t) => !pluginRatchet?.extra?.has(t))
  const ratchetedExtra = extraInManifest.filter((t) => pluginRatchet?.extra?.has(t))

  if (newMissing.length > 0) {
    errors.push(`[${plugin}] dsh.manifest.json#capabilities.tools 漏列已注册工具: ${newMissing.join(', ')}`)
  }
  if (newExtra.length > 0) {
    errors.push(`[${plugin}] dsh.manifest.json#capabilities.tools 包含源码未注册工具: ${newExtra.join(', ')}`)
  }
  if (ratchetedMissing.length > 0) {
    warnings.push(`[${plugin}] 存量 dsh.manifest.json 漏列工具 (${ratchetedMissing.length}): ${ratchetedMissing.join(', ')}`)
  }
  if (ratchetedExtra.length > 0) {
    warnings.push(`[${plugin}] 存量 dsh.manifest.json 多列工具 (${ratchetedExtra.length}): ${ratchetedExtra.join(', ')}`)
  }

  return { errors, warnings, manifestToolCount: manifestSet.size }
}

// 主体审计流程
async function runAudits() {
  console.log(`${colors.bold}${colors.cyan}🚀 启动 OmniMux 全量插件 Agent 工具与双面交付静态扫描${colors.reset}`);
  
  const plugins = getPluginList();
  log.info(`检测到插件总数: ${plugins.length} 个`);

  let totalErrors = 0;
  let totalWarnings = 0;

  // 1. 文档契约检查
  log.header('Dimension D: 文档契约与代码真源一致性 (Inventory Document Parity)');
  const inventoryPath = join(REPO_ROOT, INVENTORY_PATH);
  const inventoryTools = existsSync(inventoryPath)
    ? parseInventoryTools(readFileSync(inventoryPath, 'utf-8')).tools
    : null;
  if (!inventoryTools) {
    log.fail(`Inventory document not found at ${inventoryPath}`);
    totalErrors++;
  } else {
    log.pass(`成功加载清单契约文档，共包含 ${inventoryTools.length} 条工具条目`);
  }

  const inventoryImplementedMap = new Map();
  const inventoryPlannedMap = new Map();
  for (const t of inventoryTools || []) {
    if (t.status === 'Implemented') {
      inventoryImplementedMap.set(t.name, t);
    } else if (t.status === 'Planned') {
      inventoryPlannedMap.set(t.name, t);
    }
  }

  // 2. 逐插件进行代码扫描与双向审计
  log.header('Dimension A & B & C: 插件代码与双面交付能力审计');

  const routeParityPath = join(REPO_ROOT, ROUTE_PARITY_PATH);
  let routeParityDoc = null;
  if (!existsSync(routeParityPath)) {
    log.fail(`缺少路由对齐台账: ${routeParityPath}`);
    totalErrors++;
  } else {
    try {
      const parsedDoc = JSON.parse(readFileSync(routeParityPath, 'utf-8'));
      const schemaError = validateRouteParityDoc(parsedDoc);
      if (schemaError) {
        log.fail(`路由对齐台账格式无效: ${routeParityPath} (${schemaError})`);
        totalErrors++;
      } else {
        routeParityDoc = parsedDoc;
        log.pass('成功加载路由与工具对齐台账 plugin-route-tool-parity.json');
      }
    } catch (err) {
      log.fail(`路由对齐台账解析失败: ${err.message}`);
      totalErrors++;
    }
  }

  const domainsFilePath = join(REPO_ROOT, DOMAINS_PATH);
  const resolveDomain = existsSync(domainsFilePath)
    ? parseManagedDomainResolver(readFileSync(domainsFilePath, 'utf-8'))
    : () => null;
  if (!existsSync(domainsFilePath)) {
    log.fail(`缺少按需领域白名单真源: ${domainsFilePath}`);
    totalErrors++;
  }

  const allDiscoveredTools = new Map();
  const pluginToolsMap = new Map();
  const pluginRoutesMap = new Map();

  for (const plugin of plugins) {
    const pluginDir = join(PLUGINS_DIR, plugin);
    const pkgPath = join(pluginDir, 'package.json');
    if (!existsSync(pkgPath)) continue;

    const { tools: codeTools, toolDetails } = scanCodeRegisteredTools(plugin);
    pluginToolsMap.set(plugin, codeTools);
    pluginRoutesMap.set(plugin, scanCodeHttpWriteRoutes(plugin));
    
    for (const t of codeTools) {
      allDiscoveredTools.set(t, plugin);
    }

    const unrecordedInDoc = codeTools.filter((t) => !inventoryImplementedMap.has(t));

    console.log(`\n📦 ${colors.bold}[${plugin}]${colors.reset}`);
    log.info(`代码已实装工具 (${codeTools.length} 个): ${codeTools.join(', ') || '(none)'}`);

    // A. 注入与依赖规范检查
    const srcIndex = join(pluginDir, 'src/index.js');
    const srcIndexTs = join(pluginDir, 'src/index.ts');
    const srcHost = join(pluginDir, 'src/host.ts');
    const entryFile = existsSync(srcIndex) ? srcIndex : (existsSync(srcIndexTs) ? srcIndexTs : (existsSync(srcHost) ? srcHost : null));
    
    if (entryFile && codeTools.length > 0) {
      const entryContent = readFileSync(entryFile, 'utf-8');
      if (!entryContent.includes("'tools'") && !entryContent.includes('"tools"') && !entryContent.includes('tools')) {
        log.warn(`[${plugin}] 注册了 Agent 工具，但未在 inject 中显式声明 'tools' 依赖`);
        totalWarnings++;
      } else {
        log.pass(`[${plugin}] inject 契约已完整声明 'tools'`);
      }
    }

    // C. 工具 output 契约静态校验 (DSH Tool Output Contract Guard)
    let pluginOutputErrors = 0;
    for (const detail of toolDetails) {
      if (!detail.hasOutput) {
        log.fail(`[${plugin}] 工具 "${detail.name}" 致命错误: 未声明 output 契约字段！(${detail.file})`);
        totalErrors++;
        pluginOutputErrors++;
      } else if (!detail.outputValid) {
        log.fail(`[${plugin}] 工具 "${detail.name}" 致命错误: ${detail.outputError} (${detail.file})`);
        totalErrors++;
        pluginOutputErrors++;
      }
    }
    if (pluginOutputErrors === 0 && toolDetails.length > 0) {
      log.pass(`[${plugin}] 实装工具 (${toolDetails.length} 个) 100% 具备合法 output 契约`);
    }

    // D. 检查未登记工具
    if (unrecordedInDoc.length > 0) {
      log.fail(`[${plugin}] 发现代码已实现但未在 inventory.md 登记为 Implemented 的工具: ${unrecordedInDoc.join(', ')}`);
      totalErrors++;
    } else if (codeTools.length > 0) {
      log.pass(`[${plugin}] 实装工具与 inventory.md 登记 100% 对齐`);
    }

    // E. dsh.manifest.json#capabilities.tools 与源码注册工具对齐校验
    const manifestPath = join(pluginDir, 'dsh.manifest.json');
    if (existsSync(manifestPath)) {
      let manifest = null;
      try {
        manifest = JSON.parse(readFileSync(manifestPath, 'utf-8'));
      } catch (err) {
        log.fail(`[${plugin}] dsh.manifest.json 解析失败: ${err.message}`);
        totalErrors++;
      }
      if (manifest) {
        const manifestAudit = auditManifestTools({ plugin, codeTools, manifest });
        for (const msg of manifestAudit.errors) {
          log.fail(msg);
          totalErrors++;
        }
        for (const msg of manifestAudit.warnings) {
          log.warn(msg);
          totalWarnings++;
        }
        if (manifestAudit.errors.length === 0 && manifestAudit.warnings.length === 0) {
          log.pass(`[${plugin}] dsh.manifest.json 工具清单 (${manifestAudit.manifestToolCount} 个) 与源码 100% 对齐`);
        }
      }
    }

    // F. 垂直插件按需领域覆盖校验（防止新工具逃逸到首轮常驻列表）
    if (codeTools.length > 0 && existsSync(domainsFilePath)) {
      const domainAudit = auditLazyDomainCoverage({ plugin, codeTools, resolveDomain });
      for (const msg of domainAudit.errors) {
        log.fail(msg);
        totalErrors++;
      }
      if (domainAudit.errors.length === 0) {
        log.pass(`[${plugin}] 全部工具已归入按需受管域或显式核心豁免集合`);
      }
    }
  }

  // B.2 HTTP 写/动作路由 ↔ Agent 工具 / UI-Only 对齐检查 (Dimension B)
  log.header('Dimension B: HTTP 写/动作路由与 Agent 工具双面交付审计');
  let totalRoutes = 0;
  let totalRatchetRoutes = 0;
  if (routeParityDoc) {
    const allRegisteredTools = new Set(allDiscoveredTools.keys());
    const allRoutePlugins = new Set([...pluginRoutesMap.keys(), ...Object.keys(routeParityDoc.plugins)]);
    for (const plugin of [...allRoutePlugins].sort()) {
      const scannedRoutes = pluginRoutesMap.get(plugin) || [];
      totalRoutes += scannedRoutes.length;
      const parityPluginMap = routeParityDoc.plugins[plugin] || null;
      if (scannedRoutes.length === 0 && !parityPluginMap) continue;
      const audit = auditRouteParity({
        plugin,
        scannedRoutes,
        parityPluginMap,
        allRegisteredTools,
      });
      totalRatchetRoutes += audit.ratchetRoutes.length;
      for (const msg of audit.errors) {
        log.fail(msg);
        totalErrors++;
      }
      if (audit.ratchetRoutes.length > 0) {
        log.warn(`[${plugin}] 存量未审计 HTTP 路由 (legacy-ratchet): ${audit.ratchetRoutes.length} 条`);
        totalWarnings += audit.ratchetRoutes.length;
      } else if (audit.errors.length === 0 && scannedRoutes.length > 0) {
        log.pass(`[${plugin}] HTTP 写/动作路由 (${scannedRoutes.length} 条) 已 100% 完成工具映射或显式 ui-only 豁免`);
      }
    }
  }

  // D.2 反向检查：文档登记为 Implemented 但源码未注册的幽灵工具
  const phantomInDoc = [...inventoryImplementedMap.keys()].filter((t) => !allDiscoveredTools.has(t)).sort();
  if (phantomInDoc.length > 0) {
    log.fail(`inventory.md 登记为 Implemented 但源码未注册的工具 (${phantomInDoc.length}): ${phantomInDoc.join(', ')}`);
    totalErrors++;
  }

  // 3. 统计汇总与门禁判定
  log.header('全量插件 Agent 工具统计汇总');
  console.log(`- 真实扫描代码已实装工具数: ${colors.bold}${allDiscoveredTools.size}${colors.reset} 个`);
  console.log(`- 契约文档 Implemented 工具数: ${colors.bold}${inventoryImplementedMap.size}${colors.reset} 个`);
  console.log(`- 契约文档 Planned 待实现工具数: ${colors.bold}${inventoryPlannedMap.size}${colors.reset} 个`);
  console.log(`- 已扫描 HTTP 写/动作路由数: ${colors.bold}${totalRoutes}${colors.reset} 条 (legacy-ratchet: ${totalRatchetRoutes} 条)`);

  console.log('\n----------------------------------------');
  if (totalErrors > 0) {
    log.fail(`门禁检查失败: 发现 ${totalErrors} 个错误, ${totalWarnings} 个警告`);
    process.exit(1);
  } else if (totalWarnings > 0) {
    log.warn(`门禁检查通过 (带警告): 0 个阻断错误, ${totalWarnings} 个可优化项`);
    process.exit(0);
  } else {
    log.pass(`门禁检查 100% 完美通过: 0 错误, 0 警告！全部插件契约与代码对齐`);
    process.exit(0);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    runAudits().catch(error => {
      console.error(error.message);
      process.exitCode = 1;
    });
  } else {
    try {
      const { base, head } = compareDocTrees(args);
      const cache = new Map();
      const baseHasDomains = /^100/.test(base.entries.get(TRACKED_DOMAINS)?.mode || '');
      const baseHasParity = /^100/.test(base.entries.get(TRACKED_ROUTE_PARITY)?.mode || '');
      const baseResult = inventoryProblems(base, cache, { requireDomains: baseHasDomains, requireParity: baseHasParity });
      const headResult = inventoryProblems(head, cache, { requireDomains: baseHasDomains, requireParity: baseHasParity });
      const headProblems = [...headResult.problems];
      // Prevent adding new legacy-ratchet route exemptions when the parity registry already exists on base.
      if (baseHasParity) {
        for (const key of headResult.ratchetKeys) {
          if (!baseResult.ratchetKeys.has(key)) {
            const sepIdx = key.indexOf('::');
            const plugin = sepIdx >= 0 ? key.slice(0, sepIdx) : key;
            const route = sepIdx >= 0 ? key.slice(sepIdx + 2) : '';
            headProblems.push(`[${plugin}] 禁止新增 legacy-ratchet 路由豁免: ${route}（须直接配齐工具或附 >=${MIN_UI_ONLY_REASON_CHARS} 字理由登记为 ui-only）`);
          }
        }
      }
      process.exitCode = reportDocDelta('工具清单', new Set(baseResult.problems), headProblems);
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
