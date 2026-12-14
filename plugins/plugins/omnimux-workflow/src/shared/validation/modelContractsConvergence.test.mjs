import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildContractView,
  buildUpstreamFingerprint,
  evaluateModelCompat,
  mapLegacyOperation,
} from './compatKernel.ts';
import { findDeclaredParameterFailure } from './declaredParameterValidation.ts';
import { durationIsValid, integerIsValid } from './videoParamNormalization.ts';

test('fractional decimal step lattice (0.1 step, value 0.7) uses exact shortest-decimal check', () => {
  const schema = {
    duration: {
      range: { min: 0.1, max: 1, step: 0.1 },
      defaultValue: 0.5,
    },
  };
  assert.equal(findDeclaredParameterFailure({ duration: 0.7 }, undefined, schema), null);
  assert.equal(durationIsValid(0.7, schema.duration), true);
  assert.ok(findDeclaredParameterFailure({ duration: 0.75 }, undefined, schema));
  assert.equal(durationIsValid(0.75, schema.duration), false);
});

test('compatKernel normalizes legacy MIME aliases (image/jpg -> image/jpeg) and maps image_edit', () => {
  assert.equal(mapLegacyOperation('image_edit'), 'multi_reference');
  const view = buildContractView({
    source: 'omnimux',
    defaults: { text: '', image: '', video: '', audio: '' },
    text: [],
    image: [],
    video: [],
    audio: [],
    models: [
      {
        id: 'img-ref-model',
        label: 'Img Ref',
        family: 'test',
        listed: true,
        operations: [
          {
            id: 'image_to_image',
            label: '图生图',
            listed: true,
            output: { type: 'image' },
            inputs: [
              {
                slot: 'prompt',
                type: 'text',
                role: 'prompt',
                source: 'node_field',
                valueSources: ['local_field'],
                min: 1,
                max: 1,
                composition: { kind: 'single_body', localRole: 'body' },
              },
              {
                slot: 'reference_images',
                type: 'image',
                role: 'reference',
                source: 'upstream_edge',
                min: 0,
                max: 2,
                allowedMimes: ['image/jpeg', 'image/png'],
                maxSizeMb: 5,
              },
            ],
          },
        ],
      },
    ],
  });
  const fingerprint = buildUpstreamFingerprint({
    prompt: 'style transfer',
    localText: 'style transfer',
    assets: [
      {
        edgeId: 'edge-1',
        sourceNodeId: 'node-1',
        type: 'image',
        mimeType: 'image/jpg',
        sizeBytes: 1024,
      },
    ],
  });
  const compat = evaluateModelCompat(view.models[0], fingerprint);
  assert.equal(compat.acceptsCurrentInputs, true);
  assert.equal(compat.effectiveOperations.length, 1);
  assert.equal(compat.bindings.length, 1);
});

test('integerIsValid handles large 53-bit seed ranges without step-lattice overflow', () => {
  assert.equal(integerIsValid(Number.MAX_SAFE_INTEGER, { range: { min: 0, max: Number.MAX_SAFE_INTEGER } }), true);
  assert.equal(integerIsValid(Number.MAX_SAFE_INTEGER, { range: { min: 0, max: Number.MAX_SAFE_INTEGER, step: 1 } }), true);
  assert.equal(integerIsValid(Number.MAX_SAFE_INTEGER + 1, { range: { min: 0 } }), false);
  assert.equal(integerIsValid(10, { range: { min: 0, max: 100, step: 5 } }), true);
  assert.equal(integerIsValid(12, { range: { min: 0, max: 100, step: 5 } }), false);
});
