import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DUBBING_LANGUAGES,
  DUBBING_MAX_LANGUAGES,
  getDubbingLanguageLabel,
  isDubbingLanguageCode,
  listCloudDubVoiceModels,
  resolveDefaultDubVoiceSelection,
} from './videoDubbingContract.ts';

test('DUBBING_LANGUAGES lists 18 unique codes and validates cleanly', () => {
  assert.equal(DUBBING_LANGUAGES.length, 18);
  assert.equal(new Set(DUBBING_LANGUAGES.map((l) => l.code)).size, 18);
  assert.equal(DUBBING_MAX_LANGUAGES, 8);
  assert.equal(isDubbingLanguageCode('en'), true);
  assert.equal(isDubbingLanguageCode('ja'), true);
  assert.equal(isDubbingLanguageCode('klingon'), false);
  assert.equal(getDubbingLanguageLabel('en', 'zh'), '英语');
  assert.equal(getDubbingLanguageLabel('en', 'en'), 'English');
});

test('resolveDefaultDubVoiceSelection returns preferredMode=null on empty or unusable catalog', () => {
  const empty = resolveDefaultDubVoiceSelection(null);
  assert.equal(empty.preferredMode, null);
  assert.equal(empty.defaultClone, null);
  assert.equal(empty.defaultTts, null);

  const blocked = resolveDefaultDubVoiceSelection({
    models: [
      {
        id: 'm-unsupported',
        label: 'Unsupported',
        executionStatus: 'unsupported',
        operations: [{ id: 'voice_clone', listed: true, output: { type: 'audio' }, inputs: [] }],
      },
      {
        id: 'm-unlisted',
        label: 'Unlisted',
        operations: [{ id: 'text_to_speech', listed: false, output: { type: 'audio' }, inputs: [] }],
      },
      {
        id: 'm-byok-only',
        label: 'BYOK Only',
        operations: [{ id: 'text_to_speech', listed: true, output: { type: 'audio' }, inputs: [] }],
        channelGroups: [{ id: 'byok-1', enabled: true, mode: 'byok' }],
      },
    ],
  });
  assert.equal(blocked.preferredMode, null);
  assert.equal(blocked.cloneModels.length, 0);
  assert.equal(blocked.ttsModels.length, 0);
});

test('listCloudDubVoiceModels discovers live clone and tts models and honors channel constraints', () => {
  const catalog = {
    defaults: { audio: 'tts-primary' },
    models: [
      {
        id: 'clone-a',
        label: 'Clone A',
        operations: [{ id: 'voice_clone', listed: true, output: { type: 'audio' }, inputs: [{ slot: 'audio', type: 'audio', required: true, min: 1 }] }],
        channelGroups: [
          { id: 'grp-default', enabled: true, isDefault: true, constraints: { operations: ['voice_clone'] } },
        ],
      },
      {
        id: 'tts-restricted',
        label: 'Restricted',
        operations: [{ id: 'text_to_speech', listed: true, output: { type: 'audio' }, inputs: [] }],
        channelGroups: [
          { id: 'grp-music', enabled: true, constraints: { operations: ['text_to_music'] } },
        ],
      },
      {
        id: 'tts-primary',
        label: 'TTS Primary',
        operations: [{
          id: 'text_to_speech',
          listed: true,
          output: { type: 'audio' },
          inputs: [],
          parameters: { voice: { options: [{ value: 'alloy', label: 'Alloy' }] } },
        }],
        channelGroups: [{ id: 'grp-tts', enabled: true, isDefault: true }],
      },
    ],
  };

  const clones = listCloudDubVoiceModels(catalog, 'clone');
  assert.equal(clones.length, 1);
  assert.equal(clones[0].modelId, 'clone-a');
  assert.equal(clones[0].requiresReferenceAudio, true);
  assert.deepEqual(clones[0].routing, { mode: 'gateway', groupId: 'grp-default' });

  const tts = listCloudDubVoiceModels(catalog, 'tts');
  assert.equal(tts.length, 1);
  assert.equal(tts[0].modelId, 'tts-primary');
  assert.equal(tts[0].requiresReferenceAudio, false);
  assert.deepEqual(tts[0].voiceOptions, [{ value: 'alloy', label: 'Alloy' }]);

  const selected = resolveDefaultDubVoiceSelection(catalog);
  assert.equal(selected.preferredMode, 'clone');
  assert.equal(selected.defaultTts?.modelId, 'tts-primary');

  const ttsOnly = resolveDefaultDubVoiceSelection({
    models: [
      {
        id: 'hidden-clone',
        label: 'Hidden',
        visible: false,
        operations: [{ id: 'voice_clone', listed: true, output: { type: 'audio' }, inputs: [] }],
      },
      {
        id: 'unselectable-clone',
        label: 'Unselectable',
        selectable: false,
        operations: [{ id: 'voice_clone', listed: true, output: { type: 'audio' }, inputs: [] }],
      },
      {
        id: 'alias-tts',
        label: 'Alias TTS',
        operations: [{ id: 'tts_generate', aliases: ['text_to_speech'], listed: true, output: { type: 'audio' }, inputs: [] }],
      },
    ],
  });
  assert.equal(ttsOnly.preferredMode, 'tts');
  assert.equal(ttsOnly.cloneModels.length, 0);
  assert.equal(ttsOnly.defaultTts?.modelId, 'alias-tts');
});
