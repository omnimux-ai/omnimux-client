#!/usr/bin/env node
/**
 * @file scripts/registry-tool.mjs
 * OmniMux 插件注册表自动化编译、反查校验与极速查询 CLI（主仓库自包含版）
 *
 * 用法:
 *   node scripts/registry-tool.mjs build          # 聚合 plugins/* 的 dsh.manifest.json -> plugins.registry.json
 *   node scripts/registry-tool.mjs verify         # 静态反查代码防漂移 (入口/工具名/Schema)
 *   node scripts/registry-tool.mjs query <kw>     # Agent 极速查询匹配 (按工具名/标签/描述)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const REGISTRY_FILE = path.join(ROOT_DIR, 'plugins.registry.json');
const SCHEMA_FILE = path.join(ROOT_DIR, 'schemas', 'dsh-plugin.schema.json');

const SEARCH_DIRS = [
  'plugins'
];

/**
 * 递归收集所有插件的 dsh.manifest.json
 */
export function collectManifests(rootDir = ROOT_DIR) {
  const manifests = [];
  for (const baseRel of SEARCH_DIRS) {
    const fullBase = path.join(rootDir, baseRel);
    if (!fs.existsSync(fullBase)) continue;

    const entries = fs.readdirSync(fullBase, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.name.startsWith('.')) {
        const pluginDir = path.join(fullBase, entry.name);
        const manifestPath = path.join(pluginDir, 'dsh.manifest.json');
        if (fs.existsSync(manifestPath)) {
          try {
            const raw = fs.readFileSync(manifestPath, 'utf8');
            const data = JSON.parse(raw);
            data.path = path.relative(rootDir, pluginDir).split(path.sep).join('/');
            manifests.push(data);
          } catch (e) {
            console.error(`[Error] Failed to parse manifest at: ${manifestPath}: ${e.message}`);
          }
        }
      }
    }
  }
  return manifests;
}

function readPreviousRegistry(registryFile = REGISTRY_FILE) {
  try {
    return JSON.parse(fs.readFileSync(registryFile, 'utf8'));
  } catch {
    return null;
  }
}

function withoutUpdatedAt(registry) {
  const { updatedAt, ...rest } = registry;
  return rest;
}

export function compileRegistryContent(manifests) {
  let totalTools = 0;
  let totalSeams = 0;
  for (const m of manifests) {
    totalTools += m.capabilities?.tools?.length || 0;
    totalSeams += m.capabilities?.seamsProvided?.length || 0;
  }

  const tierOrder = {
    'tier-0-hub': 0,
    'tier-1-app': 1,
    'tier-2-vertical': 2,
    'tier-3-personal': 3,
    'tier-4-archived': 4
  };

  const sorted = [...manifests].sort((a, b) => {
    const ta = tierOrder[a.tier] ?? 99;
    const tb = tierOrder[b.tier] ?? 99;
    if (ta !== tb) return ta - tb;
    return String(a.id || '').localeCompare(String(b.id || ''));
  });

  return {
    schemaVersion: '1.0.0',
    topology: {
      tiers: [
        {
          tierId: 'tier-0-hub',
          name: '基础设施与执行Hub',
          rootDirectory: 'plugins/omnimux',
          description: '提供全局身份认证、多模态媒体路由、抓取服务与埋点基础设施'
        },
        {
          tierId: 'tier-1-app',
          name: '官方一级商业应用',
          rootDirectory: 'plugins/omnimux-*',
          description: 'OmniMux 核心一级功能矩阵：市场、工作流、资产库、商品库、灵感社区与社媒工作台'
        },
        {
          tierId: 'tier-2-vertical',
          name: '垂直业务套件',
          rootDirectory: 'plugins/omnimux-video',
          description: '垂直生产力套件：本地 FFmpeg 视频处理与视频理解计算引擎'
        }
      ],
      summary: {
        totalPlugins: sorted.length,
        totalTools,
        totalSeams
      }
    },
    plugins: sorted
  };
}

/**
 * 编译并生成全局 plugins.registry.json
 */
