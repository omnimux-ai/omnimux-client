import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  formatCrossPluginImpactNotice,
  MANIFEST_URL,
  speechToTextDefaultSources,
  verifyCrossPluginModelAlignment,
  verifyMediaParameterClassificationAndParity,
} from './verify-cross-plugin-model-alignment.mjs';
import {
  loadCatalogDefaults,
  getContractIndex,
  resolveModelId,
} from '../plugins/omnimux/src/catalog/contract/index.js';
import { DEFAULT_MEDIA } from '../plugins/omnimux/src/media/route.js';
import { CANVAS_GENERATION_POLICY } from '../plugins/omnimux-workflow/src/shared/generationPolicy.ts';
import { ASPECT_RATIO_GEOMETRIES } from '../plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/cfg/aspectRatioGeometry.ts';
import { resolveReadOnlySnapshot } from '../plugins/omnimux/src/catalog/cloud/current.js';

test('baseline repository contracts pass cross-plugin model alignment verification', () => {
  const report = verifyCrossPluginModelAlignment();
  assert.equal(report.ok, true, JSON.stringify(report.issues));
  assert.equal(report.exitCode, 0);
  assert.equal(report.issues.length, 0);
  assert.equal(report.alignment.whitelistModelsChecked, 0);
  assert.equal(report.alignment.defaultModelsChecked, 5);
  // #3763: the four speech-to-text default declarations are all read and compared.
  assert.equal(report.alignment.sttDefaultsChecked, 4);
  assert.ok(report.alignment.aspectRatiosChecked >= 8);
  // #1789 / #3516：能力 seam 现在只有 whisper-1 以 listed speech_to_text 进入画布。
  assert.equal(report.alignment.capabilityModelsChecked, 1);
  // presetWorkflows.js omits hardcoded text/video model ids so nodes follow live catalog defaults.
  assert.equal(report.alignment.templateModelsChecked, 0);
  assert.ok(report.alignment.dynamicDefaultsChecked >= 8);
  assert.ok(report.alignment.classifiedKeysChecked >= 10);
  assert.equal(report.alignment.dualSurfaceParityChecked, 2);
});

test('fails when an image or video model declares an unclassified new parameter', () => {
  const issues = [];
  verifyMediaParameterClassificationAndParity({
    hubCatalog: {
      image: [],
      video: [
        {
          id: 'synthetic-video-unclassified',
          parameters: {
            resolution: { options: [{ value: '720p', label: '720p' }], defaultValue: '720p' },
            camera_motion: { options: [{ value: 'pan', label: 'pan' }], defaultValue: 'pan' },
          },
          operations: [],
          channelGroups: [],
        },
      ],
    },
    issues,
  });
  assert.ok(
    issues.some((iss) => iss.code === 'cross_plugin_unclassified_media_parameter' && iss.message.includes('camera_motion')),
    JSON.stringify(issues),
  );
});

test('fails when a capability-seam model is not canonical in hub dispositions', () => {
  // The seam admits every listed speech model; an alias row on that seam would publish a
  // duplicate card, and a tombstone would resurrect a withdrawn model.
  const operations = [{ id: 'speech_to_text', listed: true, implementation: { seam: 'speechToText' } }];
  const index = {
    get: (id) => (id === 'seedasr-auc' ? { id, operations } : undefined),
    all: () => [{ id: 'seedasr-auc', operations }],
  };
  const report = verifyCrossPluginModelAlignment({
    index,
    dispositions: { dispositions: [{ id: 'seedasr-auc', disposition: 'alias', target: 'doubao-asr-bigmodel' }] },
    changedFiles: [],
  });
  assert.equal(report.ok, false);
  assert.ok(report.issues.some((issue) => issue.code === 'cross_plugin_capability_not_canonical'), JSON.stringify(report.issues));
});

test('accepts a shipped-template model id that is a documented alias', () => {
  const report = verifyCrossPluginModelAlignment({
    templateSources: [{ path: 'fixture/template.json', source: '{"model":"seedance-2.0"}' }],
    changedFiles: [],
  });
  assert.equal(report.ok, true, JSON.stringify(report.issues));
});

test('fails when a shipped template references an unlisted model id', () => {
  const report = verifyCrossPluginModelAlignment({
    templateSources: [{ path: 'fixture/template.json', source: '{"model":"seedance-0.9"}' }],
    changedFiles: [],
  });
  assert.equal(report.ok, false);
  assert.ok(report.issues.some((issue) => issue.code === 'cross_plugin_template_model_unresolved'), JSON.stringify(report.issues));
});

