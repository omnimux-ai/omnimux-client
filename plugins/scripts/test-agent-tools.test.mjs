/**
 * @file test-agent-tools.test.mjs
 * @description DSH 全局 Agent 插件工具测试套件自动化自测用例 (Node.js test runner)
 */

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadAllPluginSurfaces, mountPluginSurface } from './agent-tools-suite/loader.mjs';
import { validateToolContract } from './agent-tools-suite/schema-lint.mjs';
import { isBareOpaqueValidationError, testEnumBranches, testToolExecution } from './agent-tools-suite/execution-guard.mjs';
import { testToolSecurity } from './agent-tools-suite/security-guard.mjs';
import { runAgentToolEval } from './agent-tools-suite/eval-runner.mjs';
import {
  baselineFromReport,
  buildBudgetReport,
  descriptionSimilarity,
  evaluateAgainstBaseline,
  measurePrompt,
  readBaseline,
  validateBaseline,
} from './agent-tools-suite/budget.mjs';
import { createMockToolContext } from './agent-tools-suite/mock-context.mjs';
import { registerBotTool } from '../plugins/omnimux-bots/src/host/tool-admission.js';
import {
  resetCurrentSnapshotResolver,
  resolveReadOnlySnapshot,
  setCurrentSnapshotResolver,
} from '../plugins/omnimux/src/catalog/cloud/current.js';

