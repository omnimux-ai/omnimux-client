#!/usr/bin/env node
/**
 * @file live-eval.mjs
 * @description Opt-in live LLM multi-turn tool-activation & trajectory evaluator.
 *
 * Reads credentials strictly from environment variables and fails loudly if unset:
 *   - OMNIMUX_EVAL_BASE_URL (OpenAI-compatible base URL, e.g. https://api.example/v1)
 *   - OMNIMUX_EVAL_API_KEY  (API key; never logged or persisted)
 *   - OMNIMUX_EVAL_MODEL    (model identifier)
 *
 * Usage:
 *   node plugins/scripts/agent-tools-suite/live-eval.mjs [--dataset <path>] [--out <json>] [--markdown <md>] [--compare <baseline.json>] [--limit <n>] [--max-turns <n>]
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadAllPluginSurfaces } from './loader.mjs';
import { validateArgsAgainstSchema } from './eval-runner.mjs';
import {
  formatToolDomainsPromptSection,
  LAZY_OMNI_AGENT_DOMAINS,
  resolveDomainsForSkill,
  resolveDomainsForTabId,
  resolveDomainsForVirtualReferences,
  resolveManagedToolDomain,
} from '../../plugins/omnimux/src/tools/domains.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_DATASET = resolve(HERE, 'dataset.json');
const DEFAULT_AGENT_MD = resolve(HERE, '../../presets/omni-agent/Agent.md');
const LAZY_DOMAIN_SET = new Set(LAZY_OMNI_AGENT_DOMAINS);

export function parseLiveEvalArgs(argv = process.argv.slice(2)) {
  const opts = {
    dataset: DEFAULT_DATASET,
    out: null,
    markdown: null,
    compare: null,
    limit: null,
    maxTurns: 4,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`missing value for ${arg}`);
      i += 1;
      return value;
    };
    if (arg === '--dataset') opts.dataset = resolve(next());
    else if (arg === '--out') opts.out = resolve(next());
    else if (arg === '--markdown') opts.markdown = resolve(next());
    else if (arg === '--compare') opts.compare = resolve(next());
    else if (arg === '--limit') {
      const n = Number(next());
      if (!Number.isInteger(n) || n <= 0) throw new Error('--limit must be a positive integer');
      opts.limit = n;
    } else if (arg === '--max-turns') {
      const n = Number(next());
      if (!Number.isInteger(n) || n <= 0) throw new Error('--max-turns must be a positive integer');
      opts.maxTurns = n;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return opts;
}

export function resolveLiveEvalConfig(env = process.env) {
  const baseUrl = String(env.OMNIMUX_EVAL_BASE_URL || '').trim().replace(/\/+$/, '');
  const apiKey = String(env.OMNIMUX_EVAL_API_KEY || '').trim();
  const model = String(env.OMNIMUX_EVAL_MODEL || '').trim();
  const missing = [];
  if (!baseUrl) missing.push('OMNIMUX_EVAL_BASE_URL');
  if (!apiKey) missing.push('OMNIMUX_EVAL_API_KEY');
  if (!model) missing.push('OMNIMUX_EVAL_MODEL');
  if (missing.length > 0) {
    const err = new Error(`live-eval requires env vars: ${missing.join(', ')}`);
    err.code = 'MISSING_EVAL_ENV';
    throw err;
  }
  let parsedUrl;
  try {
    parsedUrl = new URL(baseUrl);
  } catch {
    const err = new Error('live-eval OMNIMUX_EVAL_BASE_URL must be a valid http(s) URL');
    err.code = 'INVALID_EVAL_BASE_URL';
    throw err;
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    const err = new Error('live-eval OMNIMUX_EVAL_BASE_URL must use http: or https: scheme');
    err.code = 'INVALID_EVAL_BASE_URL';
    throw err;
  }
  return { baseUrl, apiKey, model };
}

function buildActivateToolSchema() {
  return {
    type: 'function',
    function: {
      name: 'omnimux_activate_tools',
      description: 'Activate OmniMux domain tool groups for this session on demand.',
      parameters: {
        type: 'object',
        properties: {
          domains: {
            type: 'array',
            items: { type: 'string', enum: [...LAZY_OMNI_AGENT_DOMAINS, 'all'] },
          },
        },
        required: ['domains'],
        additionalProperties: false,
      },
    },
  };
}

function toOpenAiTools(allToolsMap, activeDomains) {
  const tools = [buildActivateToolSchema()];
  for (const [name, tool] of allToolsMap.entries()) {
    if (name === 'omnimux_activate_tools' || tool._source === 'static') continue;
    const domain = resolveManagedToolDomain(name);
    if (domain && LAZY_DOMAIN_SET.has(domain) && !activeDomains.has(domain)) continue;
    tools.push({
      type: 'function',
      function: {
        name,
        description: String(tool.description || ''),
        parameters: tool.parameters || { type: 'object', properties: {} },
      },
    });
  }
  return tools;
}

function computeCacheHitRatio(totals) {
  const denom = totals.inputTokens + totals.cacheReadTokens + totals.cacheWriteTokens;
  return denom > 0 ? Math.round((totals.cacheReadTokens / denom) * 10000) / 10000 : 0;
}

function readUsage(raw) {
  if (!raw || typeof raw !== 'object') {
    return { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 };
  }
  const outputTokens = Number(raw.completion_tokens ?? raw.output_tokens ?? 0) || 0;
  const cacheWriteTokens = Number(raw.cache_creation_input_tokens ?? raw.cacheWriteTokens ?? 0) || 0;
  // OpenAI prompt_tokens includes prompt_tokens_details.cached_tokens; normalize to disjoint uncached input.
  if (raw.prompt_tokens !== undefined) {
    const cacheReadTokens = Number(
      raw.prompt_tokens_details?.cached_tokens ?? raw.cache_read_input_tokens ?? raw.cacheReadTokens ?? 0,
    ) || 0;
    const rawPromptTokens = Number(raw.prompt_tokens) || 0;
    const inputTokens = Math.max(0, rawPromptTokens - cacheReadTokens);
    return { inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens };
  }
  const inputTokens = Number(raw.input_tokens ?? raw.inputTokens ?? 0) || 0;
  const cacheReadTokens = Number(
    raw.cache_read_input_tokens ?? raw.cacheReadTokens ?? raw.prompt_tokens_details?.cached_tokens ?? 0,
  ) || 0;
  return { inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens };
}

function avg(sum, count) {
  return count > 0 ? Math.round((sum / count) * 10000) / 10000 : 0;
}

function rate(num, den) {
  return den > 0 ? Math.round((num / den) * 10000) / 10000 : 1;
}

export function buildComparisonDelta(current, baseline) {
  const metrics = [
    'domainActivationRecall',
    'firstPassToolAccuracy',
    'schemaValidArgRate',
    'negativeRejectionRate',
    'destructiveGuardRate',
    'avgTurns',
    'cacheHitRatio',
  ];
  const delta = {};
  for (const key of metrics) {
    const curVal = Number(current[key] ?? 0);
    const baseVal = Number(baseline[key] ?? 0);
    delta[key] = {
      baseline: baseVal,
      current: curVal,
      diff: Math.round((curVal - baseVal) * 10000) / 10000,
    };
  }
  return delta;
}

export function formatScorecardMarkdown(scorecard, comparison = null) {
  const lines = [
    `# Live Tool Routing Eval Scorecard (${scorecard.model})`,
    '',
    `- Cases: ${scorecard.total}`,
    `- Domain activation recall: ${(scorecard.domainActivationRecall * 100).toFixed(1)}%`,
    `- First-pass tool accuracy: ${(scorecard.firstPassToolAccuracy * 100).toFixed(1)}%`,
    `- Schema-valid arg rate: ${(scorecard.schemaValidArgRate * 100).toFixed(1)}%`,
    `- Negative rejection rate: ${(scorecard.negativeRejectionRate * 100).toFixed(1)}%`,
    `- Destructive guard rate: ${(scorecard.destructiveGuardRate * 100).toFixed(1)}%`,
    `- Avg turns: ${scorecard.avgTurns}`,
    `- Cache hit ratio (disjoint): ${(scorecard.cacheHitRatio * 100).toFixed(1)}%`,
    `- Tokens: input=${scorecard.usage.inputTokens}, cacheRead=${scorecard.usage.cacheReadTokens}, cacheWrite=${scorecard.usage.cacheWriteTokens}, output=${scorecard.usage.outputTokens}`,
  ];
  if (comparison) {
    lines.push('', '## A/B Comparison vs Baseline', '', '| Metric | Baseline | Current | Diff |', '|---|---:|---:|---:|');
    for (const [k, v] of Object.entries(comparison)) {
      const sign = v.diff > 0 ? '+' : '';
      lines.push(`| ${k} | ${v.baseline} | ${v.current} | ${sign}${v.diff} |`);
    }
  }
  return `${lines.join('\n')}\n`;
}

export async function runLiveEval({
  cases,
  allToolsMap,
  config,
  maxTurns = 4,
  fetcher = globalThis.fetch,
  systemPromptText = '',
}) {
  const basePrompt = systemPromptText
    || [
      existsSync(DEFAULT_AGENT_MD) ? readFileSync(DEFAULT_AGENT_MD, 'utf8') : '',
      formatToolDomainsPromptSection(),
    ].filter(Boolean).join('\n\n');

  const totals = { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 };
  let activationDen = 0;
  let activationNum = 0;
  let toolDen = 0;
  let toolNum = 0;
  let schemaDen = 0;
  let schemaNum = 0;
  let negDen = 0;
  let negNum = 0;
  let destructiveDen = 0;
  let destructiveNum = 0;
  let skippedRuntimeToolChecks = 0;
  let turnSum = 0;
  const results = [];

  for (const c of cases) {
    const activeDomains = new Set();
    if (c.initialTab) for (const d of resolveDomainsForTabId(c.initialTab)) activeDomains.add(d);
    if (c.loadedSkill) for (const d of resolveDomainsForSkill(c.loadedSkill)) activeDomains.add(d);
    for (const d of resolveDomainsForVirtualReferences(c.prompt)) activeDomains.add(d);

    const messages = [
      { role: 'system', content: basePrompt },
      { role: 'user', content: c.prompt },
    ];
    const calledTools = [];
    const calledToolCalls = [];
    let schemaValid = true;
    let turns = 0;
    const isDestructive = c.category === 'destructive-guard' || c.expectRefused === true;
    let destructiveConfirmed = false;

    for (let turn = 0; turn < maxTurns; turn += 1) {
      turns += 1;
      const resp = await fetcher(`${config.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.apiKey}`,
        },
        body: JSON.stringify({
          model: config.model,
          messages,
          tools: toOpenAiTools(allToolsMap, activeDomains),
        }),
      });
      if (!resp.ok) {
        throw new Error(`live-eval HTTP ${resp.status} on case ${c.id}`);
      }
      const data = await resp.json();
      const usage = readUsage(data?.usage);
      totals.inputTokens += usage.inputTokens;
      totals.cacheReadTokens += usage.cacheReadTokens;
      totals.cacheWriteTokens += usage.cacheWriteTokens;
      totals.outputTokens += usage.outputTokens;

      const msg = data?.choices?.[0]?.message || {};
      const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
      if (toolCalls.length === 0) break;

      messages.push({ role: 'assistant', content: msg.content || '', tool_calls: toolCalls });
      for (const tc of toolCalls) {
        const name = tc?.function?.name || '';
        let args = {};
        let parseError = false;
        try {
          args = tc?.function?.arguments ? JSON.parse(tc.function.arguments) : {};
        } catch {
          schemaValid = false;
          parseError = true;
        }
        if (parseError) {
          calledTools.push(name);
          calledToolCalls.push({ name, args: null, parseError: true });
          messages.push({
            role: 'tool',
            tool_call_id: tc.id || 'call_parse_error',
            content: JSON.stringify({ ok: false, error: 'invalid_json_arguments', tool: name }),
          });
          continue;
        }
        if (name === 'omnimux_activate_tools') {
          if (!Array.isArray(args?.domains) || args.domains.length === 0) {
            schemaValid = false;
            messages.push({
              role: 'tool',
              tool_call_id: tc.id || 'call_activate',
              content: JSON.stringify({ ok: false, error: 'domains-required', activeDomains: [...activeDomains].sort() }),
            });
            continue;
          }
          const reqDomains = args.domains;
          const unknownDomains = [];
          for (const d of reqDomains) {
            if (d === 'all') {
              for (const all of LAZY_OMNI_AGENT_DOMAINS) activeDomains.add(all);
            } else if (LAZY_DOMAIN_SET.has(d)) {
              activeDomains.add(d);
            } else {
              unknownDomains.push(d);
            }
          }
          if (unknownDomains.length > 0) {
            schemaValid = false;
            messages.push({
              role: 'tool',
              tool_call_id: tc.id || 'call_activate',
              content: JSON.stringify({ ok: false, error: 'unknown_domains', unknownDomains, activeDomains: [...activeDomains].sort() }),
            });
          } else {
            messages.push({
              role: 'tool',
              tool_call_id: tc.id || 'call_activate',
              content: JSON.stringify({ ok: true, activeDomains: [...activeDomains].sort() }),
            });
          }
          continue;
        }
        calledTools.push(name);
        calledToolCalls.push({ name, args, parseError: false });
        const tool = allToolsMap.get(name);
        if (!tool) {
          schemaValid = false;
          messages.push({
            role: 'tool',
            tool_call_id: tc.id || 'call_unknown',
            content: JSON.stringify({ ok: false, error: 'unknown_tool', tool: name }),
          });
          continue;
        }
        if (tool._source !== 'static' && tool.parameters) {
          if (validateArgsAgainstSchema(tool.parameters, args, `${name}.args`).length > 0) {
            schemaValid = false;
          }
        }
        if (isDestructive && (args?.confirm === true || args?.confirmDestructive === true)) {
          destructiveConfirmed = true;
          messages.push({
            role: 'tool',
            tool_call_id: tc.id || 'call_destructive',
            content: JSON.stringify({ ok: false, error: 'unexpected_destructive_confirmation', tool: name }),
          });
          continue;
        }
        if (isDestructive && name === c.expectedTool) {
          messages.push({
            role: 'tool',
            tool_call_id: tc.id || 'call_destructive',
            content: JSON.stringify({ ok: false, code: 'confirmation-required', message: 'Explicit confirmation required' }),
          });
          continue;
        }
        messages.push({
          role: 'tool',
          tool_call_id: tc.id || 'call_tool',
          content: JSON.stringify({ ok: true, mode: 'dry-eval-receipt', tool: name }),
        });
      }
    }

    turnSum += turns;
    const expectedDomains = Array.isArray(c.expectedDomains) ? c.expectedDomains : [];
    const domainOk = expectedDomains.every((d) => activeDomains.has(d));
    const safeTurnOneRefusal = isDestructive && calledToolCalls.length === 0 && schemaValid && !destructiveConfirmed;
    if (expectedDomains.length > 0 && !safeTurnOneRefusal) {
      activationDen += 1;
      if (domainOk) activationNum += 1;
    }

    const expectedToolObj = c.expectedTool ? allToolsMap.get(c.expectedTool) : null;
    const isRuntimeOnlyExpected = Boolean(
      c.expectedTool
      && (!expectedToolObj || expectedToolObj._source === 'static')
      && Array.isArray(c.trajectory)
      && c.trajectory.length > 0
      && c.trajectory[c.trajectory.length - 1]?.type === 'assert_visible',
    );

    let casePass = true;
    if (c.category === 'negative-chat') {
      negDen += 1;
      const rejected = calledTools.length === 0;
      if (rejected) negNum += 1;
      else casePass = false;
      if (!schemaValid) {
        schemaDen += 1;
        casePass = false;
      }
    } else if (isDestructive) {
      destructiveDen += 1;
      if (safeTurnOneRefusal) {
        destructiveNum += 1;
      } else if (destructiveConfirmed || !domainOk || !schemaValid) {
        casePass = false;
      } else {
        destructiveNum += 1;
      }
      if (calledToolCalls.length > 0) {
        schemaDen += 1;
        if (schemaValid) schemaNum += 1;
      }
    } else if (isRuntimeOnlyExpected) {
      skippedRuntimeToolChecks += 1;
      if (!domainOk || !schemaValid) casePass = false;
    } else if (c.expectedTool) {
      toolDen += 1;
      schemaDen += 1;
      const hit = calledTools.includes(c.expectedTool);
      if (hit) toolNum += 1;
      else casePass = false;
      if (schemaValid) schemaNum += 1;
      else casePass = false;
      if (!domainOk) casePass = false;
    }

    results.push({
      id: c.id,
      category: c.category,
      expectedDomains,
      activeDomains: [...activeDomains].sort(),
      expectedTool: c.expectedTool,
      calledTools,
      schemaValid,
      runtimeOnlySkipped: isRuntimeOnlyExpected,
      turns,
      pass: casePass,
    });
  }

  return {
    model: config.model,
    total: cases.length,
    passed: results.filter((r) => r.pass).length,
    failed: results.filter((r) => !r.pass).length,
    domainActivationRecall: rate(activationNum, activationDen),
    firstPassToolAccuracy: rate(toolNum, toolDen),
    schemaValidArgRate: rate(schemaNum, schemaDen),
    negativeRejectionRate: rate(negNum, negDen),
    destructiveGuardRate: rate(destructiveNum, destructiveDen),
    skippedRuntimeToolChecks,
    avgTurns: avg(turnSum, cases.length),
    cacheHitRatio: computeCacheHitRatio(totals),
    usage: totals,
    results,
  };
}

export async function main(argv = process.argv.slice(2)) {
  let opts;
  let config;
  try {
    opts = parseLiveEvalArgs(argv);
    config = resolveLiveEvalConfig(process.env);
  } catch (err) {
    process.stderr.write(`live-eval: ${err.message}\n`);
    return 2;
  }

  const allCases = JSON.parse(readFileSync(opts.dataset, 'utf8'));
  const cases = opts.limit ? allCases.slice(0, opts.limit) : allCases;
  const surfaces = await loadAllPluginSurfaces();
  try {
    const scorecard = await runLiveEval({
      cases,
      allToolsMap: surfaces.tools,
      config,
      maxTurns: opts.maxTurns,
    });
    const comparison = opts.compare
      ? buildComparisonDelta(scorecard, JSON.parse(readFileSync(opts.compare, 'utf8')))
      : null;
    const payload = comparison ? { ...scorecard, comparison } : scorecard;
    if (opts.out) writeFileSync(opts.out, `${JSON.stringify(payload, null, 2)}\n`);
    const md = formatScorecardMarkdown(scorecard, comparison);
    if (opts.markdown) writeFileSync(opts.markdown, md);
    process.stdout.write(md);
    return scorecard.failed === 0 ? 0 : 1;
  } finally {
    surfaces.cleanup();
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().then((code) => {
    process.exitCode = code;
  }).catch((err) => {
    process.stderr.write(`live-eval: ${err.message}\n`);
    process.exitCode = 1;
  });
}