test('fails when a capability tool declares a seam no admission rule consumes', () => {
  const report = verifyCrossPluginModelAlignment({
    capabilityTools: { 'audio-transcription': 'speechToText', 'ghost-tool': 'ghostSeam' },
    capabilitySeams: ['speechToText'],
    changedFiles: [],
  });
  assert.equal(report.ok, false);
  assert.ok(report.issues.some((issue) => issue.code === 'cross_plugin_capability_tool_unknown_seam'), JSON.stringify(report.issues));
});

test('fails when a canvas default model is unlisted in hub specs', () => {
  const policy = structuredClone(CANVAS_GENERATION_POLICY);
  // #3516 后音频白名单只剩 suno；seed-audio-1.0 仍是 canonical 但无 listed 音频操作。
  policy.audio.defaultModelId = 'seed-audio-1.0';

  const report = verifyCrossPluginModelAlignment({ policy });
  assert.equal(report.ok, false);
  assert.equal(report.exitCode, 1);
  assert.ok(
    report.issues.some((i) => i.code === 'cross_plugin_default_model_unlisted' && i.modelId === 'seed-audio-1.0'),
    JSON.stringify(report.issues),
  );
});

test('fails when a canvas whitelist model is unlisted and unregistered', () => {
  const policy = structuredClone(CANVAS_GENERATION_POLICY);
  // Add canonical seed-audio-1.0 to image allowedModelIds (not listed for image modality)
  policy.image.allowedModelIds = [...policy.image.allowedModelIds, 'seed-audio-1.0'];
  // P1b: the exemption is registration itself (the retired requiredInAuto flag is gone),
  // so the negative case is a whitelist model that no manifest row registers at all.
  const manifest = JSON.parse(readFileSync(MANIFEST_URL, 'utf8'));
  manifest.models = manifest.models.filter((row) => row.productId !== 'seed-audio-1.0');

  const report = verifyCrossPluginModelAlignment({ policy, manifest });
  assert.equal(report.ok, false);
  assert.equal(report.exitCode, 1);
  assert.ok(
    report.issues.some((i) => i.code === 'cross_plugin_whitelist_unlisted' && i.modelId === 'seed-audio-1.0'),
    JSON.stringify(report.issues),
  );
});

test('fails when a canvas model is not canonical (alias or unknown)', () => {
  const policy = structuredClone(CANVAS_GENERATION_POLICY);
  // 两个负例口径不同、都必须被拒：gpt-image-2-5 现在连别名都不是（2026-09-14 评审次要-2 撤销该
  // 拼写），而 grok-imagine-image-2 仍是改名后保留的线内别名。
  policy.image.allowedModelIds = ['gpt-image-2-5', 'grok-imagine-image-2'];

  const index = getContractIndex();
  assert.equal(index.get('gpt-image-2-5'), undefined);
  assert.equal(resolveModelId(index, 'gpt-image-2-5'), undefined);
  assert.equal(resolveModelId(index, 'grok-imagine-image-2'), 'grok-imagine-image-2-0');

  const report = verifyCrossPluginModelAlignment({ policy });
  assert.equal(report.ok, false);
  assert.ok(
    report.issues.some((i) => i.code === 'cross_plugin_whitelist_not_canonical' && i.modelId === 'gpt-image-2-5'),
    JSON.stringify(report.issues),
  );
  assert.ok(
    report.issues.some((i) => i.code === 'cross_plugin_whitelist_not_canonical' && i.modelId === 'grok-imagine-image-2'),
    JSON.stringify(report.issues),
  );
});

test('fails when static generative defaults or whitelists are reintroduced', () => {
  const mediaWithHardcode = structuredClone(DEFAULT_MEDIA);
  mediaWithHardcode.providers.omnimux.models.image = 'gpt-image-2.5';
  const r1 = verifyCrossPluginModelAlignment({ mediaConfig: mediaWithHardcode, changedFiles: [] });
  assert.equal(r1.ok, false);
  assert.ok(r1.issues.some((i) => i.code === 'cross_plugin_hardcoded_generative_default'));

  const policyWithDefault = structuredClone(CANVAS_GENERATION_POLICY);
  policyWithDefault.video.defaultModelId = 'seedance-2-5';
  const r2 = verifyCrossPluginModelAlignment({ policy: policyWithDefault, changedFiles: [] });
  assert.equal(r2.ok, false);
  assert.ok(r2.issues.some((i) => i.code === 'cross_plugin_hardcoded_generative_default'));

  const policyWithWhitelist = structuredClone(CANVAS_GENERATION_POLICY);
  policyWithWhitelist.image.allowedModelIds = ['gpt-image-2.5'];
  const r3 = verifyCrossPluginModelAlignment({ policy: policyWithWhitelist, changedFiles: [] });
  assert.equal(r3.ok, false);
  assert.ok(r3.issues.some((i) => i.code === 'cross_plugin_hardcoded_generative_whitelist'));

  const defaultsWithHardcode = structuredClone(loadCatalogDefaults());
  defaultsWithHardcode.byOperation.text_to_image = 'gpt-image-2.5';
  const r4 = verifyCrossPluginModelAlignment({ catalogDefaults: defaultsWithHardcode, changedFiles: [] });
  assert.equal(r4.ok, false);
  assert.ok(r4.issues.some((i) => i.code === 'cross_plugin_hardcoded_generative_default'));
});

