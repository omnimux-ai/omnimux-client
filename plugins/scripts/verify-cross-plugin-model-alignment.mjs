#!/usr/bin/env node
/**
 * Cross-Plugin Model Alignment Verifier.
 *
 * Ensures that model changes in the central Hub (plugins/omnimux) are atomically
 * and consistently synchronized with all consuming domain plugins (e.g. omnimux-workflow,
 * omnimux-video, omnimux-apps).
 *
 * Checks:
 * 1. Whitelist Listedness: Canvas policy allowedModelIds and defaultModelId must be
 *    canonical and listed (listed === true with verified+live status in Hub), unless
 *    registered in auto-serving-manifest.json (a registration is not a serving claim).
 *    Default models must ALWAYS be listed. P1b: whether a model is actually on sale is
 *    decided by the gateway snapshot at runtime, so there is no local "required in auto"
 *    flag left to judge here.
 * 2. Default Alignment: Central catalog-defaults.json, canvas policy defaultModelId,
 *    and media route defaults must agree on default models. #3763 adds the
 *    speech-to-text capability seam, whose default is declared in four places (hub
 *    catalog-defaults, media route, workflow request schema, hub file-upload
 *    fallback) and must agree in all four.
 * 3. Aspect Ratio UI Coverage: All aspect ratios declared by listed models must have
 *    SVG geometries in omnimux-workflow's aspectRatioGeometry.ts.
 * 4. Diff-Aware Notice: Detects Git modifications to model files and outputs an
 *    actionable cross-plugin synchronization notice for Agents.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  getContractIndex,
  loadDispositions,
  resolveModelId,
  loadCatalogDefaults,
} from '../plugins/omnimux/src/catalog/contract/index.js';
import { DEFAULT_MEDIA } from '../plugins/omnimux/src/media/route.js';
import { FILE_UPLOAD_MODEL as STT_FILE_UPLOAD_MODEL } from '../plugins/omnimux/src/media/stt.js';
import { CANVAS_GENERATION_POLICY, CANVAS_CAPABILITY_TOOLS, CANVAS_INPUT_CAPABILITY_SEAMS } from '../plugins/omnimux-workflow/src/shared/generationPolicy.ts';
import { DEFAULT_SPEECH_TO_TEXT_MODEL } from '../plugins/omnimux-workflow/src/shared/speechToText.ts';
import { ASPECT_RATIO_GEOMETRIES } from '../plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/cfg/aspectRatioGeometry.ts';
import { readCanvasCatalog } from '../plugins/omnimux-workflow/src/workflow/seam/canvasCatalog.ts';
import { resolveModelChannelGroups } from '../plugins/omnimux-workflow/src/shared/validation/channelGroups.ts';
import { buildModelCatalog } from '../plugins/omnimux/src/catalog/list.js';
import {
  resetCurrentSnapshotResolver,
  resolveReadOnlySnapshot,
  setCurrentSnapshotResolver,
} from '../plugins/omnimux/src/catalog/cloud/current.js';
import { resolveExecutionPlan } from '../plugins/omnimux/src/media/execution-plan.js';
import { DEFAULT_TEXT } from '../plugins/omnimux/src/text/catalog.js';
import { resolveTextToolModelIds } from '../plugins/omnimux/src/text/mount.js';
import {
  CORE_CURATED_MEDIA_PARAMS,
  KNOWN_DEFERRED_ADVANCED_PARAMS,
  getAspectRatioCssBox,
} from '../packages/client-shared/src/model-contracts.js';
import { projectMediaParameterDomains } from '../packages/generation-capabilities/src/index.js';
import { estimateChannelMediaCost } from '../packages/client-shared/src/model-contracts.js';
import { resolveEffectiveImageParams } from '../plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/imageParams/imageParamAdapter.ts';
import { resolveEffectiveVideoParams } from '../plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/videoParamAdapter.ts';

/** The canvas channel module: it may format and classify, never re-declare a line or a price. */
export const CANVAS_CHANNEL_MODULE = 'plugins/omnimux-workflow/src/shared/validation/channelGroups.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const MANIFEST_URL = new URL('../plugins/omnimux/src/catalog/contract/auto-serving-manifest.json', import.meta.url);

export const PRIMARY_KIND_OPERATIONS = Object.freeze({
  image: 'text_to_image',
  video: 'text_to_video',
  text: 'chat',
  audio: 'text_to_music',
  // #3763: transcription is a capability seam, not a canvas whitelist entry, so it
  // never appeared in this table and the four places that declare its default could
  // drift apart with no gate noticing. `stt` is the media-route key.
  stt: 'speech_to_text',
});

/**
 * The four places that declare the speech-to-text default.
 *
 * The canvas policy has no `stt` whitelist, so the kind-level triad above only
 * covers two of them (hub catalog-defaults and the media route). The workflow
 * request schema and the hub's file-upload fallback are read here as well: one
 * of the four drifting alone must be a red gate.
 */
export function speechToTextDefaultSources(options = {}) {
  const catalogDefaults = options.catalogDefaults ?? loadCatalogDefaults();
  const mediaConfig = options.mediaConfig ?? DEFAULT_MEDIA;
  const seamDefaults = options.seamDefaults ?? {
    workflowSchema: DEFAULT_SPEECH_TO_TEXT_MODEL,
    hubFileUpload: STT_FILE_UPLOAD_MODEL,
  };
  return [
    { source: 'hub catalog-defaults (speech_to_text)', modelId: catalogDefaults?.byOperation?.speech_to_text ?? null },
    { source: 'hub media route (providers.omnimux.models.stt)', modelId: mediaConfig?.providers?.omnimux?.models?.stt ?? null },
    { source: 'workflow speechToText request schema', modelId: seamDefaults.workflowSchema ?? null },
    { source: 'hub stt file-upload fallback', modelId: seamDefaults.hubFileUpload ?? null },
  ];
}

/** Shipped templates that hardcode a model id; checked against the hub index. */
export const TEMPLATE_MODEL_SOURCES = Object.freeze([
  'plugins/omnimux-workflow/src/client/projects/presetWorkflows.js',
  'plugins/omnimux-apps/src/shared/builtinCatalogData.ts',
]);

