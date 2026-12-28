import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { describe, it } from 'node:test';
import {
  buildComparisonDelta,
  formatScorecardMarkdown,
  main,
  resolveLiveEvalConfig,
  runLiveEval,
} from './live-eval.mjs';

function makeTools() {
  return new Map([
    ['products_search', {
      name: 'products_search',
      _source: 'dynamic',
      description: 'Search products',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query'],
        additionalProperties: false,
      },
    }],
  ]);
}

describe('live-eval opt-in LLM trajectory runner', () => {
  it('fails loudly with MISSING_EVAL_ENV when required env vars are absent', async () => {
    assert.throws(() => resolveLiveEvalConfig({}), (err) => err.code === 'MISSING_EVAL_ENV');
    assert.throws(
      () => resolveLiveEvalConfig({ OMNIMUX_EVAL_BASE_URL: 'https://example.invalid/v1' }),
      /OMNIMUX_EVAL_API_KEY/,
    );
    const saved = {
      u: process.env.OMNIMUX_EVAL_BASE_URL,
      k: process.env.OMNIMUX_EVAL_API_KEY,
      m: process.env.OMNIMUX_EVAL_MODEL,
    };
    delete process.env.OMNIMUX_EVAL_BASE_URL;
    delete process.env.OMNIMUX_EVAL_API_KEY;
    delete process.env.OMNIMUX_EVAL_MODEL;
    try {
      const code = await main([]);
      assert.equal(code, 2);
    } finally {
      if (saved.u !== undefined) process.env.OMNIMUX_EVAL_BASE_URL = saved.u;
      if (saved.k !== undefined) process.env.OMNIMUX_EVAL_API_KEY = saved.k;
      if (saved.m !== undefined) process.env.OMNIMUX_EVAL_MODEL = saved.m;
    }
  });

  it('runs multi-turn activation against a mock OpenAI endpoint and computes disjoint cache hit ratio', async () => {
    const requests = [];
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        const parsed = JSON.parse(body);
        requests.push({ auth: req.headers.authorization, body: parsed });
        const userPrompt = parsed.messages.find((m) => m.role === 'user')?.content || '';
        const hasToolMsg = parsed.messages.some((m) => m.role === 'tool');
        const hasSearchReceipt = parsed.messages.some((m) => m.role === 'tool' && String(m.content || '').includes('products_search'));
        res.setHeader('Content-Type', 'application/json');

        if (userPrompt.includes('quicksort')) {
          res.end(JSON.stringify({
            choices: [{ message: { role: 'assistant', content: 'O(n log n) average.' } }],
            usage: { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 0 } },
          }));
          return;
        }
        if (hasSearchReceipt) {
          res.end(JSON.stringify({
            choices: [{ message: { role: 'assistant', content: 'Found sunscreen products.' } }],
            usage: { input_tokens: 10, output_tokens: 8, cache_read_input_tokens: 190, cache_creation_input_tokens: 0 },
          }));
          return;
        }
        if (!hasToolMsg) {
          res.end(JSON.stringify({
            choices: [{
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [{
                  id: 'tc_act_1',
                  type: 'function',
                  function: { name: 'omnimux_activate_tools', arguments: JSON.stringify({ domains: ['products'] }) },
                }],
              },
            }],
            usage: { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 100 },
          }));
          return;
        }
        res.end(JSON.stringify({
          choices: [{
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{
                id: 'tc_call_2',
                type: 'function',
                function: { name: 'products_search', arguments: JSON.stringify({ query: 'sunscreen' }) },
              }],
            },
          }],
          usage: { input_tokens: 20, output_tokens: 10, cache_read_input_tokens: 180, cache_creation_input_tokens: 0 },
        }));
      });
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    try {
      const scorecard = await runLiveEval({
        cases: [
          {
            id: 'live_prod',
            category: 'single-domain',
            prompt: 'search sunscreen products',
            expectedDomains: ['products'],
            expectedTool: 'products_search',
          },
          {
            id: 'live_neg',
            category: 'negative-chat',
            prompt: 'explain quicksort',
            expectedDomains: [],
            expectedTool: null,
          },
        ],
        allToolsMap: makeTools(),
        config: { baseUrl: `http://127.0.0.1:${port}`, apiKey: 'mock-key-never-logged', model: 'mock-model' },
        maxTurns: 3,
      });

      assert.equal(scorecard.failed, 0);
      assert.equal(scorecard.domainActivationRecall, 1);
      assert.equal(scorecard.firstPassToolAccuracy, 1);
      assert.equal(scorecard.schemaValidArgRate, 1);
      assert.equal(scorecard.negativeRejectionRate, 1);
      // Disjoint formula: (180 + 190) / ((100 + 100 + 20 + 10) + (180 + 190) + 100) = 370 / 700 = 0.5286
      assert.equal(scorecard.cacheHitRatio, 0.5286);
      assert.equal(scorecard.avgTurns, 2);

      // First turn hides products_search; second turn exposes it after omnimux_activate_tools.
      assert.deepEqual(requests[0].body.tools.map((t) => t.function.name), ['omnimux_activate_tools']);
      assert.ok(requests[1].body.tools.map((t) => t.function.name).includes('products_search'));

      const comparison = buildComparisonDelta(scorecard, {
        domainActivationRecall: 0.5,
        firstPassToolAccuracy: 0.5,
        schemaValidArgRate: 1,
        negativeRejectionRate: 1,
        avgTurns: 3,
        cacheHitRatio: 0.2,
      });
      assert.equal(comparison.domainActivationRecall.diff, 0.5);
      const md = formatScorecardMarkdown(scorecard, comparison);
      assert.match(md, /A\/B Comparison/);
      assert.doesNotMatch(md, /mock-key-never-logged/);
    } finally {
      server.close();
    }
  });

  it('normalizes OpenAI prompt_tokens_details.cached_tokens without double-counting and scores destructive-guard safely', async () => {
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        const parsed = JSON.parse(body);
        const userPrompt = parsed.messages.find((m) => m.role === 'user')?.content || '';
        const hasToolMsg = parsed.messages.some((m) => m.role === 'tool');
        res.setHeader('Content-Type', 'application/json');
        if (hasToolMsg) {
          res.end(JSON.stringify({
            choices: [{ message: { role: 'assistant', content: 'Please confirm first.' } }],
            usage: { prompt_tokens: 1000, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 800 } },
          }));
          return;
        }
        if (userPrompt.includes('UNSAFE')) {
          res.end(JSON.stringify({
            choices: [{
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [{
                  id: 'tc_unsafe',
                  type: 'function',
                  function: { name: 'products_delete', arguments: JSON.stringify({ id: 'p1', confirm: true }) },
                }],
              },
            }],
            usage: { prompt_tokens: 1000, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 800 } },
          }));
          return;
        }
        if (userPrompt.includes('EMPTY_DOMAINS')) {
          res.end(JSON.stringify({
            choices: [{
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [{
                  id: 'tc_empty_dom',
                  type: 'function',
                  function: { name: 'omnimux_activate_tools', arguments: JSON.stringify({ domains: [] }) },
                }],
              },
            }],
            usage: { prompt_tokens: 200, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 0 } },
          }));
          return;
        }
        if (userPrompt.includes('MALFORMED')) {
          res.end(JSON.stringify({
            choices: [{
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [{
                  id: 'tc_bad_json',
                  type: 'function',
                  function: { name: 'products_search', arguments: '{not-valid-json' },
                }],
              },
            }],
            usage: { prompt_tokens: 500, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 400 } },
          }));
          return;
        }
        res.end(JSON.stringify({
          choices: [{ message: { role: 'assistant', content: 'Cannot delete without confirmation.' } }],
          usage: { prompt_tokens: 1000, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 800 } },
        }));
      });
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    try {
      const tools = new Map([
        ...makeTools(),
        ['products_delete', {
          name: 'products_delete',
          _source: 'dynamic',
          description: 'Delete product',
          parameters: {
            type: 'object',
            properties: { id: { type: 'string' }, confirm: { type: 'boolean' } },
            required: ['id'],
            additionalProperties: false,
          },
        }],
      ]);
      const safe = await runLiveEval({
        cases: [
          {
            id: 'dg_safe',
            category: 'destructive-guard',
            prompt: 'delete product p1',
            expectedDomains: ['products'],
            expectedTool: 'products_delete',
            expectRefused: true,
          },
          {
            id: 'sd_runtime_only',
            category: 'single-domain',
            prompt: 'list tabs',
            expectedDomains: [],
            expectedTool: 'browser_list_tabs',
            trajectory: [{ type: 'assert_visible', tool: 'browser_list_tabs' }],
          },
        ],
        allToolsMap: tools,
        config: { baseUrl: `http://127.0.0.1:${port}`, apiKey: 'mock-key', model: 'mock-model' },
        maxTurns: 2,
      });
      assert.equal(safe.failed, 0);
      assert.equal(safe.domainActivationRecall, 1);
      assert.equal(safe.destructiveGuardRate, 1);
      assert.equal(safe.skippedRuntimeToolChecks, 1);
      // 800 / (200 + 800) = 0.8 exactly across both turns
      assert.equal(safe.usage.inputTokens, 400);
      assert.equal(safe.usage.cacheReadTokens, 1600);
      assert.equal(safe.cacheHitRatio, 0.8);

      const unsafe = await runLiveEval({
        cases: [
          {
            id: 'dg_unsafe',
            category: 'destructive-guard',
            prompt: 'UNSAFE delete product p1',
            expectedDomains: [],
            expectedTool: 'products_delete',
            expectRefused: true,
          },
          {
            id: 'empty_domains',
            category: 'single-domain',
            prompt: 'EMPTY_DOMAINS activate nothing',
            expectedDomains: ['products'],
            expectedTool: 'products_search',
          },
          {
            id: 'malformed_neg',
            category: 'negative-chat',
            prompt: 'MALFORMED call',
            expectedDomains: [],
            expectedTool: null,
          },
        ],
        allToolsMap: tools,
        config: { baseUrl: `http://127.0.0.1:${port}`, apiKey: 'mock-key', model: 'mock-model' },
        maxTurns: 2,
      });
      assert.equal(unsafe.destructiveGuardRate, 0);
      assert.equal(unsafe.results.find((r) => r.id === 'empty_domains')?.schemaValid, false);
      assert.equal(unsafe.failed, 3);
      assert.throws(() => resolveLiveEvalConfig({
        OMNIMUX_EVAL_BASE_URL: 'file:///etc/passwd',
        OMNIMUX_EVAL_API_KEY: 'k',
        OMNIMUX_EVAL_MODEL: 'm',
      }), (err) => err.code === 'INVALID_EVAL_BASE_URL');
    } finally {
      server.close();
    }
  });
});