test('fails when catalog-defaults and canvas generationPolicy default models diverge', () => {
  const catalogDefaults = structuredClone(loadCatalogDefaults());
  catalogDefaults.byOperation.text_to_image = 'grok-imagine-image-2-0';
  const policy = structuredClone(CANVAS_GENERATION_POLICY);
  policy.image.defaultModelId = 'gpt-image-2.5';

  const report = verifyCrossPluginModelAlignment({ catalogDefaults, policy });
  assert.equal(report.ok, false);
  assert.ok(
    report.issues.some((i) => i.code === 'cross_plugin_default_mismatch'),
    JSON.stringify(report.issues),
  );
});

test('fails when media route and catalog-defaults diverge', () => {
  const catalogDefaults = structuredClone(loadCatalogDefaults());
  catalogDefaults.byOperation.text_to_image = 'gpt-image-2.5';
  const mediaConfig = structuredClone(DEFAULT_MEDIA);
  mediaConfig.providers.omnimux.models.image = 'grok-imagine-image-2-0';

  const report = verifyCrossPluginModelAlignment({ catalogDefaults, mediaConfig });
  assert.equal(report.ok, false);
  assert.ok(
    report.issues.some((i) => i.code === 'cross_plugin_media_route_mismatch'),
    JSON.stringify(report.issues),
  );
});

test('the four speech-to-text default declarations are read from the real modules', () => {
  const sources = speechToTextDefaultSources();
  assert.deepEqual(sources.map((entry) => entry.source), [
    'hub catalog-defaults (speech_to_text)',
    'hub media route (providers.omnimux.models.stt)',
    'workflow speechToText request schema',
    'hub stt file-upload fallback',
  ]);
  for (const entry of sources) assert.equal(entry.modelId, 'whisper-1', entry.source);
});

test('fails when any one of the four speech-to-text defaults drifts', () => {
  // (a) hub catalog-defaults drifts → the media-route comparison reports it.
  const hubDrift = structuredClone(loadCatalogDefaults());
  hubDrift.byOperation.speech_to_text = 'seedasr-auc';
  const hubReport = verifyCrossPluginModelAlignment({ catalogDefaults: hubDrift, changedFiles: [] });
  assert.equal(hubReport.ok, false);
  assert.ok(
    hubReport.issues.some((i) => i.code === 'cross_plugin_media_route_mismatch' && i.modelId === 'whisper-1'),
    JSON.stringify(hubReport.issues),
  );

  // (b) the workflow request schema drifts.
  const schemaReport = verifyCrossPluginModelAlignment({
    changedFiles: [],
    seamDefaults: { workflowSchema: 'seedasr-auc', hubFileUpload: 'whisper-1' },
  });
  assert.equal(schemaReport.ok, false);
  assert.ok(
    schemaReport.issues.some((i) => i.code === 'cross_plugin_stt_default_mismatch' && i.modelId === 'seedasr-auc'),
    JSON.stringify(schemaReport.issues),
  );

  // (c) the hub's file-upload fallback drifts.
  const fallbackReport = verifyCrossPluginModelAlignment({
    changedFiles: [],
    seamDefaults: { workflowSchema: 'whisper-1', hubFileUpload: 'doubao-asr-bigmodel' },
  });
  assert.equal(fallbackReport.ok, false);
  assert.ok(
    fallbackReport.issues.some((i) => i.code === 'cross_plugin_stt_default_mismatch' && i.modelId === 'doubao-asr-bigmodel'),
    JSON.stringify(fallbackReport.issues),
  );

  // (d) a declaration that disappears is a missing default, never a silent pass.
  const missingReport = verifyCrossPluginModelAlignment({
    changedFiles: [],
    seamDefaults: { workflowSchema: null, hubFileUpload: 'whisper-1' },
  });
  assert.equal(missingReport.ok, false);
  assert.ok(
    missingReport.issues.some((i) => i.code === 'cross_plugin_stt_default_missing'),
    JSON.stringify(missingReport.issues),
  );

  // Every case still reads and counts all four declarations.
  assert.equal(hubReport.alignment.sttDefaultsChecked, 4);
  assert.equal(schemaReport.alignment.sttDefaultsChecked, 4);
  assert.equal(missingReport.alignment.sttDefaultsChecked, 4);
});

