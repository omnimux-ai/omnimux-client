import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMaterialGatewayExecutor } from './materialGatewayExecutor.ts';
import { catalogFor, slot } from '../seam/submissionFixtures.mjs';

test('audio executor forwards declared emo_* for voice_clone and strips them from text_to_speech', async () => {
  const catalog = {
    source: 'omnimux',
    text: [],
    image: [],
    video: [],
    audio: [{ id: 'indextts-2', label: 'Index TTS2' }],
    models: [
      {
        id: 'indextts-2',
        label: 'Index TTS2',
        operations: [
          {
            id: 'voice_clone',
            listed: true,
            output: { type: 'audio' },
            inputs: [
              { slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', min: 1, max: 1 },
              slot('audio', 'audio_track', 1, 1, 'voice_sample'),
            ],
            parameters: {
              emo_happy: { type: 'number', range: { min: 0, max: 1, step: 0.1 } },
              emo_sad: { type: 'number', range: { min: 0, max: 1, step: 0.1 } },
              emo_angry: { type: 'number', range: { min: 0, max: 1, step: 0.1 } },
            },
          },
          {
            id: 'text_to_speech',
            listed: true,
            output: { type: 'audio' },
            inputs: [
              { slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', min: 1, max: 1 },
            ],
            parameters: {
              speed: { type: 'number', range: { min: 0.5, max: 2 } },
              format: { options: [{ value: 'mp3', label: 'MP3' }, { value: 'wav', label: 'WAV' }], defaultValue: 'mp3' },
            },
          },
        ],
      },
    ],
  };

  const requests = [];
  const gateway = {
    capabilities: async () => catalog,
    submit: async (req) => { requests.push(req); return { taskId: 't1', mode: 'submitted' }; },
    awaitTask: async () => ({ type: 'audio', url: 'https://example.test/out.wav', durationSec: 2 }),
  };
  const executor = createMaterialGatewayExecutor({ gateway });

  await executor.execute(
    {
      id: 'vc1',
      type: 'material',
      data: {
        materialType: 'audio',
        prompt: '情绪克隆测试',
        params: {
          model: 'indextts-2',
          operation: 'voice_clone',
          emo_happy: 0.6,
          emo_sad: 0.2,
          speed: 1.5,
          format: 'wav',
        },
      },
    },
    {
      upstreamOutputs: new Map([['a1', { mediaAssets: [{ type: 'audio', url: 'https://example.test/ref.wav', mimeType: 'audio/wav' }] }]]),
      upstreamBindings: [{ sourceNodeId: 'a1', edgeId: 'e1', role: 'audio_track', targetSlot: 'voice_sample', output: { mediaAssets: [{ type: 'audio', url: 'https://example.test/ref.wav', mimeType: 'audio/wav' }] } }],
      mediaDir: '/tmp/audio-params-fwd-1',
      signal: new AbortController().signal,
    },
  );
  assert.equal(requests[0].emo_happy, 0.6);
  assert.equal(requests[0].emo_sad, 0.2);
  assert.equal('emo_angry' in requests[0], false);
  assert.equal('speed' in requests[0], false);
  assert.equal('format' in requests[0], false);

  await executor.execute(
    {
      id: 'tts1',
      type: 'material',
      data: {
        materialType: 'audio',
        prompt: '语速和格式测试',
        params: {
          model: 'indextts-2',
          operation: 'text_to_speech',
          emo_happy: 0.9,
          speed: 1.25,
          outputFormat: 'wav',
        },
      },
    },
    {
      upstreamOutputs: new Map(),
      upstreamBindings: [],
      mediaDir: '/tmp/audio-params-fwd-2',
      signal: new AbortController().signal,
    },
  );
  assert.equal('emo_happy' in requests[1], false);
  assert.equal(requests[1].speed, 1.25);
  assert.equal(requests[1].format, 'wav');

  // Legacy catalog without op.parameters keeps existing speed compatibility intact.
  const legacyCatalog = catalogFor('audio', 'legacy-tts', [{
    id: 'text_to_speech',
    listed: true,
    output: { type: 'audio' },
    inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', min: 1, max: 1 }],
  }]);
  const legacyReqs = [];
  const legacyExec = createMaterialGatewayExecutor({
    gateway: {
      capabilities: async () => legacyCatalog,
      submit: async (req) => { legacyReqs.push(req); return { taskId: 't2', mode: 'submitted' }; },
      awaitTask: async () => ({ type: 'audio', url: 'https://example.test/legacy.mp3', durationSec: 1 }),
    },
  });
  await legacyExec.execute(
    {
      id: 'l1',
      type: 'material',
      data: { materialType: 'audio', prompt: 'hi', params: { model: 'legacy-tts', operation: 'text_to_speech', speed: 1.5, emo_happy: 0.5 } },
    },
    { upstreamOutputs: new Map(), upstreamBindings: [], mediaDir: '/tmp/audio-params-fwd-3', signal: new AbortController().signal },
  );
  assert.equal(legacyReqs[0].speed, 1.5);
  assert.equal('emo_happy' in legacyReqs[0], false);
});