export function buildRegistry({ rootDir = ROOT_DIR, registryFile = REGISTRY_FILE } = {}) {
  const manifests = collectManifests(rootDir);
  const content = compileRegistryContent(manifests);

  // 生成物要可重复：内容没变时保留原 updatedAt，只让真实内容变化推进时间。
  // 需要固定时间戳的构建可以显式传 OMNIMUX_REGISTRY_UPDATED_AT。
  const previous = readPreviousRegistry(registryFile);
  const unchanged = previous && JSON.stringify(withoutUpdatedAt(previous)) === JSON.stringify(content);
  const updatedAt = unchanged && typeof previous.updatedAt === 'string'
    ? previous.updatedAt
    : (process.env.OMNIMUX_REGISTRY_UPDATED_AT || new Date().toISOString());
  const registry = {
    schemaVersion: content.schemaVersion,
    updatedAt,
    topology: content.topology,
    plugins: content.plugins
  };

  fs.writeFileSync(registryFile, JSON.stringify(registry, null, 2), 'utf8');
  console.log(`✅ [Registry Build] Compiled ${content.plugins.length} plugins (${content.topology.summary.totalTools} tools, ${content.topology.summary.totalSeams} seams) into ${path.basename(registryFile)}`);
  return registry;
}

/**
 * 递归获取目录下所有真实源码与文档文本（排除 dsh.manifest.json 自身与构建产物，防止自循环匹配）
 */
function getSourceText(dir) {
  let combined = '';
  if (!fs.existsSync(dir)) return combined;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!['node_modules', 'dist', 'lib', '.git'].includes(entry.name)) {
        combined += '\n' + getSourceText(full);
      }
    } else if (
      entry.isFile()
      && entry.name !== 'dsh.manifest.json'
      && entry.name !== 'plugins.registry.json'
      && /\.(js|ts|jsx|tsx|json|yml|yaml|md)$/.test(entry.name)
    ) {
      try {
        combined += '\n' + fs.readFileSync(full, 'utf8');
      } catch {}
    }
  }
  return combined;
}

/**
 * 静态反查代码防漂移校验
 */
export function verifyAntiDrift({ rootDir = ROOT_DIR, registryFile = REGISTRY_FILE } = {}) {
  const manifests = collectManifests(rootDir);
  const errors = [];
  const warnings = [];

  for (const m of manifests) {
    const pluginDir = path.join(rootDir, m.path);

    // 1. 校验必填字段
    if (!m.id || !m.name || !m.tier || !m.path || !m.entrypoint || !m.status) {
      errors.push(`[${m.id || 'unknown'}] Missing mandatory fields (id, name, tier, path, entrypoint, status).`);
      continue;
    }

    // 2. 校验入口文件
    const entryFile = path.join(pluginDir, m.entrypoint);
    if (m.status !== 'archived' && !fs.existsSync(entryFile)) {
      errors.push(`[${m.id}] Missing entrypoint file: ${m.entrypoint} (at ${entryFile})`);
    }

    // 3. 校验 package.json 一致性（名称与版本）
    const pkgPath = path.join(pluginDir, 'package.json');
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        if (pkg.name && pkg.name !== m.name) {
          warnings.push(`[${m.id}] Name mismatch: manifest has '${m.name}', package.json has '${pkg.name}'`);
        }
        if (pkg.version && m.version && pkg.version !== m.version) {
          errors.push(`[${m.id}] Version mismatch: manifest has '${m.version}', package.json has '${pkg.version}'`);
        }
      } catch {}
    }

    // 4. 静态扫描检查声明的 tools 是否在真实源码或文档中存在（不自匹配 dsh.manifest.json）
    if (m.capabilities?.tools && m.capabilities.tools.length > 0) {
      const codeText = getSourceText(pluginDir);
      for (const tool of m.capabilities.tools) {
        if (!codeText.includes(tool.name)) {
          errors.push(`[${m.id}] Tool '${tool.name}' declared in manifest but not found in plugin source/docs!`);
        }
      }
    }
  }

  // 5. 校验 plugins.registry.json 与当前 manifests 一致
  const previous = readPreviousRegistry(registryFile);
  const expected = compileRegistryContent(manifests);
  if (!previous) {
    errors.push(`Missing compiled registry file: ${path.relative(rootDir, registryFile)}`);
  } else if (JSON.stringify(withoutUpdatedAt(previous)) !== JSON.stringify(expected)) {
    errors.push(`${path.basename(registryFile)} is out of sync with plugin dsh.manifest.json files; run registry:build`);
  }

  return { ok: errors.length === 0, errors, warnings, checked: manifests.length };
}