test('fails when listed model declares an aspect ratio without SVG geometry in canvas', () => {
  const geometries = { ...ASPECT_RATIO_GEOMETRIES };
  delete geometries['16:9'];

  const report = verifyCrossPluginModelAlignment({ aspectRatioGeometries: geometries });
  assert.equal(report.ok, false);
  assert.ok(
    report.issues.some((i) => i.code === 'cross_plugin_aspect_ratio_geometry_missing'),
    JSON.stringify(report.issues),
  );
});

test('formatCrossPluginImpactNotice produces readable actionable guidance', () => {
  const notice = formatCrossPluginImpactNotice(['plugins/omnimux/src/catalog/specs/image-models.yaml']);
  assert.ok(notice.includes('MODEL CHANGE DETECTED'));
  assert.ok(notice.includes('image-models.yaml'));
  assert.ok(notice.includes('generationPolicy.ts'));
  assert.ok(notice.includes('aspectRatioGeometry.ts'));
  assert.ok(notice.includes('catalog-defaults.json'));
});

test('strict model-contract CLI combines cross-plugin failure in report issues', async () => {
  const { runVerify } = await import('./verify-model-contracts.mjs');
  const fakeCrossPlugin = () => ({
    ok: false,
    exitCode: 1,
    source: 'cross-plugin-model-alignment',
    issues: [{ level: 'error', code: 'cross_plugin_test_fail', message: 'test failure' }],
    notice: null,
    alignment: { whitelistModelsChecked: 0, defaultModelsChecked: 0, aspectRatiosChecked: 0 },
  });
  const original = process.stdout.write;
  process.stdout.write = () => true;
  try {
    const report = await runVerify(
      { mode: 'strict', strict: true, json: true },
      {
        verifyContracts: () => ({ ok: true, exitCode: 0, mode: 'strict', issues: [] }),
        verifyAutoServing: () => ({ ok: true, exitCode: 0, issues: [] }),
        verifyCrossPluginModelAlignment: fakeCrossPlugin,
      },
    );
    assert.equal(report.exitCode, 1);
    assert.equal(report.ok, false);
    assert.ok(report.issues.some((i) => i.code === 'cross_plugin_test_fail'));
  } finally {
    process.stdout.write = original;
  }
});

test('all channel groups pass pricing points integrity verification (Three Defenses)', async () => {
  const { execSync } = await import('node:child_process');
  assert.doesNotThrow(() => {
    execSync('node scripts/verify-pricing-points-integrity.test.mjs', { stdio: 'pipe' });
  });
});

test('rotated Contract v2 snapshot catches stale retired text enum ids', () => {
  const report = verifyCrossPluginModelAlignment({
    resolveTextToolModelIds: () => ['synthetic-text-v2-9.0', 'gemini-3.8-flash'],
    changedFiles: [],
  });
  assert.equal(report.ok, false);
  assert.ok(
    report.issues.some((i) => i.code === 'cross_plugin_rotated_text_enum_stale' && i.modelId === 'gemini-3.8-flash'),
    JSON.stringify(report.issues),
  );
});

test('rotated Contract v2 snapshot catches incompatible text-only default promotion', () => {
  const report = verifyCrossPluginModelAlignment({
    resolveTextToolModelIds: () => ['synthetic-text-only-9.0', 'synthetic-text-v2-9.0'],
    changedFiles: [],
  });
  assert.equal(report.ok, false);
  assert.ok(
    report.issues.some((i) => i.code === 'cross_plugin_rotated_text_enum_default'),
    JSON.stringify(report.issues),
  );
});

test('rotated Contract v2 snapshot catches missing vision_chat alias derivation', () => {
  const snapshot = structuredClone(resolveReadOnlySnapshot().snapshot);
  for (const model of snapshot.models) {
    if (model.id !== 'gemini-3.8-flash') continue;
    const chatOp = model.contract?.operations?.find((op) => op.id === 'chat');
    if (chatOp) {
      chatOp.inputs = [{ slot: 'prompt', type: 'text', required: true }];
    }
  }
  const report = verifyCrossPluginModelAlignment({ snapshot, changedFiles: [] });
  assert.equal(report.ok, false);
  assert.ok(
    report.issues.some((i) => i.code === 'cross_plugin_rotated_v2_alias_missing'),
    JSON.stringify(report.issues),
  );
});

