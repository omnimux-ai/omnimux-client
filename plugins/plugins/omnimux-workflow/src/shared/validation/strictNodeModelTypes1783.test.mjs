import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectCanvasCatalog } from '../generationPolicy.ts';
import { buildContractView, buildUpstreamFingerprint, resolveModelView, planAutoAdaptation } from './compatKernel.ts';
import { buildFilteredModelOptions } from './operationUi.ts';

const empty = () => ({ source: 'omnimux', text: [], image: [], video: [], audio: [] });
const fp = (type) => buildUpstreamFingerprint({ prompt: 'test', assets: type ? [{ sourceNodeId: 'asset', type }] : [] });
function model(id, output, input, listed = true) {
  return { id, label: id, aliases: [`${id}-wire`], operations: [{
    id: output === 'image' ? 'text_to_image' : output === 'audio' ? 'text_to_speech' : 'generate',
    listed, output: { type: output }, inputs: input ? [{ slot: 'reference', type: input, source: 'upstream_edge', role: 'reference', min: 0, max: 2 }] : [],
  }] };
}
function catalogFor(kind, m) { return { ...empty(), [kind]: [{ id: m.id, label: m.id }], models: [m] }; }

// Template A unrolled (9 outer-loop assertions per kind):
test('1783 text: bucket isolation, legal default/alias, and unlisted output exclusion', () => {
  const id = 'gemini-3.8-flash';
  const legacy = { ...empty(), text: [{ id, label: id, inputCapability: { modalities: ['text'] } }] };
  assert.deepEqual(projectCanvasCatalog(legacy)['text'], []);
  assert.equal(projectCanvasCatalog(legacy).defaults['text'], '');
  assert.equal(buildContractView(legacy).available, false);
  assert.deepEqual(buildContractView(legacy).models, []);
  assert.equal(planAutoAdaptation({ catalog: legacy, fingerprint: fp(), outputType: 'text' }), null);

  const raw = catalogFor('text', model(id, 'text'));
  const projected = projectCanvasCatalog(raw);
  assert.equal(projected.defaults['text'], id);
  assert.equal(resolveModelView(buildContractView(projected), `${id}-wire`).id, id);
  assert.equal(planAutoAdaptation({ catalog: projected, fingerprint: fp(), outputType: 'text' }).modelId, id);

  const m = model(id, 'text');
  assert.deepEqual(buildFilteredModelOptions({ catalog: { ...empty(), models: [m] }, fingerprint: fp(), outputType: 'text' }).options, []);
});
test('1783 image: bucket isolation, legal default/alias, and unlisted output exclusion', () => {
  const id = 'fixture-image-model';
  const legacy = { ...empty(), image: [{ id, label: id, inputCapability: { modalities: ['text'] } }] };
  assert.deepEqual(projectCanvasCatalog(legacy)['image'], []);
  assert.equal(projectCanvasCatalog(legacy).defaults['image'], '');
  assert.equal(buildContractView(legacy).available, false);
  assert.deepEqual(buildContractView(legacy).models, []);
  assert.equal(planAutoAdaptation({ catalog: legacy, fingerprint: fp(), outputType: 'image' }), null);

  const raw = catalogFor('image', model(id, 'image'));
  const projected = projectCanvasCatalog(raw);
  assert.equal(projected.defaults['image'], id);
  assert.equal(resolveModelView(buildContractView(projected), `${id}-wire`).id, id);
  assert.equal(planAutoAdaptation({ catalog: projected, fingerprint: fp(), outputType: 'image' }).modelId, id);

  const m = model(id, 'image');
  assert.deepEqual(buildFilteredModelOptions({ catalog: { ...empty(), models: [m] }, fingerprint: fp(), outputType: 'image' }).options, []);
});
test('1783 video: bucket isolation, legal default/alias, and unlisted output exclusion', () => {
  const id = 'fixture-video-model';
  const legacy = { ...empty(), video: [{ id, label: id, inputCapability: { modalities: ['text'] } }] };
  assert.deepEqual(projectCanvasCatalog(legacy)['video'], []);
  assert.equal(projectCanvasCatalog(legacy).defaults['video'], '');
  assert.equal(buildContractView(legacy).available, false);
  assert.deepEqual(buildContractView(legacy).models, []);
  assert.equal(planAutoAdaptation({ catalog: legacy, fingerprint: fp(), outputType: 'video' }), null);

  const raw = catalogFor('video', model(id, 'video'));
  const projected = projectCanvasCatalog(raw);
  assert.equal(projected.defaults['video'], id);
  assert.equal(resolveModelView(buildContractView(projected), `${id}-wire`).id, id);
  assert.equal(planAutoAdaptation({ catalog: projected, fingerprint: fp(), outputType: 'video' }).modelId, id);

  const m = model(id, 'video');
  assert.deepEqual(buildFilteredModelOptions({ catalog: { ...empty(), models: [m] }, fingerprint: fp(), outputType: 'video' }).options, []);
});
test('1783 audio: bucket isolation, legal default/alias, and unlisted output exclusion', () => {
  const id = 'suno';
  const legacy = { ...empty(), audio: [{ id, label: id, inputCapability: { modalities: ['text'] } }] };
  assert.deepEqual(projectCanvasCatalog(legacy)['audio'], []);
  assert.equal(projectCanvasCatalog(legacy).defaults['audio'], '');
  assert.equal(buildContractView(legacy).available, false);
  assert.deepEqual(buildContractView(legacy).models, []);
  assert.equal(planAutoAdaptation({ catalog: legacy, fingerprint: fp(), outputType: 'audio' }), null);

  const raw = catalogFor('audio', model(id, 'audio'));
  const projected = projectCanvasCatalog(raw);
  assert.equal(projected.defaults['audio'], id);
  assert.equal(resolveModelView(buildContractView(projected), `${id}-wire`).id, id);
  assert.equal(planAutoAdaptation({ catalog: projected, fingerprint: fp(), outputType: 'audio' }).modelId, id);

  const m = model(id, 'audio');
  assert.deepEqual(buildFilteredModelOptions({ catalog: { ...empty(), models: [m] }, fingerprint: fp(), outputType: 'audio' }).options, []);
});

