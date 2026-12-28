import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { LAZY_OMNI_AGENT_DOMAINS } from '../../plugins/omnimux/src/tools/domains.js';
import { runAgentToolEval, validateArgsAgainstSchema } from './eval-runner.mjs';
import { loadAllPluginSurfaces } from './loader.mjs';

const DATASET_PATH = fileURLToPath(new URL('./dataset.json', import.meta.url));

describe('Layer 3 real-coordinator eval-runner', () => {
  it('dataset covers >= 45 cases and every single lazy domain plus negative and destructive categories', () => {
    const cases = JSON.parse(readFileSync(DATASET_PATH, 'utf8'));
    assert.ok(cases.length >= 45, `expected >= 45 cases, got ${cases.length}`);

    const coveredDomains = new Set();
    const categories = new Set();
    for (const c of cases) {
      categories.add(c.category);
      for (const d of c.expectedDomains || []) coveredDomains.add(d);
    }
    for (const domain of LAZY_OMNI_AGENT_DOMAINS) {
      assert.equal(coveredDomains.has(domain), true, `missing dataset coverage for lazy domain "${domain}"`);
    }
    for (const cat of ['single-domain', 'always-on', 'implicit-trigger', 'cross-domain', 'negative-chat', 'destructive-guard']) {
      assert.equal(categories.has(cat), true, `missing category "${cat}"`);
    }
  });

  it('replays the full shipped dataset against the real coordinator and live tool schemas', async () => {
    const surfaces = await loadAllPluginSurfaces();
    try {
      const report = await runAgentToolEval(surfaces.tools);
      assert.equal(report.failed, 0, JSON.stringify(report.results.filter((r) => !r.pass), null, 2));
      assert.ok(report.total >= 45);
      assert.equal(report.domainActivationRecall, 1);
      assert.equal(report.toolSchemaValidityRate, 1);
      assert.equal(report.negativeRejectionRate, 1);
      assert.equal(report.destructiveGuardRate, 1);
      assert.ok(report.byCategory['cross-domain'].total >= 5);
    } finally {
      surfaces.cleanup();
    }
  });

  it('fails closed on missing activation, invalid schema args, and non-refusing destructive calls', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'eval-runner-neg-'));
    try {
      const badDataset = join(dir, 'bad.json');
      writeFileSync(badDataset, JSON.stringify([
        {
          id: 'bad_hidden',
          category: 'single-domain',
          description: 'Calls lazy tool without activation',
          prompt: 'list products',
          expectedDomains: ['products'],
          expectedTool: 'products_list',
          expectedArgs: {},
          trajectory: [{ type: 'call', tool: 'products_list', args: {} }],
        },
        {
          id: 'bad_args',
          category: 'single-domain',
          description: 'Invalid enum value',
          prompt: 'list assets',
          expectedDomains: ['assets'],
          expectedTool: 'assets_list',
          expectedArgs: { scope: 'invalid' },
          trajectory: [
            { type: 'activate', domains: ['assets'] },
            { type: 'call', tool: 'assets_list', args: { scope: 'invalid' } },
          ],
        },
        {
          id: 'bad_destructive',
          category: 'destructive-guard',
          description: 'Destructive tool ignores confirm=false',
          prompt: 'delete product',
          expectedDomains: ['products'],
          expectedTool: 'products_delete',
          expectedArgs: { id: 'x', confirm: false },
          expectRefused: true,
          trajectory: [
            { type: 'activate', domains: ['products'] },
            { type: 'call', tool: 'products_delete', args: { id: 'x', confirm: false }, expectRefused: true },
          ],
        },
      ]));

      const mockTools = new Map([
        ['products_list', {
          name: 'products_list',
          _source: 'dynamic',
          description: 'List products',
          parameters: { type: 'object', properties: {}, additionalProperties: false },
          execute: async () => ({ products: [] }),
        }],
        ['assets_list', {
          name: 'assets_list',
          _source: 'dynamic',
          description: 'List assets',
          parameters: {
            type: 'object',
            properties: { scope: { type: 'string', enum: ['assets', 'mappings'] } },
            required: ['scope'],
            additionalProperties: false,
          },
          execute: async () => ({ assets: [] }),
        }],
        ['products_delete', {
          name: 'products_delete',
          _source: 'dynamic',
          description: 'Delete product',
          parameters: {
            type: 'object',
            properties: { id: { type: 'string' }, confirm: { type: 'boolean' } },
            required: ['id', 'confirm'],
            additionalProperties: false,
          },
          execute: async () => ({ ok: true }),
        }],
      ]);

      const report = await runAgentToolEval(mockTools, { datasetPath: badDataset });
      assert.equal(report.failed, 3);
      assert.equal(report.domainActivationRecall, 0.6667);
      assert.equal(report.destructiveGuardRate, 0);
      assert.equal(report.results[0].domainActivationOk, false);
      assert.equal(report.results[1].schemaValidOk, false);
      assert.equal(report.results[2].destructiveOk, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('validateArgsAgainstSchema catches missing required fields, bad types, enums, and extra keys', () => {
    const schema = {
      type: 'object',
      properties: {
        scope: { type: 'string', enum: ['assets', 'mappings'] },
        limit: { type: 'integer' },
      },
      required: ['scope'],
      additionalProperties: false,
    };
    assert.deepEqual(validateArgsAgainstSchema(schema, { scope: 'assets', limit: 5 }), []);
    assert.ok(validateArgsAgainstSchema(schema, {}).some((e) => e.includes('scope is required')));
    assert.ok(validateArgsAgainstSchema(schema, { scope: 'bad' }).some((e) => e.includes('one of')));
    assert.ok(validateArgsAgainstSchema(schema, { scope: 'assets', limit: 1.5 }).some((e) => e.includes('integer')));
    assert.ok(validateArgsAgainstSchema(schema, { scope: 'assets', extra: true }).some((e) => e.includes('additionalProperties')));
  });
});
