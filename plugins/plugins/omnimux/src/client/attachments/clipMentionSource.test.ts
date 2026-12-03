import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  clipMentionCandidates,
  clipMentionRef,
  createClipMentionSource,
  formatAtMentionText,
  parseClipMention,
  resolveClipMentionEntity,
  serializeClipMention,
  type ClipMentionCatalog,
} from './clipMentionSource.ts';

const SAMPLE_CATALOG: ClipMentionCatalog = {
  projectId: 'proj_spring',
  title: 'Spring Cut',
  revision: 5,
  playheadSec: 3.4,
  durationSec: 18,
  inOut: { inSec: 1.5, outSec: 7.5 },
  selectedClips: [
    { id: 'c_intro', trackId: 'trk_v1', name: '开场镜头', startSec: 0, endSec: 3.5 },
  ],
  clips: [
    { id: 'c_intro', name: '开场镜头', trackId: 'trk_v1', trackName: '主轨', trackType: 'video', kind: 'media', startSec: 0, endSec: 3.5 },
    { id: 'c_broll', name: 'Hero Shot A', trackId: 'trk_v2', trackName: '画中画', trackType: 'video', kind: 'media', startSec: 4, endSec: 8 },
    { id: 'c_badpath', name: '/var/tmp/secret/file.mp4', trackId: 'trk_v1', trackName: '主轨', trackType: 'video', kind: 'media', startSec: 8, endSec: 10 },
  ],
  media: [
    { id: 'm_raw', name: '产品开箱.mp4', type: 'video', durationSec: 12.2, missing: false },
  ],
  tracks: [
    { id: 'trk_v1', name: '主轨', type: 'video', index: 0, clipCount: 2 },
  ],
  markers: [
    { id: 'mk_1', label: '节奏重音', timeSec: 6.2 },
  ],
};

describe('clipMentionSource (P3-B)', () => {
  it('returns empty candidates when no active Clip catalog belongs to the session', async () => {
    const source = createClipMentionSource({
      workbench: {
        getCurrentSessionId: () => 'ses-1',
        getClipMentionCatalog: () => null,
      },
    });
    assert.deepEqual(await source.candidates({ sessionId: 'ses-1' }, { query: '' }), []);
    assert.deepEqual(await source.candidates({ sessionId: 'default' }, { query: '' }), []);
    assert.deepEqual(source.lexicon({ sessionId: 'ses-1' }), []);
  });

  it('parses and lists structured Clip pointers & entities with zero middle dots and strips path-like names', () => {
    assert.deepEqual(parseClipMention('clip:selection'), { kind: 'selection' });
    assert.deepEqual(parseClipMention('clip:range'), { kind: 'range' });
    assert.deepEqual(parseClipMention('clip:playhead'), { kind: 'playhead' });
    assert.deepEqual(parseClipMention('clip:clip:c_intro'), { kind: 'clip', id: 'c_intro' });
    assert.equal(parseClipMention('material:123'), null);
    assert.equal(parseClipMention('clip:clip:'), null);

    const all = clipMentionCandidates(SAMPLE_CATALOG, '');
    assert.ok(all.some((item) => item.value === clipMentionRef('selection')));
    assert.ok(all.some((item) => item.value === clipMentionRef('range')));
    assert.ok(all.some((item) => item.value === clipMentionRef('playhead')));
    assert.ok(all.some((item) => item.value === clipMentionRef('clip', 'c_intro')));
    assert.ok(all.some((item) => item.value === clipMentionRef('media', 'm_raw')));
    assert.ok(all.some((item) => item.value === clipMentionRef('track', 'trk_v1')));
    assert.ok(all.some((item) => item.value === clipMentionRef('marker', 'mk_1')));

    for (const item of all) {
      assert.equal(item.name.includes('\u00b7'), false);
      assert.equal(item.description.includes('\u00b7'), false);
      assert.equal(item.name.includes('/var/tmp/'), false);
    }

    const byTrackQuery = clipMentionCandidates(SAMPLE_CATALOG, '轨道');
    assert.equal(byTrackQuery.length, 1);
    assert.equal(byTrackQuery[0].value, 'clip:track:trk_v1');

    const byInOutQuery = clipMentionCandidates(SAMPLE_CATALOG, '出入点');
    assert.equal(byInOutQuery[0].value, 'clip:range');
  });

  it('onPick and codec.serialize produce readable @labels and record structured entities on submit', async () => {
    const recorded: Array<{ sessionId: string; entity: unknown }> = [];
    const listenerCalls: number[] = [];
    let registeredListener: (() => void) | undefined;
    const workbench = {
      getCurrentSessionId: () => 'ses-clip',
      getClipMentionCatalog: (sid: string) => (sid === 'ses-clip' ? SAMPLE_CATALOG : null),
      subscribeClipMentionCatalog: (fn: () => void) => {
        registeredListener = fn;
        return () => { registeredListener = undefined; };
      },
    };
    const source = createClipMentionSource({
      workbench,
      clipComposer: {
        recordSerializedMention(sessionId, entity) {
          recorded.push({ sessionId, entity });
        },
      },
    });
    assert.equal(source.order, -15);
    const lex = source.lexicon({ sessionId: 'ses-clip' });
    assert.ok(lex.includes('开场镜头'));
    assert.equal(lex.some((name) => name.includes('/var/tmp/')), false);
    const unsub = source.subscribeLexicon({}, () => listenerCalls.push(1));
    registeredListener?.();
    assert.equal(listenerCalls.length, 1);
    unsub();

    const pick = source.onPick({
      session: { sessionId: 'ses-clip' },
      candidate: { value: 'clip:clip:c_broll', name: 'Hero Shot A' },
    });
    assert.deepEqual(pick, {
      insert: {
        source: 'clip',
        ref: 'clip:clip:c_broll',
        label: 'Hero Shot A',
        appearance: 'file',
        clipboardText: '@"Hero Shot A"',
      },
    });

    const outClip = await source.codec.serialize('clip:clip:c_broll', undefined, 'ses-clip');
    const outRange = await source.codec.serialize('clip:range', undefined, 'ses-clip');
    const outMarker = await source.codec.serialize('clip:marker:mk_1', undefined, 'ses-clip');
    assert.equal(outClip, '@"Hero Shot A"');
    assert.equal(outRange, '@出入点');
    assert.equal(outMarker, '@节奏重音');
    assert.equal(recorded.length, 3);
    assert.deepEqual(recorded[0], {
      sessionId: 'ses-clip',
      entity: { kind: 'clip', id: 'c_broll', trackId: 'trk_v2', label: 'Hero Shot A', startSec: 4, endSec: 8 },
    });
    assert.deepEqual(recorded[1], {
      sessionId: 'ses-clip',
      entity: { kind: 'range', label: '出入点', inSec: 1.5, outSec: 7.5 },
    });
    assert.deepEqual(recorded[2], {
      sessionId: 'ses-clip',
      entity: { kind: 'marker', id: 'mk_1', label: '节奏重音', timeSec: 6.2 },
    });
    assert.equal(formatAtMentionText('Hero "Cut"\n1'), '@"Hero Cut 1"');
    assert.equal(resolveClipMentionEntity(SAMPLE_CATALOG, 'clip:clip:c_badpath')?.label, 'c_badpath');
    assert.equal(serializeClipMention(SAMPLE_CATALOG, 'clip:playhead').entity?.timeSec, 3.4);
  });
});