// Template B unrolled (2 inner-loop assertions per invalid variant):
test('1783 text: wrong output fails closed', () => {
  const dirty = catalogFor('text', model('gemini-3.8-flash', 'video'));
  assert.deepEqual(projectCanvasCatalog(dirty)['text'], []);
  assert.deepEqual(buildFilteredModelOptions({ catalog: dirty, fingerprint: fp(), outputType: 'text' }).options, []);
});
test('1783 text: unlisted fails closed', () => {
  const dirty = catalogFor('text', model('gemini-3.8-flash', 'text', undefined, false));
  assert.deepEqual(projectCanvasCatalog(dirty)['text'], []);
  assert.deepEqual(buildFilteredModelOptions({ catalog: dirty, fingerprint: fp(), outputType: 'text' }).options, []);
});
test('1783 image: wrong output fails closed', () => {
  const dirty = catalogFor('image', model('fixture-image-model', 'text'));
  assert.deepEqual(projectCanvasCatalog(dirty)['image'], []);
  assert.deepEqual(buildFilteredModelOptions({ catalog: dirty, fingerprint: fp(), outputType: 'image' }).options, []);
});
test('1783 image: unlisted fails closed', () => {
  const dirty = catalogFor('image', model('fixture-image-model', 'image', undefined, false));
  assert.deepEqual(projectCanvasCatalog(dirty)['image'], []);
  assert.deepEqual(buildFilteredModelOptions({ catalog: dirty, fingerprint: fp(), outputType: 'image' }).options, []);
});
test('1783 video: wrong output fails closed', () => {
  const dirty = catalogFor('video', model('fixture-video-model', 'text'));
  assert.deepEqual(projectCanvasCatalog(dirty)['video'], []);
  assert.deepEqual(buildFilteredModelOptions({ catalog: dirty, fingerprint: fp(), outputType: 'video' }).options, []);
});
test('1783 video: unlisted fails closed', () => {
  const dirty = catalogFor('video', model('fixture-video-model', 'video', undefined, false));
  assert.deepEqual(projectCanvasCatalog(dirty)['video'], []);
  assert.deepEqual(buildFilteredModelOptions({ catalog: dirty, fingerprint: fp(), outputType: 'video' }).options, []);
});
test('1783 audio: wrong output fails closed', () => {
  const dirty = catalogFor('audio', model('suno', 'text'));
  assert.deepEqual(projectCanvasCatalog(dirty)['audio'], []);
  assert.deepEqual(buildFilteredModelOptions({ catalog: dirty, fingerprint: fp(), outputType: 'audio' }).options, []);
});
test('1783 audio: unlisted fails closed', () => {
  const dirty = catalogFor('audio', model('suno', 'audio', undefined, false));
  assert.deepEqual(projectCanvasCatalog(dirty)['audio'], []);
  assert.deepEqual(buildFilteredModelOptions({ catalog: dirty, fingerprint: fp(), outputType: 'audio' }).options, []);
});

// Template C unrolled (2 assertions for image/audio):
test('1783 image: zero compatible input candidates cannot be resurrected', () => {
  const raw = catalogFor('image', model('fixture-image-model', 'image'));
  const result = buildFilteredModelOptions({ catalog: raw, fingerprint: fp('video'), outputType: 'image' });
  assert.deepEqual(result.options, []);
  assert.equal(result.zeroCandidates, true);
});
test('1783 audio: zero compatible input candidates cannot be resurrected', () => {
  const raw = catalogFor('audio', model('suno', 'audio'));
  const result = buildFilteredModelOptions({ catalog: raw, fingerprint: fp('video'), outputType: 'audio' });
  assert.deepEqual(result.options, []);
  assert.equal(result.zeroCandidates, true);
});

test('1783 multimodal video input still yields text output; empty prompt does not hide legal candidates', () => {
  const raw = catalogFor('text', model('gemini-3.8-flash', 'text', 'video'));
  assert.deepEqual(buildFilteredModelOptions({ catalog: raw, fingerprint: fp('video'), outputType: 'text' }).options.map(m => m.id), ['gemini-3.8-flash']);
  assert.deepEqual(buildFilteredModelOptions({ catalog: raw, fingerprint: fp('video'), outputType: 'video' }).options, []);
  const image = model('gpt-image-2.5', 'image');
  image.operations[0].inputs = [{ slot: 'prompt', type: 'text', source: 'node_field', role: 'prompt', min: 1, max: 1 }];
  const options = buildFilteredModelOptions({ catalog: catalogFor('image', image), fingerprint: buildUpstreamFingerprint({ prompt: '', assets: [] }), outputType: 'image' }).options;
  assert.equal(options.length, 1);
  assert.equal(options[0].verdict.readyToSubmit, false);
});