/**
 * Model ids a shipped template references.
 * @param {string} source
 * @returns {string[]}
 */
export function templateModelIds(source) {
  const ids = new Set()
  for (const match of String(source ?? '').matchAll(/"model"\s*:\s*"([^"]+)"/g)) {
    const id = match[1].trim()
    if (id) ids.add(id)
  }
  return [...ids]
}

/**
 * Read the shipped template sources. Tests can inject `templateSources` instead
 * of touching the working tree.
 * @param {{ templateSources?: Array<{ path?: string, source: string }>, rootDir?: string }} [options]
 * @returns {Array<{ path: string, source: string }>}
 */
export function templateModelSources(options = {}) {
  if (Array.isArray(options.templateSources)) return options.templateSources
  const rootDir = options.rootDir ?? root
  const sources = []
  for (const path of TEMPLATE_MODEL_SOURCES) {
    try {
      sources.push({ path, source: readFileSync(join(rootDir, path), 'utf8') })
    } catch (error) {
      // omnimux-client ships 12 packages; a template package not imported here
      // (e.g. omnimux-apps) has no source. Skip only when its package directory
      // is genuinely absent; a missing file inside a shipped package still throws.
      const packageDir = join(rootDir, path.split('/').slice(0, 2).join('/'))
      if (error.code === 'ENOENT' && !existsSync(packageDir)) continue
      throw error
    }
  }
  return sources
}

/**
 * Detect files in Git diff that touch model contracts.
 * @param {string} [cwd]
 * @returns {string[]}
 */
