import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildAudioStemNodeLabel,
  isAudioStemsMode,
  resolveAudioStemsErrorKey,
} from './audioStemsContract.ts';
import {
  DUBBING_LANGUAGES,
  buildAudioTranslateNodeLabel,
  formatVerboseTranscriptCard,
  isDubbingLanguageCode,
  isValidAudioLanguageTag,
  resolveAudioTranslateErrorKey,
} from './audioTranslateContract.ts';
import {
  listVoiceCloneModels,
  resolveDefaultVoiceCloneModel,
  resolveVoiceCloneInputSlot,
} from './voiceCloneContract.ts';
import { isAudioDerivedLineageTarget } from './audioLineageOrigins.ts';

test('audioStemsContract validates modes, error keys, and labels without middot', () => {
  assert.equal(isAudioStemsMode('both'), true);
  assert.equal(isAudioStemsMode('vocals'), true);
  assert.equal(isAudioStemsMode('music'), true);
  assert.equal(isAudioStemsMode('drums'), false);

  assert.equal(resolveAudioStemsErrorKey('no-audio-stream'), 'audioStems.err.noAudioStream');
  assert.equal(resolveAudioStemsErrorKey('stems-deps-missing'), 'audioStems.err.depsMissing');
  assert.equal(resolveAudioStemsErrorKey('unknown-code'), null);

  assert.equal(buildAudioStemNodeLabel('旁白', 'vocals', '人声', '伴奏'), '旁白 人声');
  assert.equal(buildAudioStemNodeLabel('', 'music', '人声', '伴奏'), '伴奏');
});

test('audioTranslateContract reuses 18 languages, validates tags, and formats verbose cards honestly', () => {
  assert.equal(DUBBING_LANGUAGES.length, 18);
  assert.equal(isDubbingLanguageCode('en'), true);
  assert.equal(isDubbingLanguageCode('xx'), false);
  assert.equal(isValidAudioLanguageTag('zh-CN'), true);
  assert.equal(isValidAudioLanguageTag('bad lang!'), false);

  assert.equal(resolveAudioTranslateErrorKey('translation-failed'), 'audioTranslate.err.translationFailed');
  assert.equal(resolveAudioTranslateErrorKey('nope'), null);

  const withLang = formatVerboseTranscriptCard({ text: 'Hello world', language: 'en', duration: 3.4 }, 'zh');
  assert.match(withLang, /识别语种：en/);
  assert.match(withLang, /音频时长：3\.4s/);
  assert.match(withLang, /Hello world/);
  assert.equal(withLang.includes('·'), false);

  const noLangZh = formatVerboseTranscriptCard({ text: '你好' }, 'zh');
  assert.match(noLangZh, /未返回语种/);
  const noLangEn = formatVerboseTranscriptCard({ text: 'Hello' }, 'en');
  assert.match(noLangEn, /Language not reported/);

  assert.equal(buildAudioTranslateNodeLabel('录音', 'en', 'srt', 'zh'), '录音 英语SRT');
  assert.equal(buildAudioTranslateNodeLabel('Clip', 'ja', 'text', 'en'), 'Clip Japanese Translation');
});

test('voiceCloneContract dynamically discovers usable voice_clone models and declared audio slots', () => {
  const catalog = {
    source: 'omnimux',
    text: [],
    image: [],
    video: [],
    audio: [],
    defaultsByOperation: { voice_clone: 'custom-clone-b' },
    models: [
      {
        id: 'blocked-clone',
        label: 'Blocked',
        selectable: false,
        operations: [
          {
            id: 'voice_clone',
            listed: true,
            output: { type: 'audio' },
            inputs: [{ slot: 'voice_sample', type: 'audio', role: 'audio_track', min: 1, max: 1 }],
          },
        ],
      },
      {
        id: 'custom-clone-a',
        label: 'Clone A',
        selectable: true,
        executionStatus: 'ready',
        operations: [
          {
            id: 'voice_clone',
            listed: true,
            output: { type: 'audio' },
            inputs: [{ slot: 'voice_sample', type: 'audio', role: 'audio_track', min: 1, max: 1 }],
          },
        ],
      },
      {
        id: 'custom-clone-b',
        label: 'Clone B',
        selectable: true,
        executionStatus: 'ready',
        channelGroups: [{ id: 'default', label: 'Default', enabled: true, default: true }],
        operations: [
          {
            id: 'voice_clone',
            listed: true,
            output: { type: 'audio' },
            inputs: [{ slot: 'reference_audio', type: 'audio', role: 'reference', min: 1, max: 1 }],
          },
        ],
      },
    ],
  };

  const models = listVoiceCloneModels(catalog);
  assert.deepEqual(models.map((m) => m.modelId), ['custom-clone-a', 'custom-clone-b']);
  const picked = resolveDefaultVoiceCloneModel(catalog);
  assert.equal(picked?.modelId, 'custom-clone-b');
  assert.deepEqual(resolveVoiceCloneInputSlot(picked), { slot: 'reference_audio', role: 'reference' });
  assert.deepEqual(resolveVoiceCloneInputSlot(models[0]), { slot: 'voice_sample', role: 'audio_track' });
  assert.equal(resolveDefaultVoiceCloneModel({ source: 'omnimux', text: [], image: [], video: [], audio: [], models: [] }), null);
});

test('audioLineageOrigins matches only allowed origin + materialType pairs', () => {
  assert.equal(isAudioDerivedLineageTarget('material', { origin: 'speech_to_text', materialType: 'text' }, 'text'), true);
  assert.equal(isAudioDerivedLineageTarget('material', { origin: 'speech_to_text', materialType: 'audio' }), false);
  assert.equal(isAudioDerivedLineageTarget('material', { origin: 'audio_separate_stems', materialType: 'audio' }, 'audio'), true);
  assert.equal(isAudioDerivedLineageTarget('material', { origin: 'audio_separate_stems', materialType: 'text' }), false);
  assert.equal(isAudioDerivedLineageTarget('material', { origin: 'audio_translate', materialType: 'text' }, 'text'), true);
  assert.equal(isAudioDerivedLineageTarget('table', { origin: 'audio_translate', materialType: 'text' }), false);
});
