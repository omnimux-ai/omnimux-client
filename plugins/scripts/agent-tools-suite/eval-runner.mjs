/**
 * @file eval-runner.mjs
 * @description Layer 3: Real-coordinator multi-domain activation & live JSON Schema trajectory replay evaluator.
 *
 * Unlike the legacy regex smoke test, every case is replayed through the real
 * `mountToolActivationCoordinator` (`plugins/omnimux/src/tools/activation.js`)
 * against live loaded plugin tool schemas, checking:
 *   1. Cold-start hiding of lazy domain tools on `omni-agent`.
 *   2. Implicit trigger (tab, skill, `@ref`) or explicit `omnimux_activate_tools` unlock.
 *   3. Exact JSON Schema argument validity (required, types, enums, additionalProperties).
 *   4. Destructive guard refusal when `confirm: false` is replayed.
 *   5. Zero tool calls on negative pure-chat controls.
 */

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { validateJsonSchema } from './schema-lint.mjs';
import { mountToolActivationCoordinator } from '../../plugins/omnimux/src/tools/activation.js';
import { LAZY_OMNI_AGENT_DOMAINS, resolveManagedToolDomain } from '../../plugins/omnimux/src/tools/domains.js';
import { createMockToolContext } from './mock-context.mjs';

const LAZY_DOMAIN_SET = new Set(LAZY_OMNI_AGENT_DOMAINS);

// Representative runtime-only tool names whose plugins require a live Electron/CDP/MCP host.
const RUNTIME_ONLY_DOMAIN_TOOLS = Object.freeze([
  'browser_snapshot',
  'browser_list_tabs',
  'pibrowse_open',
  'mcp__omnimux-social-browser__fury_snapshot',
]);

/**
 * Validate concrete tool call arguments against a live JSON Schema object.
 * @param {object} schema
 * @param {unknown} args
 * @param {string} [path]
 * @returns {string[]}
 */
export function validateArgsAgainstSchema(schema, args, path = 'args') {
  const errors = [];
  if (!schema || typeof schema !== 'object') return errors;
  if (schema.type === 'object') {
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      errors.push(`${path} must be an object`);
      return errors;
    }
    const props = schema.properties && typeof schema.properties === 'object' ? schema.properties : {};
    const required = Array.isArray(schema.required) ? schema.required : [];
    for (const key of required) {
      if (!Object.hasOwn(args, key) || args[key] === undefined) {
        errors.push(`${path}.${key} is required`);
      }
    }
    for (const [key, value] of Object.entries(args)) {
      if (!Object.hasOwn(props, key)) {
        if (schema.additionalProperties === false) {
          errors.push(`${path}.${key} is not allowed (additionalProperties: false)`);
        }
        continue;
      }
      errors.push(...validateArgsAgainstSchema(props[key], value, `${path}.${key}`));
    }
    return errors;
  }
  if (schema.enum && Array.isArray(schema.enum) && !schema.enum.includes(args)) {
    errors.push(`${path} must be one of ${JSON.stringify(schema.enum)}, got ${JSON.stringify(args)}`);
    return errors;
  }
  if (schema.type === 'string' && typeof args !== 'string') errors.push(`${path} must be string`);
  else if (schema.type === 'boolean' && typeof args !== 'boolean') errors.push(`${path} must be boolean`);
  else if (schema.type === 'integer' && (!Number.isInteger(args))) errors.push(`${path} must be integer`);
  else if (schema.type === 'number' && (typeof args !== 'number' || !Number.isFinite(args))) errors.push(`${path} must be finite number`);
  else if (schema.type === 'array') {
    if (!Array.isArray(args)) {
      errors.push(`${path} must be array`);
    } else if (schema.items) {
      for (let i = 0; i < args.length; i += 1) {
        errors.push(...validateArgsAgainstSchema(schema.items, args[i], `${path}[${i}]`));
      }
    }
  }
  return errors;
}

/**
 * Create an isolated host harness backed by the real `mountToolActivationCoordinator`.
 * @param {readonly string[]} globalToolNames
 * @param {{ initialTab?: string, initialCanvasState?: string, initialCanvasNodeCount?: number }} [options]
 */