export function detectGitModelChanges(cwd = root) {
  try {
    const out = execFileSync('git', ['--no-optional-locks', 'status', '--porcelain'], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out
      .split('\n')
      .map((line) => line.slice(3).trim())
      .filter((file) => (
        file.startsWith('plugins/omnimux/src/catalog/specs/') ||
        file.endsWith('dispositions.json') ||
        file.endsWith('catalog-defaults.json') ||
        file.endsWith('auto-serving-manifest.json')
      ));
  } catch (_e) {
    return [];
  }
}

/**
 * Format a high-visibility impact notice when model files are modified.
 * @param {string[]} changedFiles
 * @returns {string}
 */
export function formatCrossPluginImpactNotice(changedFiles) {
  const fileLines = changedFiles.map((f) => `│    * ${f}`).join('\n');
  return [
    '┌─────────────────────────────────────────────────────────────────────────────┐',
    '│ 🔔 [MODEL CHANGE DETECTED] Hub Model Contracts Modified:                   │',
    fileLines,
    '│                                                                             │',
    '│ 📌 Required Cross-Plugin Synchronization Checklist:                         │',
    '│    1. plugins/omnimux-workflow/src/shared/generationPolicy.ts              │',
    '│       -> Keep static defaultModelId/allowedModelIds empty; canvas consumes   │',
    '│          live Hub catalog projection                                       │',
    '│    2. plugins/omnimux-workflow/.../cfg/aspectRatioGeometry.ts               │',
    '│       -> Ensure any new aspect ratios have SVG geometry presets             │',
    '│    3. plugins/omnimux/src/catalog/contract/catalog-defaults.json            │',
    '│       -> Keep generative defaults empty (managed by default-model.js);      │',
    '│          only non-generative seams like speech_to_text remain               │',
    '│    4. plugins/omnimux/src/media/route.js                                    │',
    '│       -> Keep DEFAULT_MEDIA.models generative keys "" (only stt pinned)     │',
    '│    5. Test & Acceptance:                                                    │',
    '│       -> Run `node scripts/verify-model-contracts.mjs --strict`             │',
    '│       -> Verify end-to-end canvas submission (resolveCanvasSubmission)       │',
    '└─────────────────────────────────────────────────────────────────────────────┘',
  ].join('\n');
}

/** Check all image/video parameter keys against curated & deferred registries and verify dual-surface parity. */
export function verifyMediaParameterClassificationAndParity({ hubCatalog, directSubmitSource, issues }) {
  const issue = (code, message, modelId) => issues.push({
    level: 'error',
    code: `cross_plugin_${code}`,
    message,
    ...(modelId ? { modelId } : {}),
  });

  let classifiedKeysChecked = 0;
  let dualSurfaceParityChecked = 0;

  const allowedByKind = {
    image: new Set([...CORE_CURATED_MEDIA_PARAMS.image, ...KNOWN_DEFERRED_ADVANCED_PARAMS.image]),
    video: new Set([...CORE_CURATED_MEDIA_PARAMS.video, ...KNOWN_DEFERRED_ADVANCED_PARAMS.video]),
  };

  const inspectKeys = (modelId, kind, sourceLabel, parameters) => {
    if (!parameters || typeof parameters !== 'object') return;
    const allowed = allowedByKind[kind];
    for (const key of Object.keys(parameters)) {
      classifiedKeysChecked++;
      if (!allowed.has(key)) {
        issue(
          'unclassified_media_parameter',
          `Unclassified ${kind} parameter "${key}" declared on "${modelId}" (${sourceLabel}). ` +
          `Either promote "${key}" to CORE_CURATED_MEDIA_PARAMS.${kind} (wiring Canvas, Media Viewer, and direct-submit.js) ` +
          `or explicitly register it in KNOWN_DEFERRED_ADVANCED_PARAMS.${kind}.`,
          modelId,
        );
      }
    }
  };

  const checkCatalog = (catalog, label) => {
    for (const kind of ['image', 'video']) {
      for (const row of catalog?.[kind] ?? []) {
        inspectKeys(row.id, kind, `${label}:${kind}.parameters`, row.parameters);
        for (const op of row.operations ?? []) {
          inspectKeys(row.id, kind, `${label}:${kind}.operations.${op.id}.parameters`, op.parameters);
        }
        for (const group of row.channelGroups ?? []) {
          for (const op of group.effectiveOperations ?? []) {
            inspectKeys(row.id, kind, `${label}:${kind}.channelGroups.${group.id}.effectiveOperations.${op.id}.parameters`, op.parameters);
          }
        }
      }
    }
  };

  if (hubCatalog) {
    checkCatalog(hubCatalog, 'hub');
  }

  // Verify direct-submit.js forwards every curated parameter for image and video.
  if (typeof directSubmitSource === 'string') {
    const fieldPatterns = {
      aspectRatio: /aspectRatio\s*:\s*params\??\.aspectRatio/,
      resolution: /resolution\s*:\s*params\??\.resolution/,
      quality: /quality\s*:\s*params\??\.quality/,
      background: /background\s*:\s*params\??\.background/,
      outputFormat: /outputFormat\s*:\s*params\??\.outputFormat/,
      duration: /duration\s*:\s*params\??\.duration/,
      sound: /sound\s*:\s*params\??\.hasSound/,
    };
    const allCurated = [...new Set([...CORE_CURATED_MEDIA_PARAMS.image, ...CORE_CURATED_MEDIA_PARAMS.video])];
    for (const paramKey of allCurated) {
      const pattern = fieldPatterns[paramKey];
      const ok = pattern ? pattern.test(directSubmitSource) : directSubmitSource.includes(paramKey);
      if (!ok) {
        issue(
          'direct_submit_missing_param',
          `omnimux-viewer direct-submit.js must forward curated parameter "${paramKey}".`,
        );
      }
    }
  }

  // Dual-surface synthetic parity probe (Canvas adapter vs shared projection kernel used by Media Viewer).
  const syntheticImageModel = {
    id: 'parity-image-1',
    label: 'Parity Image',
    parameters: {
      aspectRatio: { options: [{ value: '2:3', label: '2:3' }, { value: '3:2', label: '3:2' }, { value: 'adaptive', label: '自适应' }], defaultValue: 'adaptive' },
      resolution: { options: [{ value: '1K', label: '1K' }, { value: '2K', label: '2K' }, { value: '4K', label: '4K' }], defaultValue: '2K', caseInsensitive: true },
      quality: { options: [{ value: 'low', label: 'low' }, { value: 'medium', label: 'medium' }, { value: 'high', label: 'high' }], defaultValue: 'medium' },
      background: { options: [{ value: 'opaque', label: 'opaque' }, { value: 'transparent', label: 'transparent' }], defaultValue: 'opaque' },
      outputFormat: { options: [{ value: 'png', label: 'png' }, { value: 'webp', label: 'webp' }], defaultValue: 'png' },
    },
    operations: [{ id: 'text_to_image', label: '文生图', listed: true, output: { type: 'image' }, inputs: [] }],
    channelGroups: [
      {
        id: 'standard',
        label: '标准版',
        default: true,
        enabled: true,
        constraints: { parameters: { resolution: { fixed: '1K' }, quality: { supported: false } } },
        pricing: {
          quoteKind: 'tiered',
          tiers: [
            { when: { resolution: '1K' }, unitUsd: 0.02, points: 0.2 },
            { when: { resolution: '4K' }, unitUsd: 0.12, points: 1.2 },
          ],
        },
      },
      {
        id: 'pro',
        label: '专业版',
        enabled: true,
        pricing: {
          quoteKind: 'tiered',
          tiers: [
            { when: { resolution: '1K', quality: 'low' }, unitUsd: 0.02, points: 0.2 },
            { when: { resolution: '4K', quality: 'high' }, unitUsd: 0.2, points: 2 },
          ],
        },
      },
    ],
  };

  const imgCatalog = { models: [syntheticImageModel], image: [syntheticImageModel], video: [], text: [], audio: [] };
  const canvasImgStd = resolveEffectiveImageParams({
    params: { model: 'parity-image-1', routing: { allowedGroups: ['standard'] } },
    schema: syntheticImageModel.parameters,
    modelItem: syntheticImageModel,
    catalog: imgCatalog,
  });
  const viewerImgStd = projectMediaParameterDomains({
    kind: 'image',
    model: { raw: syntheticImageModel },
    channel: syntheticImageModel.channelGroups[0],
  });
  dualSurfaceParityChecked++;
  if (
    canvasImgStd.resolution !== viewerImgStd.resolution.defaultValue
    || viewerImgStd.resolution.readOnly !== true
    || canvasImgStd.quality !== undefined
    || viewerImgStd.quality.options.length !== 0
    || canvasImgStd.aspectRatio !== viewerImgStd.aspectRatio.defaultValue
  ) {
    issue('dual_surface_image_parity_mismatch', 'Canvas and Media Viewer diverged on constrained image parameter projection.', 'parity-image-1');
  }

  for (const ratio of ['2:3', '3:2', 'adaptive']) {
    const box = getAspectRatioCssBox(ratio, 20);
    if (box.width < 6 || box.height < 6) {
      issue('aspect_ratio_box_collapsed', `Aspect ratio "${ratio}" produced collapsed box ${JSON.stringify(box)}.`, 'parity-image-1');
    }
  }

  const proLow = estimateChannelMediaCost({ pricing: syntheticImageModel.channelGroups[1].pricing, kind: 'image', count: 1, dimensions: { resolution: '1K', quality: 'low' } });
  const proHigh = estimateChannelMediaCost({ pricing: syntheticImageModel.channelGroups[1].pricing, kind: 'image', count: 2, dimensions: { resolution: '4K', quality: 'high' } });
  if (proLow?.points !== 0.2 || proHigh?.points !== 4) {
    issue('tiered_cost_estimate_mismatch', `Tiered image cost estimate failed parity: low=${JSON.stringify(proLow)}, high=${JSON.stringify(proHigh)}.`, 'parity-image-1');
  }

  const syntheticVideoModel = {
    id: 'parity-video-1',
    label: 'Parity Video',
    effectiveVideoVersion: '2026-12',
    parameters: {},
    operations: [{ id: 'text_to_video', label: '文生视频', listed: true, output: { type: 'video' }, inputs: [] }],
    channelGroups: [
      {
        id: 'fixed-silent',
        label: '固定无声线',
        default: true,
        enabled: true,
        effectiveVersion: '2026-12',
        effectiveOperations: [
          {
            id: 'text_to_video',
            label: '文生视频',
            listed: true,
            output: { type: 'video' },
            inputs: [],
            parameters: {
              aspectRatio: { options: [{ value: '2:3', label: '2:3' }, { value: 'adaptive', label: '自适应' }], defaultValue: 'adaptive' },
              resolution: { options: [{ value: '720p', label: '720p' }], defaultValue: '720p' },
              duration: { range: { min: 4, max: 12, step: 1 }, defaultValue: 4 },
            },
          },
        ],
        pricing: { quoteKind: 'linear', quoteUnit: 'second', billingMode: 'per_second', effectiveUnitPriceUsd: 0.08, pointsEstimate: 4 },
      },
    ],
  };
  const vidCatalog = { models: [syntheticVideoModel], video: [syntheticVideoModel], image: [], text: [], audio: [] };
  const canvasVid = resolveEffectiveVideoParams({
    params: { model: 'parity-video-1', operation: 'text_to_video', routing: { channelGroupId: 'fixed-silent', allowedGroups: ['fixed-silent'] } },
    schema: syntheticVideoModel.parameters,
    modelItem: syntheticVideoModel,
    catalog: vidCatalog,
    effectiveVideoGroup: syntheticVideoModel.channelGroups[0],
  });
  const viewerVid = projectMediaParameterDomains({
    kind: 'video',
    model: { raw: syntheticVideoModel },
    channel: syntheticVideoModel.channelGroups[0],
    operationId: 'text_to_video',
  });
  dualSurfaceParityChecked++;
  if (
    canvasVid.resolution !== viewerVid.resolution.defaultValue
    || viewerVid.resolution.readOnly !== true
    || canvasVid.hasSoundSupport !== viewerVid.sound.supported
    || viewerVid.sound.supported !== false
    || canvasVid.aspectRatio !== viewerVid.aspectRatio.defaultValue
  ) {
    issue('dual_surface_video_parity_mismatch', 'Canvas and Media Viewer diverged on grouped video parameter projection.', 'parity-video-1');
  }
  const vidCost = estimateChannelMediaCost({ pricing: syntheticVideoModel.channelGroups[0].pricing, kind: 'video', duration: 10 });
  if (vidCost?.points !== 8) {
    issue('per_second_cost_estimate_mismatch', `Per-second video cost estimate failed parity: ${JSON.stringify(vidCost)}.`, 'parity-video-1');
  }

  return { classifiedKeysChecked, dualSurfaceParityChecked };
}

/**
 * Verify cross-plugin model alignment.
 * @param {object} [options]
 * @returns {{
 *   ok: boolean,
 *   exitCode: number,
 *   source: string,
 *   issues: Array<{ level: string, code: string, message: string, modelId?: string }>,
 *   notice: string | null,
 *   alignment: {
 *     whitelistModelsChecked: number,
 *     defaultModelsChecked: number,
 *     sttDefaultsChecked: number,
 *     aspectRatiosChecked: number,
 *   }
 * }}
 */
export function verifyCrossPluginModelAlignment(options = {}) {
  const issues = [];
  const issue = (code, message, modelId) => issues.push({
    level: 'error',
    code: `cross_plugin_${code}`,
    message,
    ...(modelId ? { modelId } : {}),
  });

  let index, dispositions, catalogDefaults, policy, mediaConfig, geometries, manifest;

  try {
    index = options.index ?? getContractIndex(options.specsDir);
    dispositions = options.dispositions ?? loadDispositions();
    catalogDefaults = options.catalogDefaults ?? loadCatalogDefaults();
    policy = options.policy ?? CANVAS_GENERATION_POLICY;
    mediaConfig = options.mediaConfig ?? DEFAULT_MEDIA;
    geometries = options.aspectRatioGeometries ?? ASPECT_RATIO_GEOMETRIES;
    manifest = options.manifest ?? JSON.parse(readFileSync(options.manifestPath ?? MANIFEST_URL, 'utf8'));
  } catch (err) {
    issue('load_failed', err.message);
    return finish(issues, null, { whitelistModelsChecked: 0, defaultModelsChecked: 0, sttDefaultsChecked: 0, aspectRatiosChecked: 0, channelGroupsChecked: 0, capabilityModelsChecked: 0, templateModelsChecked: 0, dynamicDefaultsChecked: 0 });
  }

  const governed = new Map((dispositions?.dispositions ?? []).map((row) => [row.id, row.disposition]));
  const manifestMap = new Map((manifest?.models ?? []).map((row) => [row.productId, row]));

  let whitelistModelsChecked = 0;
  let defaultModelsChecked = 0;
  let aspectRatiosChecked = 0;

  // 0. Static Hardcode-Free Invariant (generative defaults must remain dynamic)
  for (const kind of ['text', 'image', 'video', 'audio']) {
    const primaryOp = PRIMARY_KIND_OPERATIONS[kind];
    const hubDefault = catalogDefaults?.byOperation?.[primaryOp];
    if (typeof hubDefault === 'string' && hubDefault.trim()) {
      issue(
        'hardcoded_generative_default',
        `catalog-defaults.byOperation.${primaryOp} still hardcodes "${hubDefault}". Generative defaults must stay unset in static contracts.`,
        hubDefault,
      );
    }
    const canvasDefault = policy?.[kind]?.defaultModelId;
    if (typeof canvasDefault === 'string' && canvasDefault.trim()) {
      issue(
        'hardcoded_generative_default',
        `Canvas ${kind} generationPolicy.defaultModelId still hardcodes "${canvasDefault}". Must remain "".`,
        canvasDefault,
      );
    }
    const allowed = policy?.[kind]?.allowedModelIds;
    if (Array.isArray(allowed) && allowed.length > 0) {
      issue(
        'hardcoded_generative_whitelist',
        `Canvas ${kind} generationPolicy.allowedModelIds is non-empty (${allowed.join(', ')}). Must remain [].`,
        allowed[0],
      );
    }
    if (kind !== 'text') {
      const mediaDefault = mediaConfig?.providers?.omnimux?.models?.[kind];
      if (typeof mediaDefault === 'string' && mediaDefault.trim()) {
        issue(
          'hardcoded_generative_default',
          `media route DEFAULT_MEDIA.providers.omnimux.models.${kind} still hardcodes "${mediaDefault}". Must remain "".`,
          mediaDefault,
        );
      }
    }
  }

  // 1. Whitelist Listedness & Canonical Check
  for (const [kind, entry] of Object.entries(policy ?? {})) {
    const defaultModel = entry.defaultModelId;
    const allowed = entry.allowedModelIds ?? [];
    const candidates = new Set([defaultModel, ...allowed].filter(Boolean));

    for (const modelId of candidates) {
      whitelistModelsChecked++;
      const resolved = resolveModelId(index, modelId);
      const isCanonical = resolved === modelId && governed.get(modelId) === 'canonical';
      if (!isCanonical) {
        issue('whitelist_not_canonical', `Model "${modelId}" in canvas ${kind} policy is not canonical in hub dispositions`, modelId);
        continue;
      }
      const model = index.get(modelId);
      if (!model) {
        issue('whitelist_unknown', `Model "${modelId}" in canvas ${kind} policy does not exist in hub specs`, modelId);
        continue;
      }

      const hasListedOp = (model.operations ?? []).some((op) => op.listed === true && op.output?.type === kind);
      const isDefault = modelId === defaultModel;
      const manifestRow = manifestMap.get(modelId);
      const isExemptUnlisted = Boolean(manifestRow);

      // Default models must ALWAYS be listed and ready.
      if (isDefault && !hasListedOp) {
        issue(
          'default_model_unlisted',
          `Default model "${modelId}" for canvas ${kind} is unlisted (listed=false) in hub specs. ` +
          `Every defaultModelId must have verified+live evidence and a listed operation.`,
          modelId,
        );
        continue;
      }

      // Allowed models must either have a listed operation or be a registered stub.
      if (!hasListedOp && !isExemptUnlisted) {
        issue(
          'whitelist_unlisted',
          `Model "${modelId}" in canvas ${kind} allowedModelIds is unlisted (listed=false) in hub specs. ` +
          `Canvas submitGuard will reject this model at runtime. Provide verified+live evidence or register it in auto-serving-manifest.json.`,
          modelId,
        );
      }
    }
  }

  // 2. Default Model Triad Alignment
  for (const [kind, primaryOp] of Object.entries(PRIMARY_KIND_OPERATIONS)) {
    defaultModelsChecked++;
    const hubDefault = catalogDefaults?.byOperation?.[primaryOp];
    const canvasDefault = policy?.[kind]?.defaultModelId;
    if (hubDefault && canvasDefault && hubDefault !== canvasDefault) {
      issue(
        'default_mismatch',
        `Default model mismatch for ${kind}: hub catalog-defaults has "${hubDefault}" for ${primaryOp}, ` +
        `but omnimux-workflow generationPolicy has "${canvasDefault}". Synchronize both default models.`,
        hubDefault,
      );
    }

    if (kind !== 'text') {
      const mediaDefault = mediaConfig?.providers?.omnimux?.models?.[kind];
      if (mediaDefault && hubDefault && mediaDefault !== hubDefault) {
        issue(
          'media_route_mismatch',
          `Default media model mismatch for ${kind}: mediaConfig.models has "${mediaDefault}" ` +
          `but hub catalog-defaults has "${hubDefault}". Synchronize route.js with catalog-defaults.json.`,
          mediaDefault,
        );
      }
    }
  }

  // 2b. Capability-seam default alignment (speech-to-text, #3763).
  // Transcription has no canvas whitelist, so the triad above reaches only two of its
  // four declarations. All four are read as one set here — the media route is counted
  // but not re-reported, so a single drift produces a single issue. A model the
  // anonymous snapshot does not sell still needs all four to name the same id.
  const sttSources = speechToTextDefaultSources({ catalogDefaults, mediaConfig, seamDefaults: options.seamDefaults });
  const sttDefault = catalogDefaults?.byOperation?.speech_to_text ?? null;
  let sttDefaultsChecked = 0;
  for (const entry of sttSources) {
    sttDefaultsChecked++;
    if (!entry.modelId) {
      issue('stt_default_missing', `Speech-to-text default is not declared by ${entry.source}.`);
      continue;
    }
    if (entry.source.includes('media route')) continue; // already reported by the triad above
    if (sttDefault && entry.modelId !== sttDefault) {
      issue(
        'stt_default_mismatch',
        `Speech-to-text default mismatch: ${entry.source} declares "${entry.modelId}" but hub ` +
        `catalog-defaults has "${sttDefault}". All four declarations must name the same model.`,
        entry.modelId,
      );
    }
  }

  // 3. Aspect Ratio UI Coverage
  if (geometries) {
    const checkedRatios = new Set();
    const models = index?.all ? index.all() : (index?.byId ? Array.from(index.byId.values()) : []);
    for (const model of models) {
      const isMedia = (model.operations ?? []).some((op) => op.listed && (op.output?.type === 'image' || op.output?.type === 'video'));
      if (!isMedia) continue;

      const ratioOpts = model.parameters?.aspectRatio?.options;
      if (Array.isArray(ratioOpts)) {
        for (const opt of ratioOpts) {
          const ratioVal = typeof opt === 'object' && opt !== null && 'value' in opt ? opt.value : opt;
          if (typeof ratioVal !== 'string' || !ratioVal.trim()) continue;
          const normalized = ratioVal.trim();
          if (checkedRatios.has(normalized)) continue;
          checkedRatios.add(normalized);
          aspectRatiosChecked++;

          if (!geometries[normalized]) {
            issue(
              'aspect_ratio_geometry_missing',
              `Aspect ratio "${normalized}" declared by listed model "${model.id}" has no SVG geometry preset ` +
              `in omnimux-workflow aspectRatioGeometry.ts. The canvas popover will fail to render this card.`,
              model.id,
            );
          }
        }
      }
    }
  }

  // 4. Channel-line parity: the canvas consumes the hub's projected channelGroups.
  //
  // The canvas may not import hub internals, so the lines travel with the catalog DTO
  // through the capabilities seam. What must hold is that the canvas's own resolution
  // of those rows is exactly the hub projection — same ids, labels, prices, constraints
  // and enabled flags — and that the canvas module declares no line set or price of its
  // own. A drift here shows the user one channel and charges for another.
  let channelGroupsChecked = 0;
  try {
    const snapshot = options.snapshot ?? resolveReadOnlySnapshot().snapshot;
    const hub = options.hubCatalog ?? buildModelCatalog({ env: {}, snapshot });
    const canvas = readCanvasCatalog((name) => (name === 'modelCatalog' ? { list: () => hub } : undefined));
    const hubById = new Map((hub.models ?? []).map((row) => [row.id, row]));
    for (const kind of ['text', 'image', 'video', 'audio']) {
      for (const row of canvas[kind] ?? []) {
        const hubRow = hubById.get(row.id);
        if (!hubRow) {
          issue('channel_row_unknown_in_hub', `Canvas ${kind} row "${row.id}" is not in the hub catalog DTO.`, row.id);
          continue;
        }
        const directory = hubRow.channelGroups ?? [];
        const delivered = row.channelGroups ?? [];
        channelGroupsChecked++;
        if (JSON.stringify(delivered) !== JSON.stringify(directory)) {
          issue(
            'channel_groups_not_directory',
            `Canvas ${kind} row "${row.id}" channelGroups differ from the hub projection. ` +
            `delivered=${JSON.stringify(delivered)} directory=${JSON.stringify(directory)}`,
            row.id,
          );
          continue;
        }
        // The canvas's own resolution must add nothing but the picker's classification flags.
        const resolved = resolveModelChannelGroups(row.id, delivered, null);
        const strip = (group) => ({
          id: group.id,
          label: group.label,
          badge: group.badge ?? null,
          wireGroup: group.wireGroup ?? null,
          pricing: group.pricing ?? null,
          constraints: group.constraints ?? null,
          sla: group.sla ?? null,
          enabled: group.enabled !== false,
          default: group.default === true,
        });
        if (JSON.stringify(resolved.map(strip)) !== JSON.stringify(directory.map(strip))) {
          issue(
            'channel_resolution_drift',
            `Canvas resolution for "${row.id}" is not the directory rows: ` +
            `${JSON.stringify(resolved.map(strip))} vs ${JSON.stringify(directory.map(strip))}`,
            row.id,
          );
        }
      }
    }
    const moduleSource = readFileSync(join(root, CANVAS_CHANNEL_MODULE), 'utf8');
    if (/MODEL_CHANNEL_GROUPS/.test(moduleSource)) {
      issue('channel_local_table_remains', `Canvas ${CANVAS_CHANNEL_MODULE} still declares a local line table.`);
    }
    if (/pointsEstimate\s*:\s*-?\d/.test(moduleSource)) {
      issue('channel_local_price_remains', `Canvas ${CANVAS_CHANNEL_MODULE} still hardcodes a points estimate.`);
    }
    // Curation must stay aligned with the directory: a curated model the canvas can offer
    // has to arrive with at least one routable line, otherwise the picker shows an empty pool.
    for (const [kind, entry] of Object.entries(policy ?? {})) {
      for (const modelId of entry.allowedModelIds ?? []) {
        const row = (canvas[kind] ?? []).find((candidate) => candidate.id === modelId);
        if (!row) continue;
        if (!Array.isArray(row.channelGroups) || row.channelGroups.length === 0) {
          issue(
            'channel_curation_without_line',
            `Canvas ${kind} policy curates "${modelId}", but the catalog projection delivers no gateway line for it.`,
            modelId,
          );
        }
      }
    }
    if (channelGroupsChecked === 0) {
      issue('channel_groups_unchecked', 'The canvas catalog exposed no channel-bearing row; the parity check proved nothing.');
    }
  } catch (err) {
    issue('channel_groups_check_failed', err.message);
  }

  // 4b. Dynamic Default Resolution Agreement (bundled & synthetic rotated snapshots)
  let dynamicDefaultsChecked = 0;
  if (!options.hubCatalog) {
    try {
      const baseSnapshot = options.snapshot ?? resolveReadOnlySnapshot().snapshot;
      if (baseSnapshot && Array.isArray(baseSnapshot.models)) {
        const verifySnapshotAgreement = (snap, label) => {
          const hubCatalog = buildModelCatalog({ env: {}, snapshot: snap });
          const canvasCatalog = readCanvasCatalog((name) => (name === 'modelCatalog' ? { list: () => hubCatalog } : undefined));
          setCurrentSnapshotResolver(() => ({
            snapshot: snap,
            source: 'bundled',
            digest: `align-${label}`,
            presentationDigest: `align-${label}`,
          }));
          try {
            for (const kind of ['text', 'image', 'video', 'audio']) {
              dynamicDefaultsChecked++;
              const hubDefault = hubCatalog.defaults?.[kind] || '';
              const canvasDefault = canvasCatalog.defaults?.[kind] || '';
              if (!hubDefault) {
                issue('dynamic_default_empty', `[${label}] buildModelCatalog resolved empty default for ${kind}.`);
                continue;
              }
              if (hubDefault !== canvasDefault) {
                issue(
                  'dynamic_default_mismatch',
                  `[${label}] hub default "${hubDefault}" disagrees with canvas projection "${canvasDefault}" for ${kind}.`,
                  hubDefault,
                );
              }
              if (kind !== 'text') {
                const plan = resolveExecutionPlan({
                  kind,
                  req: { prompt: 'probe' },
                  current: { scenarioBindings: { [kind]: { channel: 'official' } } },
                  env: {},
                });
                if (plan.modelId !== hubDefault) {
                  issue(
                    'dynamic_execution_plan_mismatch',
                    `[${label}] resolveExecutionPlan returned "${plan.modelId}" while hub catalog resolved "${hubDefault}" for ${kind}.`,
                    plan.modelId,
                  );
                }
              }
            }
          } finally {
            resetCurrentSnapshotResolver();
          }
          return { hubCatalog, canvasCatalog };
        };

        verifySnapshotAgreement(baseSnapshot, 'bundled');

        // Synthetic rotated gateway snapshot: retire legacy image/video/text models and introduce unseen Contract v2 models.
        const rotated = structuredClone(baseSnapshot);
        const cloneRotatedModel = (oldId, newId) => {
          const tpl = rotated.models.find((m) => m.id === oldId);
          if (!tpl) return null;
          const next = structuredClone(tpl);
          next.id = newId;
          next.displayName = newId;
          if (next.contract) {
            next.contract.model_id = newId;
            if (Array.isArray(next.contract.operations)) {
              next.contract.operations = next.contract.operations.map((op) => ({ ...op, listed: true }));
            }
          }
          return next;
        };
        const imgRotated = cloneRotatedModel('gpt-image-2.5', 'synthetic-image-9.0');
        const vidRotated = cloneRotatedModel('seedance-2-5', 'synthetic-video-9.0');
        const retiredTextId = rotated.models.some((m) => m.id === 'gemini-3.8-flash')
          ? 'gemini-3.8-flash'
          : (rotated.models.find((m) => Array.isArray(m.contract?.operations) && m.contract.operations.some((op) => op.id === 'chat'))?.id ?? '');
        const textRotated = retiredTextId ? cloneRotatedModel(retiredTextId, 'synthetic-text-v2-9.0') : null;
        const textOnlyRotated = retiredTextId ? cloneRotatedModel(retiredTextId, 'synthetic-text-only-9.0') : null;
        if (textRotated?.contract?.operations) {
          const chatOp = textRotated.contract.operations.find((op) => op.id === 'chat');
          if (chatOp) {
            textRotated.contract.operation_ids = ['chat'];
            textRotated.contract.operations = [{ ...chatOp, id: 'chat', executable: true, listed: true }];
          }
        }
        if (textOnlyRotated?.contract?.operations) {
          const chatOp = textOnlyRotated.contract.operations.find((op) => op.id === 'chat');
          if (chatOp) {
            textOnlyRotated.contract.operation_ids = ['chat'];
            textOnlyRotated.contract.input_modalities = ['text'];
            textOnlyRotated.contract.operations = [{
              ...chatOp,
              id: 'chat',
              executable: true,
              listed: true,
              inputs: [{ slot: 'prompt', type: 'text', required: true }],
            }];
          }
        }
        if (imgRotated && vidRotated) {
          const retiredIds = new Set(['gpt-image-2.5', 'seedance-2-5', ...(retiredTextId ? [retiredTextId] : [])]);
          rotated.models = [
            ...rotated.models.filter((m) => !retiredIds.has(m.id)),
            imgRotated,
            vidRotated,
            ...(textRotated ? [textRotated] : []),
            ...(textOnlyRotated ? [textOnlyRotated] : []),
          ];
          rotated.defaults = {
            ...rotated.defaults,
            text_to_image: 'synthetic-image-9.0',
            text_to_video: 'synthetic-video-9.0',
            ...(textRotated ? { chat: 'synthetic-text-v2-9.0' } : {}),
          };
          if (textRotated) {
            delete rotated.defaults.vision_chat;
            delete rotated.defaults.document_analyze;
          }
          const { hubCatalog, canvasCatalog } = verifySnapshotAgreement(rotated, 'rotated');
          if (hubCatalog.defaults.image !== 'synthetic-image-9.0' || canvasCatalog.defaults.image !== 'synthetic-image-9.0') {
            issue('rotated_default_failed', `Rotated snapshot failed to pick synthetic-image-9.0 (hub=${hubCatalog.defaults.image}, canvas=${canvasCatalog.defaults.image}).`);
          }
          if (hubCatalog.defaults.video !== 'synthetic-video-9.0' || canvasCatalog.defaults.video !== 'synthetic-video-9.0') {
            issue('rotated_default_failed', `Rotated snapshot failed to pick synthetic-video-9.0 (hub=${hubCatalog.defaults.video}, canvas=${canvasCatalog.defaults.video}).`);
          }
          if (textRotated) {
            if (hubCatalog.defaults.text !== 'synthetic-text-v2-9.0' || canvasCatalog.defaults.text !== 'synthetic-text-v2-9.0') {
              issue('rotated_default_failed', `Rotated snapshot failed to pick synthetic-text-v2-9.0 (hub=${hubCatalog.defaults.text}, canvas=${canvasCatalog.defaults.text}).`);
            }
            if (hubCatalog.defaultsByOperation?.vision_chat !== 'synthetic-text-v2-9.0') {
              issue(
                'rotated_v2_alias_missing',
                `Rotated Contract v2 snapshot failed to derive defaultsByOperation.vision_chat === "synthetic-text-v2-9.0" (got "${hubCatalog.defaultsByOperation?.vision_chat ?? ''}").`,
                'synthetic-text-v2-9.0',
              );
            }
            const resolveTextIdsFn = options.resolveTextToolModelIds ?? resolveTextToolModelIds;
            const textEnum = resolveTextIdsFn(options.textConfig ?? DEFAULT_TEXT, undefined, rotated);
            if (!Array.isArray(textEnum) || textEnum[0] !== 'synthetic-text-v2-9.0') {
              issue(
                'rotated_text_enum_default',
                `Rotated snapshot text tool enum must promote "synthetic-text-v2-9.0" first (got ${JSON.stringify(textEnum)}).`,
                'synthetic-text-v2-9.0',
              );
            }
            if (Array.isArray(textEnum) && textEnum.includes(retiredTextId)) {
              issue(
                'rotated_text_enum_stale',
                `Rotated snapshot text tool enum leaked retired model "${retiredTextId}".`,
                retiredTextId,
              );
            }
            const visionRows = (hubCatalog.text ?? []).filter((row) => (
              row && row.selectable !== false && row.executionStatus === 'ready'
              && (row.operations ?? []).some((op) => (
                op && op.listed === true
                && (op.id === 'vision_chat' || (Array.isArray(op.aliases) && op.aliases.includes('vision_chat')))
              ))
            ));
            const visionIds = visionRows.map((row) => row.id);
            if (
              !visionIds.includes('synthetic-text-v2-9.0')
              || visionIds.includes(retiredTextId)
              || visionIds.includes('synthetic-text-only-9.0')
            ) {
              issue(
                'rotated_v2_capability_filter',
                `Rotated vision_chat projection must include synthetic-text-v2-9.0 and exclude ${retiredTextId} / synthetic-text-only-9.0 (got ${JSON.stringify(visionIds)}).`,
                'synthetic-text-v2-9.0',
              );
            }
          }
        }
      }
    } catch (err) {
      resetCurrentSnapshotResolver();
      issue('dynamic_alignment_failed', err.message);
    }
  }

  // 5. Capability-seam admission (models the canvas serves outside the generative whitelists)
  // A capability tool such as audio transcription reaches its models through a contract seam, not
  // through CANVAS_GENERATION_POLICY. That path stays safe only while every model it can admit is
  // a canonical contract row with a LISTED operation on the seam, so it is gated here as well.
  const capabilitySeams = options.capabilitySeams ?? CANVAS_INPUT_CAPABILITY_SEAMS;
  const capabilityTools = options.capabilityTools ?? CANVAS_CAPABILITY_TOOLS;
  let capabilityModelsChecked = 0;
  for (const [tool, seam] of Object.entries(capabilityTools ?? {})) {
    if (!capabilitySeams.includes(seam)) {
      issue('capability_tool_unknown_seam', `Canvas capability tool "${tool}" declares seam "${seam}", which no admission rule consumes.`, tool);
    }
  }
  for (const model of index?.all?.() ?? []) {
    const bound = (model.operations ?? []).some((op) => op.listed === true
      && capabilitySeams.includes(op.implementation?.seam ?? op.execution?.seam));
    if (!bound) continue;
    capabilityModelsChecked++;
    if (resolveModelId(index, model.id) !== model.id || governed.get(model.id) !== 'canonical') {
      issue(
        'capability_not_canonical',
        `Model "${model.id}" reaches the canvas through a capability seam but is not canonical in hub dispositions. ` +
        `Capability admission must never publish an alias, tombstone or undispositioned row.`,
        model.id,
      );
    }
  }

  // 5b. Shipped template model ids must resolve to a listed hub model.
  // A template may use a documented alias (`seedance-2.0` → `seedance-2-0`), but
  // an alias that no longer resolves, or a retired id, must fail here rather than
  // surface as a runtime break in a brand-new user's first app.
  let templateModelsChecked = 0;
  for (const entry of templateModelSources(options)) {
    for (const rawId of templateModelIds(entry.source)) {
      templateModelsChecked++;
      const canonical = resolveModelId(index, rawId);
      const model = canonical ? index.get(canonical) : undefined;
      if (!model || model.listed !== true) {
        issue(
          'template_model_unresolved',
          `Template "${entry.path}" references model "${rawId}"` +
            (canonical && canonical !== rawId ? ` (alias of "${canonical}")` : '') +
            ' but it does not resolve to a listed hub model. Update the template or register the alias.',
          rawId,
        );
      }
    }
  }

  // 6. Media Parameter Classification & Dual-Surface Parity Check
  let classifiedKeysChecked = 0;
  let dualSurfaceParityChecked = 0;
  try {
    const activeHubCatalog = options.hubCatalog ?? buildModelCatalog({
      env: {},
      snapshot: options.snapshot ?? resolveReadOnlySnapshot().snapshot,
    });
    const directSubmitPath = join(root, 'plugins/omnimux-viewer/src/media-viewer/direct-submit.js');
    const directSubmitSource = options.directSubmitSource ?? (existsSync(directSubmitPath) ? readFileSync(directSubmitPath, 'utf8') : undefined);
    const paramCheck = verifyMediaParameterClassificationAndParity({
      hubCatalog: activeHubCatalog,
      directSubmitSource,
      issues,
    });
    classifiedKeysChecked = paramCheck.classifiedKeysChecked;
    dualSurfaceParityChecked = paramCheck.dualSurfaceParityChecked;
  } catch (err) {
    issue('media_param_parity_check_failed', err.message);
  }

  // 7. Diff-Aware Notice
  const changedFiles = options.changedFiles ?? detectGitModelChanges();
  const notice = changedFiles.length > 0 ? formatCrossPluginImpactNotice(changedFiles) : null;

  return finish(issues, notice, {
    whitelistModelsChecked,
    defaultModelsChecked,
    sttDefaultsChecked,
    aspectRatiosChecked,
    channelGroupsChecked,
    capabilityModelsChecked,
    templateModelsChecked,
    dynamicDefaultsChecked,
    classifiedKeysChecked,
    dualSurfaceParityChecked,
  });
}

function finish(issues, notice, alignment) {
  const ok = issues.length === 0;
  return {
    ok,
    exitCode: ok ? 0 : 1,
    source: 'cross-plugin-model-alignment',
    issues,
    notice,
    alignment,
  };
}

// Standalone CLI execution
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const report = verifyCrossPluginModelAlignment();
  if (report.notice) {
    console.log(report.notice);
  }
  if (!report.ok) {
    console.error(`❌ Cross-Plugin Model Alignment FAILED (${report.issues.length} issue(s)):`);
    for (const iss of report.issues) {
      console.error(`  - [${iss.code}] ${iss.message}`);
    }
    process.exit(1);
  } else {
    console.log(`✅ Cross-Plugin Model Alignment OK: ${report.alignment.whitelistModelsChecked} whitelist models, ${report.alignment.defaultModelsChecked} defaults, ${report.alignment.aspectRatiosChecked} aspect ratios, ${report.alignment.channelGroupsChecked ?? 0} channel groups verified.`);
    process.exit(0);
  }
}
