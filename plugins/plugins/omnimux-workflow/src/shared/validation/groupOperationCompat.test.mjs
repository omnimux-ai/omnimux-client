import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { transformSync } from 'esbuild';
import {
  evaluateGroupOperationCompat,
  formatSupportedOperationsText,
} from './groupOperationCompat.ts';
import {
  intersectLineConstraints,
  narrowCatalogByRouting,
  narrowModelByLineConstraints,
  resolveDirectoryLineConstraints,
  setLineConstraintResolver,
} from './lineConstraints.ts';
import { findExecutionReadinessFailure } from './executionReadiness.ts';
import { managedVideoLinePricingFingerprint } from './managedVideoExecution.ts';
import { recomputeCanvasSlots } from '../graph/canvasSlotRecompute.ts';
import { planCanvasInputMutation } from '../graph/canvasInputMutationGateway.ts';
import { prepareExecutionSlotGraph } from '../graph/feedSlot/prepareExecutionSlotGraph.ts';

function promptOnlyOp(id, outputType, extra = {}) {
  return {
    id,
    listed: true,
    output: { type: outputType },
    inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', min: 1, max: 1 }],
    parameters: {},
    ...extra,
  };
}

function firstFrameVideoOp(extra = {}) {
  return {
    id: 'first_frame',
    aliases: ['i2v'],
    listed: true,
    output: { type: 'video' },
    inputs: [
      { slot: 'first_frame', type: 'image', role: 'first_frame', source: 'upstream_edge', min: 0, max: 1 },
      { slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', min: 1, max: 1 },
    ],
    parameters: { duration: { options: [{ value: 5 }], defaultValue: 5 } },
    ...extra,
  };
}

function managedVideoCatalog() {
  const t2vOp = promptOnlyOp('text_to_video', 'video', {
    aliases: ['t2v'],
    parameters: { duration: { options: [{ value: 5 }, { value: 10 }], defaultValue: 5 } },
  });
  const i2vOp = firstFrameVideoOp();
  const groupI2vOnly = {
    id: 'group-i2v',
    label: '首帧专线',
    enabled: true,
    default: true,
    effectiveVersion: 'v2',
    effectiveOperations: [i2vOp],
  };
  const groupFull = {
    id: 'group-full',
    label: '全功能专线',
    enabled: true,
    effectiveVersion: 'v2',
    effectiveOperations: [t2vOp, i2vOp],
  };
  const model = {
    id: 'vidu-managed',
    label: 'Vidu Managed',
    listed: true,
    visible: true,
    selectable: true,
    effectiveVideoVersion: 'v2',
    operations: [t2vOp, i2vOp],
    channelGroups: [groupI2vOnly, groupFull],
    parameters: {},
  };
  return {
    catalog: {
      source: 'omnimux',
      fingerprint: 'managed-fp-1',
      text: [],
      image: [],
      video: [model],
      audio: [],
      models: [model],
    },
    groupI2vOnly,
    groupFull,
  };
}

function nonManagedCatalog() {
  const t2vOp = promptOnlyOp('text_to_video', 'video', { aliases: ['t2v'] });
  const multiRefOp = {
    id: 'video_multi_ref',
    listed: true,
    output: { type: 'video' },
    inputs: [
      { slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', min: 1, max: 1 },
      { slot: 'reference_images', type: 'image', role: 'reference', source: 'upstream_edge', min: 0, max: 9 },
    ],
    parameters: {},
  };
  const videoModel = {
    id: 'seedance-legacy',
    label: 'Seedance Legacy',
    listed: true,
    visible: true,
    selectable: true,
    operations: [t2vOp, multiRefOp],
    channelGroups: [
      {
        id: 'cheap-ref-line',
        label: '特惠参考线',
        enabled: true,
        default: true,
        constraints: { operations: ['video_multi_ref'] },
      },
      {
        id: 'all-ops-line',
        label: '全量标准线',
        enabled: true,
        constraints: { operations: ['text_to_video', 'video_multi_ref'] },
      },
      {
        id: 'empty-ops-line',
        label: '维护空线路',
        enabled: true,
        constraints: { operations: [] },
      },
    ],
    parameters: {},
  };

  const t2iOp = promptOnlyOp('text_to_image', 'image', { aliases: ['t2i'] });
  const i2iOp = {
    id: 'image_to_image',
    aliases: ['i2i'],
    listed: true,
    output: { type: 'image' },
    inputs: [
      { slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', min: 1, max: 1 },
      { slot: 'images', type: 'image', role: 'reference', source: 'upstream_edge', min: 0, max: 4 },
    ],
    parameters: {},
  };
  const imageModel = {
    id: 'img-constrained',
    label: 'Img Constrained',
    listed: true,
    visible: true,
    selectable: true,
    operations: [t2iOp, i2iOp],
    channelGroups: [
      {
        id: 'img-t2i-only',
        label: '纯文生图线',
        enabled: true,
        default: true,
        constraints: { operations: ['text_to_image'] },
      },
      {
        id: 'img-both',
        label: '图文全能线',
        enabled: true,
        constraints: { operations: ['text_to_image', 'image_to_image'] },
      },
    ],
    parameters: {},
  };

  const ttsOp = promptOnlyOp('text_to_speech', 'audio', { aliases: ['tts'] });
  const musicOp = promptOnlyOp('text_to_music', 'audio', { aliases: ['music'] });
  const audioModel = {
    id: 'audio-constrained',
    label: 'Audio Constrained',
    listed: true,
    visible: true,
    selectable: true,
    operations: [ttsOp, musicOp],
    channelGroups: [
      {
        id: 'speech-only',
        label: '纯配音线',
        enabled: true,
        default: true,
        constraints: { operations: ['text_to_speech'] },
      },
    ],
    parameters: {},
  };

  return {
    source: 'omnimux',
    fingerprint: 'non-managed-fp-1',
    text: [],
    image: [imageModel],
    video: [videoModel],
    audio: [audioModel],
    models: [videoModel, imageModel, audioModel],
  };
}

describe('group × operation single-source compatibility (Issue #707)', () => {
  it('detects unsupported operation on managed video line and recovers after switching operation', () => {
    const { catalog, groupI2vOnly } = managedVideoCatalog();
    const routing = {
      strategy: 'auto',
      allowedGroups: [groupI2vOnly.id],
      channelGroupId: groupI2vOnly.id,
      sourceType: 'official',
      videoLineQuote: managedVideoLinePricingFingerprint(groupI2vOnly),
    };

    const blocked = evaluateGroupOperationCompat({
      catalog,
      outputType: 'video',
      params: { model: 'vidu-managed', operation: 'text_to_video', duration: 5, routing },
    });
    assert.equal(blocked.supported, false);
    assert.equal(blocked.unsupportedByGroup, true);
    assert.equal(blocked.reasonCode, 'operation_incompatible');
    assert.equal(blocked.groupId, 'group-i2v');
    assert.equal(blocked.groupLabel, '首帧专线');
    assert.deepEqual(blocked.supportedOperations.map((op) => op.id), ['first_frame']);
    assert.match(blocked.message ?? '', /首帧专线/);
    assert.match(blocked.message ?? '', /首帧/);

    const recovered = evaluateGroupOperationCompat({
      catalog,
      outputType: 'video',
      params: { model: 'vidu-managed', operation: 'first_frame', duration: 5, routing },
    });
    assert.equal(recovered.supported, true);
    assert.equal(recovered.unsupportedByGroup, false);
    assert.equal(recovered.reasonCode, undefined);
    assert.deepEqual(recovered.supportedOperations.map((op) => op.id), ['first_frame']);
  });

  it('enforces constraints.operations across video/image/audio even when setLineConstraintResolver(null) (host path)', () => {
    const catalog = nonManagedCatalog();
    setLineConstraintResolver(null);
    try {
      // Video host path
      const narrowedVideo = narrowCatalogByRouting(catalog, 'seedance-legacy', { allowedGroups: ['cheap-ref-line'] });
      const narrowedRow = narrowedVideo?.models?.find((m) => m.id === 'seedance-legacy');
      assert.deepEqual(narrowedRow?.operations?.map((op) => op.id), ['video_multi_ref']);

      const videoCompat = evaluateGroupOperationCompat({
        catalog,
        outputType: 'video',
        params: { model: 'seedance-legacy', operation: 'text_to_video', routing: { allowedGroups: ['cheap-ref-line'] } },
      });
      assert.equal(videoCompat.unsupportedByGroup, true);
      assert.equal(videoCompat.reasonCode, 'operation_incompatible');
      assert.deepEqual(videoCompat.supportedOperations.map((op) => op.id), ['video_multi_ref']);
      assert.equal(formatSupportedOperationsText(videoCompat.supportedOperations, 'zh'), '全能参考');

      // Image host path
      const imgCompat = evaluateGroupOperationCompat({
        catalog,
        outputType: 'image',
        params: { model: 'img-constrained', operation: 'image_to_image', routing: { allowedGroups: ['img-t2i-only'] } },
      });
      assert.equal(imgCompat.unsupportedByGroup, true);
      assert.equal(imgCompat.reasonCode, 'operation_incompatible');
      assert.deepEqual(imgCompat.supportedOperations.map((op) => op.id), ['text_to_image']);

      // Audio host path (using default official group when routing omits allowedGroups)
      const audioCompat = evaluateGroupOperationCompat({
        catalog,
        outputType: 'audio',
        params: { model: 'audio-constrained', operation: 'text_to_music' },
      });
      assert.equal(audioCompat.unsupportedByGroup, true);
      assert.equal(audioCompat.reasonCode, 'operation_incompatible');
      assert.equal(audioCompat.groupId, 'speech-only');
      assert.deepEqual(audioCompat.supportedOperations.map((op) => op.id), ['text_to_speech']);
    } finally {
      setLineConstraintResolver(null);
    }
  });

  it('preserves explicit empty constraints.operations: [] on intersection, narrowing, and compat evaluation', () => {
    const catalog = nonManagedCatalog();
    const intersection = intersectLineConstraints([
      { operations: ['text_to_video'] },
      { operations: ['video_multi_ref'] },
    ]);
    assert.deepEqual(intersection, { operations: [] });

    const videoModel = catalog.models.find((m) => m.id === 'seedance-legacy');
    const resolvedEmpty = resolveDirectoryLineConstraints(videoModel, undefined, { allowedGroups: ['empty-ops-line'] });
    assert.deepEqual(resolvedEmpty, { operations: [] });

    const narrowed = narrowModelByLineConstraints(videoModel, videoModel.id, { operations: [] });
    assert.deepEqual(narrowed.operations, []);

    const compat = evaluateGroupOperationCompat({
      catalog,
      outputType: 'video',
      params: { model: 'seedance-legacy', operation: 'text_to_video', routing: { allowedGroups: ['empty-ops-line'] } },
    });
    assert.equal(compat.supported, false);
    assert.equal(compat.unsupportedByGroup, true);
    assert.equal(compat.reasonCode, 'operation_incompatible');
    assert.deepEqual(compat.supportedOperations, []);
    assert.match(compat.message ?? '', /暂无可用生成方式/);
  });

  it('normalizes legacy operation aliases (i2v/t2v) and supports contract aliases', () => {
    const { catalog, groupI2vOnly } = managedVideoCatalog();
    const routing = {
      strategy: 'auto',
      allowedGroups: [groupI2vOnly.id],
      channelGroupId: groupI2vOnly.id,
      sourceType: 'official',
      videoLineQuote: managedVideoLinePricingFingerprint(groupI2vOnly),
    };
    const allowedAlias = evaluateGroupOperationCompat({
      catalog,
      outputType: 'video',
      params: { model: 'vidu-managed', operation: 'i2v', duration: 5, routing },
    });
    assert.equal(allowedAlias.supported, true);
    assert.equal(allowedAlias.currentOperationId, 'first_frame');

    const rejectedAlias = evaluateGroupOperationCompat({
      catalog,
      outputType: 'video',
      params: { model: 'vidu-managed', operation: 't2v', duration: 5, routing },
    });
    assert.equal(rejectedAlias.supported, false);
    assert.equal(rejectedAlias.unsupportedByGroup, true);
    assert.equal(rejectedAlias.currentOperationId, 'text_to_video');
  });

  it('does not block BYOK routes with official group constraints', () => {
    const catalog = nonManagedCatalog();
    const byokCompat = evaluateGroupOperationCompat({
      catalog,
      outputType: 'video',
      params: {
        model: 'seedance-legacy',
        operation: 'text_to_video',
        routing: { sourceType: 'byok', allowedGroups: ['byok-user-line'], channelGroupId: 'byok-user-line' },
      },
    });
    assert.equal(byokCompat.supported, true);
    assert.equal(byokCompat.unsupportedByGroup, false);
    assert.deepEqual(byokCompat.supportedOperations.map((op) => op.id), ['text_to_video', 'video_multi_ref']);
  });

  it('recomputeCanvasSlots overwrites stale compat while preserving drafts across retired line, unsupported variant, and constrained line', () => {
    // 1. Retired line in keepUnresolvedVisualDraft
    const { catalog: managedCat } = managedVideoCatalog();
    const retiredNode = {
      id: 'vid-retired',
      type: 'material',
      data: {
        nodeKind: 'generate',
        materialType: 'video',
        prompt: 'Keep prompt draft',
        params: {
          model: 'vidu-managed',
          operation: 'text_to_video',
          routing: { allowedGroups: ['retired-line'], channelGroupId: 'retired-line', sourceType: 'official' },
        },
        compat: { status: 'ok', readyToSubmit: true, operation: 'text_to_video', reasonCodes: [] },
      },
    };
    const recomputedRetired = recomputeCanvasSlots(retiredNode, { nodes: [retiredNode], edges: [] }, { catalog: managedCat }, retiredNode);
    assert.equal(recomputedRetired.data.prompt, 'Keep prompt draft');
    assert.equal(recomputedRetired.data.compat?.status, 'configuration_error');
    assert.equal(recomputedRetired.data.compat?.readyToSubmit, false);
    assert.deepEqual(recomputedRetired.data.compat?.reasonCodes, ['line_selection_required']);

    // 2. Managed line with unsupported operation or parameter combination (video && !video.variant)
    const { catalog: mCat, groupI2vOnly } = managedVideoCatalog();
    const managedUnsupportedNode = {
      id: 'vid-managed-bad',
      type: 'material',
      data: {
        nodeKind: 'generate',
        materialType: 'video',
        prompt: 'Keep managed draft',
        params: {
          model: 'vidu-managed',
          operation: 'text_to_video',
          duration: 5,
          routing: {
            strategy: 'auto',
            allowedGroups: [groupI2vOnly.id],
            channelGroupId: groupI2vOnly.id,
            sourceType: 'official',
            videoLineQuote: managedVideoLinePricingFingerprint(groupI2vOnly),
          },
        },
        compat: { status: 'ok', readyToSubmit: true, operation: 'text_to_video', reasonCodes: [] },
      },
    };
    const recomputedManaged = recomputeCanvasSlots(managedUnsupportedNode, { nodes: [managedUnsupportedNode], edges: [] }, { catalog: mCat }, managedUnsupportedNode);
    assert.equal(recomputedManaged.data.prompt, 'Keep managed draft');
    assert.equal(recomputedManaged.data.params.operation, 'text_to_video');
    assert.equal(recomputedManaged.data.compat?.status, 'configuration_error');
    assert.equal(recomputedManaged.data.compat?.readyToSubmit, false);
    assert.deepEqual(recomputedManaged.data.compat?.reasonCodes, ['operation_incompatible']);
    assert.deepEqual(recomputedManaged.data.compat?.supportedOperations?.map((o) => o.id), ['first_frame']);

    // 3. Constrained non-managed image node
    const legacyCat = nonManagedCatalog();
    const imgNode = {
      id: 'img-bad',
      type: 'material',
      data: {
        nodeKind: 'generate',
        materialType: 'image',
        prompt: 'Keep image draft',
        params: {
          model: 'img-constrained',
          operation: 'image_to_image',
          routing: { strategy: 'auto', allowedGroups: ['img-t2i-only'] },
        },
        compat: { status: 'ok', readyToSubmit: true, operation: 'image_to_image', reasonCodes: [] },
      },
    };
    const recomputedImg = recomputeCanvasSlots(imgNode, { nodes: [imgNode], edges: [] }, { catalog: legacyCat }, imgNode);
    assert.equal(recomputedImg.data.prompt, 'Keep image draft');
    assert.equal(recomputedImg.data.params.operation, 'image_to_image');
    assert.equal(recomputedImg.data.compat?.status, 'configuration_error');
    assert.equal(recomputedImg.data.compat?.readyToSubmit, false);
    assert.equal(recomputedImg.data.compat?.groupId, 'img-t2i-only');
    assert.deepEqual(recomputedImg.data.compat?.reasonCodes, ['operation_incompatible']);
    assert.deepEqual(recomputedImg.data.compat?.supportedOperations?.map((o) => o.id), ['text_to_image']);
  });

  it('prepareExecutionSlotGraph preserves unsupported operation and findExecutionReadinessFailure blocks with supported ops', () => {
    const catalog = nonManagedCatalog();
    setLineConstraintResolver(null);
    const badVideoNode = {
      id: 'vid-exec-bad',
      type: 'material',
      data: {
        nodeKind: 'generate',
        materialType: 'video',
        prompt: 'A cat running',
        params: {
          model: 'seedance-legacy',
          operation: 'text_to_video',
          routing: { strategy: 'auto', allowedGroups: ['cheap-ref-line'] },
        },
      },
    };

    const prepared = prepareExecutionSlotGraph([badVideoNode], [], catalog);
    const preparedNode = prepared.nodes[0];
    assert.equal(preparedNode.data.params.operation, 'text_to_video', 'must not silently fall back to video_multi_ref');

    const failure = findExecutionReadinessFailure(prepared.nodes, catalog, { nodes: prepared.nodes, edges: prepared.edges });
    assert.ok(failure, 'execution readiness must reject unsupported group x operation');
    assert.equal(failure.nodeId, 'vid-exec-bad');
    assert.equal(failure.reasonCode, 'operation_incompatible');
    assert.match(failure.message, /全能参考/);
  });

  it('MaterialNode updateNodeData routes group-selection routing changes through applyCanvasInputMutation to refresh compat', () => {
    const source = readFileSync(new URL('../../canvas/editor/components/MaterialNode/index.tsx', import.meta.url), 'utf8');
    const callback = source.match(/const updateNodeData = useCallback\(\s*([\s\S]*?),\s*\[[^\]]*\],\s*\);/)?.[1];
    const patch = source.match(/function patchNodeData\([\s\S]*?\n\}/)?.[0];
    assert.ok(callback && patch);
    const compiled = transformSync(`${patch}\nconst callback = ${callback};`, { loader: 'ts', target: 'es2022' }).code;

    const catalog = nonManagedCatalog();
    let graph = {
      nodes: [
        {
          id: 'target',
          type: 'material',
          position: { x: 0, y: 0 },
          data: {
            nodeKind: 'generate',
            materialType: 'image',
            prompt: 'Draw landscape',
            params: {
              model: 'img-constrained',
              operation: 'image_to_image',
              routing: { strategy: 'auto', allowedGroups: ['img-both'] },
            },
            compat: { status: 'ok', readyToSubmit: true, operation: 'image_to_image', reasonCodes: [] },
          },
        },
      ],
      edges: [],
    };
    let transactions = 0;
    let plainWrites = 0;
    const setNodes = (updater) => {
      plainWrites += 1;
      graph = { ...graph, nodes: updater(graph.nodes) };
    };
    const applyCanvasInputMutation = (mutation) => {
      transactions += 1;
      const result = planCanvasInputMutation(graph, mutation, { catalog });
      if (result.status === 'allowed') graph = result;
      return result;
    };
    const invokeUpdate = (updates) => new Function(
      'id', 'nodeData', 'setNodes', 'applyCanvasInputMutation',
      `${compiled}\nreturn callback;`,
    )('target', graph.nodes[0].data, setNodes, applyCanvasInputMutation)(updates);

    // Strategy-only change stays a plain write
    invokeUpdate({
      params: {
        ...graph.nodes[0].data.params,
        routing: { strategy: 'speed_first', allowedGroups: ['img-both'] },
      },
    });
    assert.equal(transactions, 0);
    assert.equal(plainWrites, 1);

    // Switching allowedGroups triggers applyCanvasInputMutation and refreshes compat
    invokeUpdate({
      params: {
        ...graph.nodes[0].data.params,
        routing: { strategy: 'auto', allowedGroups: ['img-t2i-only'] },
      },
    });
    assert.equal(transactions, 1);
    assert.equal(graph.nodes[0].data.compat?.status, 'configuration_error');
    assert.equal(graph.nodes[0].data.compat?.readyToSubmit, false);
    assert.deepEqual(graph.nodes[0].data.compat?.supportedOperations?.map((o) => o.id), ['text_to_image']);
  });
});
