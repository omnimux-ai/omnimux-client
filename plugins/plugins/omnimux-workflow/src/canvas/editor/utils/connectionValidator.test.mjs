import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateConnection, validateConnectionDetailed, rejectReasonKey } from './connectionValidator.ts';
import { createCompatTestCatalog } from '../../../shared/validation/compatTestCatalog.ts';
import zh from '../../i18n/dict.zh.ts';
import en from '../../i18n/dict.en.ts';
const catalog = createCompatTestCatalog();
const target = { id: 'target', type: 'material', data: { materialType: 'image', nodeKind: 'generate', selectedTool: 'image-to-image', params: { model: 'alias-img', operation: 'image_to_image' } } };
const source = (id, type = 'image', data = {}) => ({ id, type: 'material', data: { materialType: type, nodeKind: 'import', selectedTool: 'import', mimeType: `${type}/png`, ...data } });
test('fifth edge beyond max four is accepted without a capacity verdict', () => {
  const images = Array.from({ length: 5 }, (_, i) => source(`i${i}`));
  const edges = images.slice(0, 4).map((node) => ({ id: node.id, source: node.id, target: target.id }));
  const connection = { source: 'i4', target: target.id };
  const result = validateConnectionDetailed(connection, [target, ...images], edges, catalog);
  assert.deepEqual(result, { valid: true });
  assert.equal(result.reasonCode, undefined); assert.equal(validateConnection(connection, [target, ...images], edges, catalog), true);
});
for (const [name, inputCatalog, data] of [['no catalog', null, {}], ['undefined catalog', undefined, {}], ['unknown model', catalog, {}], ['MIME unsupported', catalog, { mimeType: 'image/gif' }], ['oversized', catalog, { fileSize: 100e6 }]]) {
  test(`${name} never rejects a structurally valid media supply`, () => {
    const dst = name === 'unknown model' ? { ...target, data: { ...target.data, params: { model: 'unknown' } } } : target;
    const detail = validateConnectionDetailed({ source: 'source', target: target.id }, [dst, source('source', 'image', data)], [], inputCatalog);
    assert.equal(detail.valid, true); assert.equal(detail.blockedBy, undefined);
  });
}
for (const [name, connection, nodes, edges] of [
  ['self_connection', { source: 'target', target: 'target' }, [target], []],
  ['missing_node', { source: 'missing', target: 'target' }, [target], []],
  ['duplicate_edge', { source: 'source', target: 'target' }, [target, source('source')], [{ id: 'e', source: 'source', target: 'target' }]],
  ['type_contract', { source: 'source', target: 'target' }, [target, source('source', 'video')], []],
  ['cycle', { source: 'b', target: 'a' }, [{ ...target, id: 'a' }, { ...target, id: 'b' }], [{ id: 'e', source: 'a', target: 'b' }]],
]) {
  test(`Stage 1 still rejects ${name}`, () => {
    const detail = validateConnectionDetailed(connection, nodes, edges, catalog);
    assert.equal(detail.valid, false); assert.equal(detail.reasonCode, name);
    assert.ok(zh[rejectReasonKey(name)]); assert.ok(en[rejectReasonKey(name)]);
  });
}
test('JSON document can connect to a video generation node', () => {
  const videoTarget = { id: 'video-target', type: 'material', data: {
    materialType: 'video', nodeKind: 'generate', selectedTool: 'video-generation',
    params: { model: 'vid-frames', operation: 'first_last_frame' },
  } };
  const documentSource = source('doc', 'document', { mimeType: 'application/json' });
  const detail = validateConnectionDetailed({ source: 'doc', target: videoTarget.id }, [videoTarget, documentSource], [], catalog);
  assert.equal(detail.valid, true);
  assert.equal(detail.blockedBy, undefined);
});

test('JSON document cannot connect to a text-to-text node', () => {
  const textTarget = { id: 'text-target', type: 'material', data: {
    materialType: 'text', nodeKind: 'generate', selectedTool: 'text-to-text',
    params: { model: 'text-model', operation: 'text_generate' },
  } };
  const documentSource = source('doc', 'document', { mimeType: 'application/json' });
  const detail = validateConnectionDetailed({ source: 'doc', target: textTarget.id }, [textTarget, documentSource], [], catalog);
  assert.equal(detail.valid, false);
  assert.equal(detail.reasonCode, 'type_contract');
});

test('a prompt edge is structurally valid', () => {
  assert.equal(validateConnectionDetailed({ source: 'source', target: 'target' }, [target, source('source', 'text')], [], null).valid, true);
});
test('capacity and operation failures are not edge rejection messages', () => {
  for (const code of ['slot_capacity', 'min_unsatisfied', 'operation_incompatible']) assert.equal(rejectReasonKey(code), 'edge.reject.invalid');
  assert.equal(rejectReasonKey('cycle'), 'edge.reject.cycle');
});

test('video can connect to video_frame_capture image node only', () => {
  const captureTarget = {
    id: 'cap-1',
    type: 'material',
    data: {
      materialType: 'image',
      nodeKind: 'import',
      selectedTool: 'import',
      origin: 'video_frame_capture',
    },
  };
  const ordinaryImportTarget = {
    id: 'img-import-1',
    type: 'material',
    data: {
      materialType: 'image',
      nodeKind: 'import',
      selectedTool: 'import',
    },
  };
  const videoSrc = source('vid-1', 'video', { mimeType: 'video/mp4' });
  const audioSrc = source('aud-1', 'audio', { mimeType: 'audio/mpeg' });

  assert.deepEqual(validateConnectionDetailed({ source: 'vid-1', target: 'cap-1' }, [captureTarget, videoSrc], [], catalog), { valid: true });

  const plainImportVerdict = validateConnectionDetailed({ source: 'vid-1', target: 'img-import-1' }, [ordinaryImportTarget, videoSrc], [], catalog);
  assert.equal(plainImportVerdict.valid, false);
  assert.equal(plainImportVerdict.reasonCode, 'type_contract');

  const audioToCaptureVerdict = validateConnectionDetailed({ source: 'aud-1', target: 'cap-1' }, [captureTarget, audioSrc], [], catalog);
  assert.equal(audioToCaptureVerdict.valid, false);
  assert.equal(audioToCaptureVerdict.reasonCode, 'type_contract');

  const compositionSrc = {
    id: 'comp-1',
    type: 'video_composition',
    data: { materialType: 'video' },
  };
  const compToCaptureVerdict = validateConnectionDetailed({ source: 'comp-1', target: 'cap-1' }, [captureTarget, compositionSrc], [], catalog);
  assert.equal(compToCaptureVerdict.valid, false);
  assert.equal(compToCaptureVerdict.reasonCode, 'type_contract');

  const generativeCaptureTarget = {
    id: 'cap-gen-1',
    type: 'material',
    data: {
      materialType: 'image',
      nodeKind: 'generate',
      selectedTool: 'image-to-image',
      origin: 'video_frame_capture',
    },
  };
  const videoToGenCaptureVerdict = validateConnectionDetailed({ source: 'vid-1', target: 'cap-gen-1' }, [generativeCaptureTarget, videoSrc], [], catalog);
  assert.equal(videoToGenCaptureVerdict.valid, false);
  assert.equal(videoToGenCaptureVerdict.reasonCode, 'type_contract');
});