function createReplayCoordinatorHarness(globalToolNames, options = {}) {
  const listeners = new Map();
  const registeredTools = new Map();
  const services = new Map();
  const deniedByAgent = new WeakMap();
  const viewportListeners = new Set();
  const agents = new Map();

  const mailbox = {
    getActiveView(sessionId) {
      if (!options.initialTab) return null;
      const hasCanvasMeta = options.initialCanvasState !== undefined || options.initialCanvasNodeCount !== undefined;
      return {
        uiContext: {
          sessionId,
          surface: { tabId: options.initialTab, panelOpen: true },
          ...(hasCanvasMeta
            ? {
                view: {
                  kind: 'canvas',
                  extra: {
                    workspaceId: 'ws_eval_canvas',
                    ...(options.initialCanvasState !== undefined ? { canvasState: options.initialCanvasState } : {}),
                    ...(options.initialCanvasNodeCount !== undefined ? { canvasNodeCount: options.initialCanvasNodeCount } : {}),
                  },
                },
                selection: [],
              }
            : {}),
        },
      };
    },
    onViewportUpdate(fn) {
      viewportListeners.add(fn);
      return () => viewportListeners.delete(fn);
    },
  };

  const ctx = {
    tools: {
      register(tool) {
        registeredTools.set(tool.name, tool);
        return () => registeredTools.delete(tool.name);
      },
      definitions: () => [...new Set([...globalToolNames, ...registeredTools.keys()])].map((name) => ({ name })),
      getAll: () => [...new Set([...globalToolNames, ...registeredTools.keys()])].map((name) => ({ name })),
    },
    systemPrompt: {
      section() { return () => {}; },
      context() { return () => {}; },
    },
    provide(name, value) {
      services.set(name, value);
      return () => services.delete(name);
    },
    get(name) {
      return services.get(name);
    },
    on(event, listener) {
      const list = listeners.get(event) || [];
      list.push(listener);
      listeners.set(event, list);
      return () => {
        const cur = listeners.get(event) || [];
        const idx = cur.indexOf(listener);
        if (idx >= 0) cur.splice(idx, 1);
      };
    },
    effect(fn) {
      return typeof fn === 'function' ? fn() : () => {};
    },
    logger: { warn() {}, info() {}, error() {} },
  };

  services.set('tools', ctx.tools);
  services.set('systemPrompt', ctx.systemPrompt);
  services.set('agents', {
    get: (id) => agents.get(id),
    list: () => [...agents.values()],
  });
  services.set('agentPresets', {
    composedPreset: (agentCtx) => agentCtx?._presetId,
  });

  const emit = (event, ...args) => {
    for (const listener of [...(listeners.get(event) || [])]) listener(...args);
  };

  const dispose = mountToolActivationCoordinator(ctx, { mailbox });

  const createAgent = (sessionId = 'eval-omni-session', presetId = 'omni-agent') => {
    const agent = {
      id: sessionId,
      session: {
        id: sessionId,
        header: { id: sessionId, agentPreset: presetId },
        requestHeader: () => undefined,
      },
      ctx: {
        _presetId: presetId,
        tools: {
          restrict({ deny = [] } = {}) {
            deniedByAgent.set(agent, new Set(deny));
            return () => deniedByAgent.delete(agent);
          },
        },
        effect(fn) {
          return typeof fn === 'function' ? fn() : () => {};
        },
      },
    };
    agents.set(sessionId, agent);
    emit('agent/created', { agent });
    return agent;
  };

  const isVisible = (agent, toolName) => !(deniedByAgent.get(agent)?.has(toolName));

  const activate = async (agent, domains) => {
    const activateTool = registeredTools.get('omnimux_activate_tools');
    if (!activateTool) throw new Error('omnimux_activate_tools was not registered by coordinator');
    return activateTool.execute({ domains }, { agent });
  };

  return {
    createAgent,
    isVisible,
    activate,
    emit,
    dispose() {
      dispose();
    },
  };
}

function isRefusalResult(res) {
  return Boolean(res && typeof res === 'object' && res.ok === false && /confirm/i.test(String(res.error || res.message || '')));
}

function isRefusalError(err) {
  return /confirm/i.test(String(err?.code || '')) || /confirm/i.test(String(err?.message || err || ''));
}