describe('DSH Agent Tools Unified Test Suite', async () => {
  const surfaces = await loadAllPluginSurfaces();
  const allToolsMap = surfaces.tools;
  after(() => surfaces.cleanup());

  test('Tool Discovery: 成功动态加载所有插件工具', () => {
    assert.ok(allToolsMap.size > 0, '应该能够发现并装载插件工具');
  });

  test('Layer 1: 全部工具符合 JSON Schema 与 DSH 输出契约', () => {
    for (const [name, tool] of allToolsMap.entries()) {
      const res = validateToolContract(tool);
      assert.equal(res.valid, true, `工具 [${name}] 未通过契约校验: ${res.errors?.join(', ')}`);
    }
  });

  test('Layer 2: 全部工具通过隔离沙箱与空参容错调用', async () => {
    for (const [name, tool] of allToolsMap.entries()) {
      const res = await testToolExecution(tool);
      assert.equal(res.ok, true, `工具 [${name}] 隔离调用发生崩溃: ${res.error}`);
    }
  });

  test('Layer 3: Agent 意图调用评测 100% 达标', async () => {
    const report = await runAgentToolEval(allToolsMap);
    assert.equal(report.failed, 0, `存在未通过的意图评测用例: ${JSON.stringify(report.results.filter((r) => !r.pass))}`);
    assert.ok(report.passed >= 7, '通过用例数应不少于基准集');
  });

  test('Layer 4: 权限边界与破坏性操作安全防御正常', async () => {
    let audited = 0;
    for (const tool of allToolsMap.values()) {
      const res = await testToolSecurity(tool);
      assert.equal(res.ok, true, `工具 [${tool.name}] 未通过安全门禁: ${res.error}`);
      if (res.isDestructive) audited++;
    }
    assert.ok(audited > 0, '应成功审计出破坏性操作工具');
  });

  test('Negative Gates: 门禁必须精准拦截非无损 JSON、非法 execute 签名与假参数缺失', async () => {
    // 1. 签名门禁：必须拦截首参为 callId 的旧式签名
    const badSigTool = {
      name: 'bad_signature_tool',
      description: '这是一个用于测试旧式参数签名的工具描述',
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      output: { schema: { type: 'object' }, render: () => ({ kind: 'text', content: 'ok' }) },
      execute: async (_toolCallId, args = {}) => ({ ok: true, id: args.id }),
    };
    const badSigRes = validateToolContract(badSigTool);
    assert.equal(badSigRes.valid, false);
    assert.ok(badSigRes.errors.some((e) => e.includes('execute 签名非法') && e.includes('_toolCallId')));

    // 2. 无损 JSON 门禁：必须拦截任何输出中包含 undefined 的工具
    const undefTool = {
      name: 'mock_undef_tool',
      parameters: { type: 'object', properties: {} },
      execute: async () => ({ ok: true, ghostKey: undefined }),
    };
    const undefRes = await testToolExecution(undefTool);
    assert.equal(undefRes.ok, false);
    assert.equal(undefRes.phase, 'lossless_json_empty_args');
    assert.ok(undefRes.error.includes('ghostKey'));

    // 3. 必填参数消费门禁：已在 args 提供必填参数却仍报缺失的，判定为签名错位
    const falseMissingTool = {
      name: 'mock_false_missing_tool',
      parameters: { type: 'object', properties: { targetId: { type: 'string' } }, required: ['targetId'] },
      execute: async (_toolCallId, args = {}) => {
        const { targetId } = args || {};
        if (!targetId) return { ok: false, error: 'Missing required parameter: targetId' };
        return { ok: true, targetId };
      },
    };
    const falseMissingRes = await testToolExecution(falseMissingTool);
    assert.equal(falseMissingRes.ok, false);
    assert.equal(falseMissingRes.phase, 'argument_consumption');
    assert.ok(falseMissingRes.error.includes('targetId'));
  });

  test('Layer 2 隔离沙箱必须阻断外网 fetch 并在调用结束后恢复', async () => {
    const originalFetch = globalThis.fetch;
    const spyCalls = [];
    globalThis.fetch = async (...args) => {
      spyCalls.push(args);
      return new Response('{}', { status: 200 });
    };
    try {
      const fetchTool = {
        name: 'mock_outbound_fetch_tool',
        parameters: { type: 'object', properties: {} },
        execute: async () => {
          await globalThis.fetch('https://example.invalid/api/v1/skills');
          return { ok: true };
        },
      };
      const res = await testToolExecution(fetchTool);
      assert.equal(res.ok, true);
      assert.equal(spyCalls.length, 0, '沙箱内不应穿透调用外部 globalThis.fetch');
    } finally {
      assert.equal(typeof globalThis.fetch, 'function');
      globalThis.fetch = originalFetch;
    }
  });

  test('omnimux-market 工具在隔离沙箱与默认加载配置下不穿透真实外网', async () => {
    const originalFetch = globalThis.fetch;
    const spyUrls = [];
    globalThis.fetch = async (input) => {
      spyUrls.push(typeof input === 'string' ? input : input?.url || String(input));
      throw new Error('unexpected real fetch');
    };
    try {
      for (const toolName of ['skillhub_search', 'skillhub_install', 'plugin_search']) {
        const tool = allToolsMap.get(toolName);
        assert.ok(tool, `应加载工具 ${toolName}`);
        const res = await testToolExecution(tool);
        assert.equal(res.ok, true, `${toolName} 沙箱执行失败: ${res.error}`);
      }
      assert.deepEqual(spyUrls, [], 'testToolExecution 不得将市场工具请求穿透到真实 fetch');

      const searchTool = allToolsMap.get('skillhub_search');
      const directResult = await searchTool.execute({ query: 'pdf', limit: 2 }, { signal: AbortSignal.timeout(1500) });
      assert.equal(Array.isArray(directResult.items), true);
      assert.deepEqual(spyUrls, [], 'loader 应为 omnimux-market 注入离线渠道配置，禁止默认访问 api.skillhub.cn');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('P0-1: Mutated live catalog snapshot dynamically updates tool enums and vision_chat aliases', async () => {
    const isolatedHome = mkdtempSync(join(tmpdir(), 'dsh-p0-catalog-mutation-'));
    const savedEnv = { HOME: process.env.HOME, DSH_HOME: process.env.DSH_HOME };
    let ctxA;
    let ctxB;
    try {
      process.env.HOME = isolatedHome;
      process.env.DSH_HOME = join(isolatedHome, '.dsh');

      const baseSnapshot = resolveReadOnlySnapshot().snapshot;
      const retiredId = 'gemini-3.8-flash';
      const makeRotatedSnapshot = (newId) => {
        const snap = structuredClone(baseSnapshot);
        const tpl = snap.models.find((m) => m.id === retiredId);
        assert.ok(tpl, `bundled snapshot should include ${retiredId}`);
        const next = structuredClone(tpl);
        next.id = newId;
        next.displayName = newId;
        if (next.contract) {
          next.contract.model_id = newId;
          const chatOp = next.contract.operations?.find((op) => op.id === 'chat');
          assert.ok(chatOp, `${retiredId} must declare chat op`);
          next.contract.operation_ids = ['chat'];
          next.contract.operations = [{ ...chatOp, id: 'chat', executable: true, listed: true }];
        }
        snap.models = [...snap.models.filter((m) => m.id !== retiredId), next];
        snap.defaults = { ...snap.defaults, chat: newId };
        delete snap.defaults.vision_chat;
        delete snap.defaults.document_analyze;
        return snap;
      };

      const snapA = makeRotatedSnapshot('synthetic-v2-alpha');
      const snapB = makeRotatedSnapshot('synthetic-v2-beta');
      const dirA = join(isolatedHome, 'bundled-a');
      const dirB = join(isolatedHome, 'bundled-b');
      mkdirSync(dirA, { recursive: true });
      mkdirSync(dirB, { recursive: true });
      writeFileSync(join(dirA, 'pricing.json'), JSON.stringify(snapA));
      writeFileSync(join(dirB, 'pricing.json'), JSON.stringify(snapB));

      ctxA = createMockToolContext();
      ctxB = createMockToolContext();
      await mountPluginSurface('omnimux', {
        ctx: ctxA,
        config: { catalog: { remote: false, bundledDir: dirA }, apps: { remote: false }, tool: true },
      });
      const textEnumA = ctxA.tools.get('omnimux_text_complete').parameters.properties.model.enum;
      assert.equal(textEnumA[0], 'synthetic-v2-alpha');
      assert.equal(textEnumA.includes(retiredId), false);
      const listA = await ctxA.tools.get('omnimux_models_list').execute({ operation: 'vision_chat' }, ctxA);
      assert.equal(listA.models.some((m) => m.id === 'synthetic-v2-alpha'), true);
      assert.equal(listA.models.some((m) => m.id === retiredId), false);

      // Live catalog rotation via omnimux/model-catalog-updated re-registers omnimux_text_complete in place.
      let activeSnap = snapA;
      let activeDigest = 'mut-a';
      setCurrentSnapshotResolver(() => ({
        snapshot: activeSnap,
        source: 'live',
        digest: activeDigest,
        presentationDigest: activeDigest,
      }));
      activeSnap = snapB;
      activeDigest = 'mut-b';
      ctxA.emit('omnimux/model-catalog-updated');
      await new Promise((resolve) => setImmediate(resolve));

      const textEnumB = ctxA.tools.get('omnimux_text_complete').parameters.properties.model.enum;
      assert.equal(textEnumB[0], 'synthetic-v2-beta');
      assert.equal(textEnumB.includes('synthetic-v2-alpha'), false);
      assert.equal(textEnumB.includes(retiredId), false);

      await mountPluginSurface('omnimux', {
        ctx: ctxB,
        config: { catalog: { remote: false, bundledDir: dirB }, apps: { remote: false }, tool: true },
      });
      const listB = await ctxB.tools.get('omnimux_models_list').execute({ operation: 'vision_chat' }, ctxB);
      assert.equal(listB.models.some((m) => m.id === 'synthetic-v2-beta'), true);
      assert.equal(listB.models.some((m) => m.id === 'synthetic-v2-alpha'), false);
      assert.equal(listB.models.some((m) => m.id === retiredId), false);
    } finally {
      resetCurrentSnapshotResolver();
      ctxB?.cleanup();
      ctxA?.cleanup();
      if (savedEnv.HOME === undefined) delete process.env.HOME;
      else process.env.HOME = savedEnv.HOME;
      if (savedEnv.DSH_HOME === undefined) delete process.env.DSH_HOME;
      else process.env.DSH_HOME = savedEnv.DSH_HOME;
      rmSync(isolatedHome, { recursive: true, force: true });
    }
  });

  test('P0-2: Boundary probe rejects opaque invalid-value errors and crashes while allowing actionable guidance', async () => {
    assert.equal(isBareOpaqueValidationError('[invalid-json] demo_tool.count has an invalid value.'), true);
    assert.equal(isBareOpaqueValidationError('[invalid-json] video2_tool.count has an invalid value.'), true);
    assert.equal(isBareOpaqueValidationError('[invalid-json] clip.v2_mode has an invalid value.'), true);
    assert.equal(isBareOpaqueValidationError('password has an invalid value.'), true);
    assert.equal(isBareOpaqueValidationError('Invalid parameter: count'), true);
    assert.equal(isBareOpaqueValidationError('[invalid-json] a.count: invalid value'), true);
    assert.equal(isBareOpaqueValidationError('items[0].count has an invalid value.'), true);
    assert.equal(isBareOpaqueValidationError('参数无效'), true);
    assert.equal(isBareOpaqueValidationError('[invalid-json] demo_tool.count must be an integer between 1 and 12.'), false);
    assert.equal(isBareOpaqueValidationError('password must be at least 8 characters.'), false);
    assert.equal(isBareOpaqueValidationError('[invalid-json] demo_tool.count has an invalid value.', { remediation: 'Pass 1..12.' }), false);

    const opaqueTool = {
      name: 'mock_opaque_tool',
      parameters: { type: 'object', properties: { count: { type: 'integer' } } },
      execute: async (args) => {
        if (args?.count === 999999) throw new Error('[invalid-json] mock_opaque_tool.count has an invalid value.');
        return { ok: true };
      },
    };
    const opaqueRes = await testToolExecution(opaqueTool);
    assert.equal(opaqueRes.ok, false);
    assert.equal(opaqueRes.phase, 'non_actionable_validation_error');

    const actionableTool = {
      name: 'mock_actionable_tool',
      parameters: { type: 'object', properties: { count: { type: 'integer' } } },
      execute: async (args) => {
        if (args?.count === 999999 || args?.count === -1) {
          throw new Error('[invalid-json] mock_actionable_tool.count must be an integer between 1 and 12.');
        }
        return { ok: true };
      },
    };
    assert.equal((await testToolExecution(actionableTool)).ok, true);

    const crashTool = {
      name: 'mock_boundary_crash_tool',
      parameters: { type: 'object', properties: { count: { type: 'integer' } } },
      execute: async (args) => {
        if (args?.count === -1) throw new RangeError('Invalid array length');
        return { ok: true };
      },
    };
    const crashRes = await testToolExecution(crashTool);
    assert.equal(crashRes.ok, false);
    assert.equal(crashRes.phase, 'boundary_crash');

    const undefBranchTool = {
      name: 'mock_undef_branch_tool',
      parameters: { type: 'object', properties: { mode: { type: 'string', enum: ['ok', 'undef'] } } },
      execute: async (args) => (args?.mode === 'undef' ? undefined : { ok: true }),
    };
    const undefBranchRes = await testEnumBranches(undefBranchTool, { prop: 'mode', timeoutMs: 200 });
    assert.equal(undefBranchRes.ok, false);
    assert.equal(undefBranchRes.failures[0].phase, 'undefined_result');

    let sawNumericEnumProbe = false;
    const intEnumTool = {
      name: 'mock_int_enum_tool',
      parameters: { type: 'object', properties: { fps: { type: 'integer', enum: [24, 30, 60] } } },
      execute: async (args) => {
        if (!args || typeof args !== 'object' || args.fps === undefined) return { ok: true };
        assert.equal(typeof args.fps, 'number');
        if (![24, 30, 60].includes(args.fps)) {
          sawNumericEnumProbe = true;
          throw new Error('fps must be one of 24, 30, 60');
        }
        return { ok: true };
      },
    };
    assert.equal((await testToolExecution(intEnumTool)).ok, true);
    assert.equal(sawNumericEnumProbe, true);

    const modelsList = allToolsMap.get('omnimux_models_list');
    assert.ok(modelsList, 'omnimux_models_list must be loaded');
    const modelsBranchRes = await testEnumBranches(modelsList, {
      prop: 'kind',
      timeoutMs: 1000,
      assertBranch: ({ outcome, result }) => {
        assert.equal(outcome, 'returned');
        assert.equal(Array.isArray(result?.models), true);
      },
    });
    assert.equal(modelsBranchRes.ok, true, JSON.stringify(modelsBranchRes.failures));
    assert.equal(modelsBranchRes.tested, 4);

    // Double-disposing an old listener must not evict a newer subscription for the same event.
    const listenerCtx = createMockToolContext();
    try {
      const disposeFirst = listenerCtx.on('evt', () => {});
      disposeFirst();
      let secondCalls = 0;
      listenerCtx.on('evt', () => { secondCalls++; });
      disposeFirst();
      listenerCtx.emit('evt');
      assert.equal(secondCalls, 1);
    } finally {
      listenerCtx.cleanup();
    }
  });

  test('G1: omnimux-bots 与 omnimux-browser 均完成全量动态装载与预算覆盖（15/15 插件、0 静态存根）', () => {
    const loadErrors = surfaces.plugins.filter((p) => p.loadError);
    assert.deepEqual(loadErrors, [], `不应存在未动态装载的插件: ${JSON.stringify(loadErrors)}`);
    const byName = new Map(surfaces.plugins.map((p) => [p.name, p]));
    assert.equal(byName.get('omnimux-bots')?.dynamic, true);
    assert.equal(byName.get('omnimux-browser')?.dynamic, true);

    const report = buildBudgetReport(surfaces);
    assert.equal(report.measuredPlugins.length, 15);
    assert.equal(report.totals.staticTools, 0);
    assert.equal(report.perPlugin['omnimux-bots']?.tools, 33);
    assert.equal(report.perPlugin['omnimux-browser']?.tools, 27);
    assert.ok((report.perPlugin['omnimux-browser']?.promptChars ?? 0) > 0, 'omnimux-browser 连接夹具应保持在线并渲染提示词段');
    assert.equal(report.perPlugin['omnimux-bots']?.coldStartPromptChars, 0);
    assert.equal(report.perPlugin['omnimux-browser']?.coldStartPromptChars, 0);
    assert.ok(report.totals.coldStartPromptChars <= 12000, `omni-agent 冷启动超标: ${report.totals.coldStartPromptChars}`);
  });

  test('G1: omnimux_bot_group_delete 接受真实运行时确认守卫校验且不放宽非 Bot 会话准入', async () => {
    const groupDelete = allToolsMap.get('omnimux_bot_group_delete');
    assert.ok(groupDelete, '应动态加载 omnimux_bot_group_delete');
    assert.equal(groupDelete._source, 'dynamic');

    const secRes = await testToolSecurity(groupDelete);
    assert.equal(secRes.ok, true, secRes.error);
    assert.equal(secRes.isDestructive, true);
    assert.equal(Boolean(secRes.skippedStatic), false);

    const nonBotCtx = createMockToolContext({ isReadOnly: true, sessionId: 'unrelated-non-bot-session' });
    try {
      await assert.rejects(
        () => groupDelete.execute({ group: 'g1', confirm: false }, nonBotCtx),
        /Only a Bot session can call group tools/i,
      );
    } finally {
      nonBotCtx.cleanup();
    }
  });
});

describe('Layer 5: 上下文预算棘轮', () => {
  const tool = (plugin, name, description, extra = {}) => ({
    _plugin: plugin,
    _source: 'dynamic',
    name,
    description,
    parameters: { type: 'object', properties: {} },
    ...extra,
  });
  const surfaces = (tools, prompts = []) => ({
    tools: new Map(tools.map((t) => [t.name, t])),
    prompts,
    plugins: [],
  });
  const fixture = () =>
    surfaces([
      tool('demo', 'demo_image_submit', 'Submit an image generation task to the gateway and return the task id.'),
      tool('demo', 'demo_video_submit', 'Submit a video generation task to the gateway and return the task id.'),
      tool('demo', 'demo_list', '列出当前项目下全部演示素材，按更新时间倒序。'),
      tool('other', 'other_huge', 'x'.repeat(2100)),
      tool('other', 'other_static', 'static only', { _source: 'static' }),
    ], [
      { plugin: 'demo', kind: 'section', name: 'demo:clock', text: () => `now ${Date.now()}` },
      { plugin: 'demo', kind: 'section', name: 'demo:fixed', text: () => 'fixed rules' },
      { plugin: 'demo', kind: 'context', name: 'demo:ctx', text: () => `now ${Date.now()}` },
    ]);

  test('超标、近似重复与易变段各命中一次，无关项不误报', () => {
    const report = buildBudgetReport(fixture());
    assert.deepEqual(report.duplicates.map((d) => d.key), ['demo_image_submit~demo_video_submit']);
    assert.deepEqual(report.volatile, ['demo:demo:clock']);
    const failures = evaluateAgainstBaseline(report, { tools: [], pluginToolChars: {}, duplicates: [], volatile: [] });
    assert.deepEqual(failures.map((f) => `${f.kind}:${f.subject}`).sort(), [
      'new-duplicate-tools:demo_image_submit~demo_video_submit',
      'new-tool-over-budget:other_huge',
      'new-volatile-section:demo:demo:clock',
    ]);
  });

  test('静态提取工具参数未计入，不参与体积与超标判定', () => {
    const report = buildBudgetReport(fixture());
    assert.equal(report.perPlugin.other.staticTools, 1);
    assert.equal(report.toolSizes.some((t) => t.name === 'other_static'), false);
  });

  test('基线存量不失败；插件总量超过基线 ×1.10 失败', () => {
    const report = buildBudgetReport(fixture());
    const baseline = baselineFromReport(report, '冻结夹具存量用于测试');
    assert.deepEqual(evaluateAgainstBaseline(report, baseline), []);
    const shrunk = { ...baseline, pluginToolChars: { ...baseline.pluginToolChars, demo: 10 } };
    assert.deepEqual(evaluateAgainstBaseline(report, shrunk).map((f) => f.kind), ['plugin-tool-growth']);
  });

  test('写基线必须给出 ≥8 字理由；基线缺失或格式无效时报错退出', () => {
    const report = buildBudgetReport(fixture());
    assert.throws(() => baselineFromReport(report, undefined), /--reason/);
    assert.throws(() => baselineFromReport(report, '太短'), /--reason/);
    assert.throws(() => readBaseline('/nonexistent/budget-baseline.json'), /不存在/);
    const valid = baselineFromReport(report, '冻结夹具存量用于测试');
    assert.equal(validateBaseline(valid), null);
    assert.match(validateBaseline({ ...valid, version: 0 }), /version/);
    const { tools: _dropped, ...missingTools } = valid;
    assert.match(validateBaseline(missingTools), /tools/);
    assert.match(validateBaseline({ ...valid, measuredPlugins: 'demo' }), /measuredPlugins/);
  });

  test('仓库基线可读，且描述相似度对无关文本接近 0', () => {
    const baseline = readBaseline(new URL('./agent-tools-suite/budget-baseline.json', import.meta.url).pathname);
    assert.ok(baseline.measuredPlugins.includes('omnimux'), '基线必须覆盖 hub 插件');
    assert.equal(baseline.measuredPlugins.length, 15, '基线必须覆盖全部 15 个插件');
    assert.ok(baseline.measuredPlugins.includes('omnimux-bots'), '基线必须覆盖 omnimux-bots');
    assert.ok(baseline.measuredPlugins.includes('omnimux-browser'), '基线必须覆盖 omnimux-browser');
    assert.ok(baseline.sectionKeys.length >= 10, '基线必须捕获到各插件注册的提示词段');
    assert.ok(descriptionSimilarity('上传素材到资产库', 'Fetch YouTube channel stats') < 0.1);
  });

  test('基线里度量过的插件或提示词段这次缺席时失败，不静默放行', () => {
    const report = buildBudgetReport(fixture());
    const baseline = baselineFromReport(report, '冻结夹具存量用于测试');
    const withoutOther = buildBudgetReport(
      surfaces([...fixture().tools.values()].filter((t) => t._plugin !== 'other'), fixture().prompts),
    );
    assert.deepEqual(
      evaluateAgainstBaseline(withoutOther, baseline).map((f) => `${f.kind}:${f.subject}`),
      ['plugin-unmeasured:other'],
    );
    const withoutFixed = buildBudgetReport(surfaces([...fixture().tools.values()], fixture().prompts.filter((p) => p.name !== 'demo:fixed')));
    assert.deepEqual(
      evaluateAgainstBaseline(withoutFixed, baseline).map((f) => `${f.kind}:${f.subject}`),
      ['section-unmeasured:demo:demo:fixed'],
    );
    assert.deepEqual(evaluateAgainstBaseline(buildBudgetReport(surfaces([])), baseline).map((f) => f.kind).sort(), [
      'plugin-unmeasured',
      'plugin-unmeasured',
    ]);
  });

  test('易变检测覆盖 new Date()、performance.now 与 randomUUID；求值抛错记为 renderError 不崩溃', () => {
    const section = (name, text) => ({ plugin: 'p', kind: 'section', name, text });
    assert.equal(measurePrompt(section('date', () => new Date().toISOString().slice(0, 16))).volatile, true);
    assert.equal(measurePrompt(section('day', () => new Date().toISOString().slice(0, 10))).volatile, false);
    assert.equal(measurePrompt(section('perf', () => String(Math.floor(performance.now())))).volatile, true);
    assert.equal(measurePrompt(section('uuid', () => crypto.randomUUID())).volatile, true);
    assert.equal(measurePrompt(section('session', (a) => `s=${a.agent.session.id}`)).volatile, false);
    const broken = measurePrompt(section('broken', (a) => a.missing.deep));
    assert.equal(broken.volatile, false);
    assert.match(broken.renderError, /missing|undefined/);
    const empty = baselineFromReport(buildBudgetReport(surfaces([])), '空基线仅用于本测试');
    const report = buildBudgetReport(surfaces([], [section('broken', (a) => a.missing.deep)]));
    assert.deepEqual(evaluateAgainstBaseline(report, empty).map((f) => f.kind), ['section-render-error']);
    assert.ok(Math.abs(Date.now() - new Date().getTime()) < 1000, '求值后必须恢复真实时钟');
  });

  test('mock 上下文支持 tools.include 只读元数据发现且不绕过源准入，dispose 后移除', () => {
    const capturedSources = [];
    const ctx = createMockToolContext();
    const originalInclude = ctx.tools.include;
    ctx.tools.include = (source) => {
      capturedSources.push(source);
      return originalInclude(source);
    };
    try {
      const def = { name: 'scoped_probe_tool', description: 'Scoped probe tool', parameters: { type: 'object', properties: {} } };
      const dispose = registerBotTool(ctx.tools, def, () => false);
      assert.equal(capturedSources.length, 1);
      assert.equal(ctx.tools.has('scoped_probe_tool'), true);
      assert.equal(ctx.tools.get('scoped_probe_tool'), def);
      assert.equal(ctx.tools.getAll().some((item) => item.name === 'scoped_probe_tool'), true);
      assert.deepEqual(capturedSources[0].getAll(undefined), [], '准入回调对未授权调用方仍须返回空列表');
      assert.equal(capturedSources[0].get('scoped_probe_tool', undefined), undefined);
      assert.equal(Object.keys(capturedSources[0]).includes('definitions'), false, '元数据应保持不可枚举');
      dispose();
      assert.equal(ctx.tools.has('scoped_probe_tool'), false);
    } finally {
      ctx.cleanup();
    }
  });

  test('mock 上下文记录 section 与 context，并返回 disposer', () => {
    const ctx = createMockToolContext();
    try {
      const dispose = ctx.systemPrompt.section({ name: 's', order: 1, text: 'a' });
      ctx.systemPrompt.context({ name: 'c', order: 1, text: () => 'b' });
      assert.equal(typeof dispose, 'function');
      assert.deepEqual(ctx.promptContributions.map((p) => `${p.kind}:${p.name}`), ['section:s', 'context:c']);
    } finally {
      ctx.cleanup();
    }
  });
});
