import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sendNotesToChat } from './send-notes-to-chat.js';

function makeWindow({ remaining = null, addResult = { ok: true }, appendResult = { ok: true } } = {}) {
  const added = [];
  const removed = [];
  const appended = [];
  const windowObj = {
    __omnimuxComposerFiles: {
      'sess-1': {
        remainingCapacity: () => remaining,
        async add(files) {
          added.push(...files);
          return addResult;
        },
        removeByNames(names) {
          removed.push(...names);
          return { ok: true, removed: names };
        },
      },
    },
    __omnimuxComposerActions: {
      appendText(text) {
        appended.push(text);
        return appendResult;
      },
    },
  };
  return { windowObj, added, removed, appended };
}

describe('sendNotesToChat', () => {
  it('injects annotated frame PNG files and appends prompt text', async () => {
    const { windowObj, added, removed, appended } = makeWindow({ remaining: 5 });
    const res = await sendNotesToChat({
      windowObj,
      sessionId: 'sess-1',
      mediaType: 'video',
      title: 'demo.mp4',
      frameNotes: [
        { timecode: '00:03.2', comment: '调整价格角标', snapshotDataUrl: 'data:image/png;base64,AAAA', tainted: false },
        { timecode: '00:08.6', comment: '上移字幕条', snapshotDataUrl: 'data:image/png;base64,BBBB', tainted: false },
      ],
    });
    assert.deepEqual(res, { ok: true, attachedFilesCount: 2, degradedFramesCount: 0 });
    assert.equal(added.length, 2);
    assert.equal(removed.length, 0);
    assert.equal(appended.length, 1);
    assert.match(appended[0], /00:03\.2/);
    assert.match(appended[0], /00:08\.6/);
  });

  it('fails loudly when attachment remainingCapacity is insufficient', async () => {
    const { windowObj, added, appended } = makeWindow({ remaining: 1 });
    const res = await sendNotesToChat({
      windowObj,
      sessionId: 'sess-1',
      mediaType: 'video',
      title: 'demo.mp4',
      frameNotes: [
        { timecode: '00:03.2', comment: 'f1', snapshotDataUrl: 'data:image/png;base64,AAAA' },
        { timecode: '00:08.6', comment: 'f2', snapshotDataUrl: 'data:image/png;base64,BBBB' },
      ],
    });
    assert.equal(res.ok, false);
    assert.match(res.error, /容量不足/);
    assert.equal(added.length, 0);
    assert.equal(appended.length, 0);
  });

  it('rolls back injected PNG files when appendText rejects', async () => {
    const { windowObj, added, removed } = makeWindow({ appendResult: { ok: false, reason: 'insert-rejected' } });
    const res = await sendNotesToChat({
      windowObj,
      sessionId: 'sess-1',
      mediaType: 'video',
      title: 'demo.mp4',
      frameNotes: [
        { timecode: '00:03.2', comment: 'f1', snapshotDataUrl: 'data:image/png;base64,AAAA' },
      ],
    });
    assert.equal(res.ok, false);
    assert.equal(res.rolledBack, true);
    assert.equal(added.length, 1);
    assert.deepEqual(removed, [added[0].name]);
  });

  it('falls back to text-only coordinates when all video frames are tainted', async () => {
    const { windowObj, added, appended } = makeWindow();
    const res = await sendNotesToChat({
      windowObj,
      sessionId: 'sess-1',
      mediaType: 'video',
      title: 'external.mp4',
      frameNotes: [
        { timecode: '00:05.0', comment: '修改这里', snapshotDataUrl: null, tainted: true, fallbackHint: '时间码 00:05.0 框选: x 10%-40%, y 20%-50%' },
      ],
    });
    assert.deepEqual(res, { ok: true, attachedFilesCount: 0, degradedFramesCount: 1 });
    assert.equal(added.length, 0);
    assert.match(appended[0], /外链无法截帧/);
  });
});