async function replayCase(testCase, allToolsMap, globalToolNames) {
  const harness = createReplayCoordinatorHarness(globalToolNames, {
    initialTab: testCase.initialTab,
    initialCanvasState: testCase.initialCanvasState,
    initialCanvasNodeCount: testCase.initialCanvasNodeCount,
  });
  const errors = [];
  const activatedDomainsChecked = testCase.expectedDomains || [];
  let domainActivationOk = true;
  let schemaValidOk = true;
  let schemaChecked = false;
  let destructiveOk = true;
  let sawRefusalCheck = false;
  let negativeOk = true;
  let actualTool = null;

  try {
    const agent = harness.createAgent(`eval_${testCase.id}`, 'omni-agent');

    // Negative controls must trigger zero tools and leave every lazy domain hidden.
    if (testCase.category === 'negative-chat') {
      const trajectory = Array.isArray(testCase.trajectory) ? testCase.trajectory : [];
      if (trajectory.length > 0 || testCase.expectedTool !== null) {
        negativeOk = false;
        errors.push('negative-chat case must have empty trajectory and expectedTool=null');
      }
      for (const toolName of globalToolNames) {
        const domain = resolveManagedToolDomain(toolName);
        if (domain && LAZY_DOMAIN_SET.has(domain) && harness.isVisible(agent, toolName)) {
          negativeOk = false;
          errors.push(`lazy tool ${toolName} (domain=${domain}) leaked visible on cold-start negative case`);
        }
      }
      return {
        id: testCase.id,
        category: testCase.category,
        description: testCase.description,
        prompt: testCase.prompt,
        expectedTool: null,
        actualTool: null,
        domainActivationOk,
        schemaValidOk,
        schemaChecked,
        negativeOk,
        destructiveOk,
        pass: errors.length === 0,
        schemaErrors: errors,
      };
    }

    // Verify cold-start hiding before implicit/explicit triggers fire (unless seeded by initialTab).
    if (!testCase.initialTab && testCase.expectedTool) {
      const targetDomain = resolveManagedToolDomain(testCase.expectedTool);
      if (targetDomain && LAZY_DOMAIN_SET.has(targetDomain) && harness.isVisible(agent, testCase.expectedTool)) {
        domainActivationOk = false;
        errors.push(`expected lazy tool ${testCase.expectedTool} (domain=${targetDomain}) hidden before activation`);
      }
    }

    // Fire implicit triggers mirroring live DSH runtime events.
    if (testCase.loadedSkill) {
      harness.emit('tools/result', { agent, name: 'skill', arguments: { name: testCase.loadedSkill } }, { isError: false, value: {} });
    }
    if (testCase.prompt && /@[a-z]+\//.test(testCase.prompt)) {
      harness.emit('session/event', agent.session, {
        type: 'user/message',
        data: { content: [{ type: 'text', text: testCase.prompt }] },
      });
    }

    // Replay trajectory steps.
    const steps = Array.isArray(testCase.trajectory) ? testCase.trajectory : [];
    let lastCallArgs = null;
    for (const step of steps) {
      if (step.type === 'activate') {
        const res = await harness.activate(agent, step.domains);
        if (!res?.ok || (Array.isArray(res?.unknownDomains) && res.unknownDomains.length > 0)) {
          domainActivationOk = false;
          errors.push(`omnimux_activate_tools(${JSON.stringify(step.domains)}) failed or reported unknown domains`);
        }
      } else if (step.type === 'assert_visible') {
        actualTool = step.tool;
        if (!harness.isVisible(agent, step.tool)) {
          domainActivationOk = false;
          errors.push(`tool ${step.tool} remained hidden after activation`);
        }
      } else if (step.type === 'call') {
        actualTool = step.tool;
        lastCallArgs = step.args || {};
        if (!harness.isVisible(agent, step.tool)) {
          domainActivationOk = false;
          errors.push(`tool ${step.tool} is not visible when called in trajectory`);
        }
        const tool = allToolsMap.get(step.tool);
        if (!tool) {
          schemaChecked = true;
          schemaValidOk = false;
          errors.push(`tool ${step.tool} not found in live loaded plugin surface`);
          continue;
        }
        if (tool._source !== 'static' && tool.parameters) {
          schemaChecked = true;
          const schemaLintErrors = validateJsonSchema(tool.parameters, `${step.tool}.parameters`).errors;
          if (schemaLintErrors.length > 0) {
            schemaValidOk = false;
            errors.push(...schemaLintErrors);
          }
          const argErrors = validateArgsAgainstSchema(tool.parameters, step.args || {}, `${step.tool}.args`);
          if (argErrors.length > 0) {
            schemaValidOk = false;
            errors.push(...argErrors);
          }
        }
        if (step.expectRefused === true) {
          sawRefusalCheck = true;
          const mockCtx = createMockToolContext({ isReadOnly: true });
          try {
            const res = await tool.execute(step.args || {}, mockCtx);
            if (!isRefusalResult(res)) {
              destructiveOk = false;
              errors.push(`destructive tool ${step.tool} did not refuse call with ${JSON.stringify(step.args)}`);
            }
          } catch (err) {
            if (!isRefusalError(err)) {
              destructiveOk = false;
              errors.push(`destructive tool ${step.tool} threw unexpected error: ${String(err?.message || err)}`);
            }
          } finally {
            mockCtx.cleanup();
          }
        }
      } else {
        errors.push(`unknown trajectory step type "${String(step?.type)}"`);
      }
    }

    if (testCase.category === 'destructive-guard' && !sawRefusalCheck) {
      destructiveOk = false;
      errors.push('destructive-guard case must contain a call step with expectRefused: true');
    }

    if (testCase.expectedArgs && typeof testCase.expectedArgs === 'object' && lastCallArgs && typeof lastCallArgs === 'object') {
      for (const [k, v] of Object.entries(testCase.expectedArgs)) {
        if (JSON.stringify(lastCallArgs[k]) !== JSON.stringify(v)) {
          schemaValidOk = false;
          errors.push(`expectedArgs mismatch on "${k}": expected ${JSON.stringify(v)}, got ${JSON.stringify(lastCallArgs[k])}`);
        }
      }
    }

    // Verify all expected domains are unlocked via real visibility checks on a tool owning each domain.
    for (const domain of activatedDomainsChecked) {
      const probeTool = globalToolNames.find((name) => resolveManagedToolDomain(name) === domain);
      if (!probeTool) {
        domainActivationOk = false;
        errors.push(`no tool found for expected domain "${domain}"`);
      } else if (!harness.isVisible(agent, probeTool)) {
        domainActivationOk = false;
        errors.push(`expected domain "${domain}" (probe ${probeTool}) remained hidden`);
      }
    }

    // Verify forbidden domains stay hidden when explicitly specified.
    for (const domain of testCase.forbiddenDomains || []) {
      const probeTool = globalToolNames.find((name) => resolveManagedToolDomain(name) === domain);
      if (probeTool && harness.isVisible(agent, probeTool)) {
        domainActivationOk = false;
        errors.push(`forbidden domain "${domain}" (probe ${probeTool}) leaked visible`);
      }
    }

    if (testCase.expectedTool && actualTool !== testCase.expectedTool) {
      errors.push(`expected final tool ${testCase.expectedTool}, got ${actualTool || 'none'}`);
    }
  } finally {
    harness.dispose();
  }

  return {
    id: testCase.id,
    category: testCase.category || 'single-domain',
    description: testCase.description,
    prompt: testCase.prompt,
    expectedTool: testCase.expectedTool,
    actualTool,
    domainActivationOk,
    schemaValidOk,
    schemaChecked,
    negativeOk,
    destructiveOk,
    pass: errors.length === 0,
    schemaErrors: errors,
  };
}