/**
 * Agent 极速查询 CLI
 */
export function queryRegistry(query) {
  if (!fs.existsSync(REGISTRY_FILE)) {
    buildRegistry();
  }
  const registry = JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf8'));
  const q = (query || '').toLowerCase().trim();

  if (!q) {
    console.log(JSON.stringify(registry.topology, null, 2));
    return;
  }

  const results = [];
  for (const p of registry.plugins) {
    let score = 0;
    const matchReasons = [];

    // 精确匹配 ID
    if (p.id.toLowerCase() === q || p.name.toLowerCase() === q) {
      score += 100;
      matchReasons.push('id/name match');
    } else if (p.id.toLowerCase().includes(q) || p.name.toLowerCase().includes(q)) {
      score += 30;
      matchReasons.push('id/name partial match');
    }

    // 匹配 Tools
    const matchedTools = (p.capabilities?.tools || []).filter(t => 
      t.name.toLowerCase().includes(q) || t.summary.toLowerCase().includes(q)
    );
    if (matchedTools.length > 0) {
      score += 50 * matchedTools.length;
      matchReasons.push(`tools match: [${matchedTools.map(t => t.name).join(', ')}]`);
    }

    // 匹配 Seams
    const matchedSeams = (p.capabilities?.seamsProvided || []).filter(s => 
      s.name.toLowerCase().includes(q)
    );
    if (matchedSeams.length > 0) {
      score += 40;
      matchReasons.push(`seams provided match: [${matchedSeams.map(s => s.name).join(', ')}]`);
    }

    // 匹配 Tags
    if ((p.tags || []).some(t => t.toLowerCase().includes(q))) {
      score += 20;
      matchReasons.push('tag match');
    }

    // 匹配 Description
    if (p.description && p.description.toLowerCase().includes(q)) {
      score += 10;
      matchReasons.push('description match');
    }

    if (score > 0) {
      results.push({
        id: p.id,
        tier: p.tier,
        path: p.path,
        entrypoint: p.entrypoint,
        status: p.status,
        score,
        matchReasons,
        tools: (p.capabilities?.tools || []).map(t => t.name),
        seamsProvided: (p.capabilities?.seamsProvided || []).map(s => s.name),
        description: p.description
      });
    }
  }

  results.sort((a, b) => b.score - a.score);
  console.log(JSON.stringify(results, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const command = process.argv[2] || 'build';
  const arg = process.argv[3];

  if (command === 'build') {
    buildRegistry();
  } else if (command === 'verify') {
    console.log('🔍 [Registry Verify] Starting code-to-manifest anti-drift audit...');
    const result = verifyAntiDrift();
    if (result.warnings.length > 0) {
      console.warn('⚠️  Warnings:');
      result.warnings.forEach(w => console.warn(`  - ${w}`));
    }
    if (!result.ok) {
      console.error('❌ Anti-drift validation failed:');
      result.errors.forEach(e => console.error(`  - ${e}`));
      process.exit(1);
    }
    console.log(`✅ Anti-drift verification passed! All ${result.checked} plugins are consistent.`);
  } else if (command === 'query') {
    queryRegistry(arg);
  } else {
    console.log(`
OmniMux DSH Plugin Registry Tool

Commands:
  build             Aggregate all manifests into plugins.registry.json
  verify            Run anti-drift verification on all plugins
  query <keyword>   Fast match plugins/tools by keyword for AI Agents
  `);
  }
}