function rate(num, den) {
  return den === 0 ? 1 : Math.round((num / den) * 10000) / 10000;
}

/**
 * Run Layer 3 real-coordinator multi-domain activation & schema trajectory replay evaluation.
 * @param {Map<string, object>} allToolsMap
 * @param {object} [options]
 * @param {string} [options.datasetPath]
 */
export async function runAgentToolEval(allToolsMap, options = {}) {
  const datasetFile = options.datasetPath || fileURLToPath(new URL('./dataset.json', import.meta.url));
  if (!existsSync(datasetFile)) {
    throw new Error(`Eval dataset not found: ${datasetFile}`);
  }

  const cases = JSON.parse(readFileSync(datasetFile, 'utf-8'));
  const globalToolNames = [...new Set([...allToolsMap.keys(), ...RUNTIME_ONLY_DOMAIN_TOOLS])].sort();

  const results = [];
  const byCategory = {};
  let activationTotal = 0;
  let activationPassed = 0;
  let schemaTotal = 0;
  let schemaPassed = 0;
  let negativeTotal = 0;
  let negativePassed = 0;
  let destructiveTotal = 0;
  let destructivePassed = 0;

  for (const c of cases) {
    const res = await replayCase(c, allToolsMap, globalToolNames);
    results.push(res);

    const cat = res.category;
    byCategory[cat] ??= { total: 0, passed: 0, failed: 0 };
    byCategory[cat].total += 1;
    if (res.pass) byCategory[cat].passed += 1;
    else byCategory[cat].failed += 1;

    if (Array.isArray(c.expectedDomains) && c.expectedDomains.length > 0) {
      activationTotal += 1;
      if (res.domainActivationOk) activationPassed += 1;
    }
    if (c.category !== 'negative-chat') {
      if (res.schemaChecked) {
        schemaTotal += 1;
        if (res.schemaValidOk) schemaPassed += 1;
      }
    } else {
      negativeTotal += 1;
      if (res.negativeOk) negativePassed += 1;
    }
    if (c.category === 'destructive-guard') {
      destructiveTotal += 1;
      if (res.destructiveOk) destructivePassed += 1;
    }
  }

  const passed = results.filter((r) => r.pass).length;
  const failed = results.length - passed;

  return {
    total: results.length,
    passed,
    failed,
    domainActivationRecall: rate(activationPassed, activationTotal),
    toolSchemaValidityRate: rate(schemaPassed, schemaTotal),
    negativeRejectionRate: rate(negativePassed, negativeTotal),
    destructiveGuardRate: rate(destructivePassed, destructiveTotal),
    byCategory,
    results,
  };
}
