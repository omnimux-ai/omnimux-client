import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createMediaViewerStore } from '@omnimux/client-shared/media-viewer-store';
import { installNativeFilesBridge } from '../../../omnimux/src/client/attachments/native-files-bridge.js';
import { compositeAnnotatedVideoFrame, formatVideoTimecode } from './annotation-canvas.js';
import { sendNotesToChat } from './send-notes-to-chat.js';

function fakeCanvas(toDataURL) {
  const ctx = {
    save() {},
    restore() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    strokeRect() {},
    arc() {},
    fill() {},
    fillRect() {},
    fillText() {},
    drawImage() {},
  };
  return {
    width: 0,
    height: 0,
    getContext: () => ctx,
    toDataURL,
  };
}

describe('video multiframe notes end-to-end flow', () => {
  it('captures two annotated video frames, injects PNGs, preserves chip draft, and rolls back on failure', async () => {
    const store = createMediaViewerStore();
    const opened = store.openFullscreenPreview({
      item: {
        id: 'vid-e2e-1',
        url: '/omnimux-viewer/asset?path=ad.mp4',
        type: 'video',
        title: '带货成片.mp4',
        durationSec: 15,
      },
      source: 'media-viewer-tab',
      sessionId: 's-e2e',
    });
    assert.equal(opened, true);

    const frame1 = compositeAnnotatedVideoFrame(
      { videoWidth: 1280, videoHeight: 720, currentTime: 3.2 },
      [{ kind: 'rect', points: [{ x: 0.1, y: 0.1 }, { x: 0.35, y: 0.35 }] }],
      [],
      { timestampSec: 3.2, createCanvas: () => fakeCanvas(() => 'data:image/png;base64,AAAA') },
    );
    const frame2 = compositeAnnotatedVideoFrame(
      { videoWidth: 1280, videoHeight: 720, currentTime: 8.6 },
      [{ kind: 'rect', points: [{ x: 0.15, y: 0.78 }, { x: 0.85, y: 0.92 }] }],
      [{ index: 1, xPercent: 50, yPercent: 85, text: '字幕上移' }],
      { timestampSec: 8.6, createCanvas: () => fakeCanvas(() => 'data:image/png;base64,BBBB') },
    );

    assert.equal(store.addVideoFrameNote('vid-e2e-1', {
      timestampSec: 3.2,
      timecode: formatVideoTimecode(3.2),
      comment: '价格角标缩小',
      snapshotDataUrl: frame1.dataUrl,
      snapshotMime: frame1.mime,
    }).ok, true);
    assert.equal(store.addVideoFrameNote('vid-e2e-1', {
      timestampSec: 8.6,
      timecode: formatVideoTimecode(8.6),
      comment: '字幕条上移避开按钮',
      snapshotDataUrl: frame2.dataUrl,
      snapshotMime: frame2.mime,
    }).ok, true);

    const win = {};
    let attachments = [];
    let nextId = 1;
    let draft = '@防晒精华 请按标注修改';
    let occurrences = [{ start: 0, end: 5 }];
    const stopBridge = installNativeFilesBridge(win, {
      sessionId: 's-e2e',
      canAcceptDrop: true,
      maxCount: 5,
      getAttachments: () => attachments,
      addFiles: (files) => {
        attachments = attachments.concat(files.map((file) => ({ id: `att-${nextId++}`, file })));
      },
      removeAttachment: (id) => {
        attachments = attachments.filter((item) => item.id !== id);
      },
      confirmTimeout: 50,
      confirmInterval: 5,
    });
    win.__omnimuxComposerActions = {
      appendText: (text) => {
        draft = `${draft}\n${text}`;
        return { ok: true };
      },
    };

    const res = await sendNotesToChat({
      windowObj: win,
      sessionId: 's-e2e',
      mediaType: 'video',
      title: '带货成片.mp4',
      frameNotes: store.getVideoFrameNotes('vid-e2e-1'),
    });
    assert.deepEqual(res, { ok: true, attachedFilesCount: 2, degradedFramesCount: 0 });
    assert.equal(attachments.length, 2);
    assert.equal(attachments[0].file.type, 'image/png');
    assert.equal(occurrences.length, 1);
    assert.match(draft, /^@防晒精华 请按标注修改\n视频多帧批注/);
    assert.match(draft, /00:03\.2/);
    assert.match(draft, /00:08\.6/);
    assert.equal(draft.includes('\u00b7'), false);

    // Reject appendText to verify rollback clears newly injected PNGs while preserving earlier ones
    win.__omnimuxComposerActions = {
      appendText: () => ({ ok: false, reason: 'insert-rejected' }),
    };
    const failRes = await sendNotesToChat({
      windowObj: win,
      sessionId: 's-e2e',
      mediaType: 'video',
      title: '带货成片.mp4',
      frameNotes: [
        { timecode: '00:11.0', comment: '失败帧', snapshotDataUrl: 'data:image/png;base64,CCCC' },
      ],
    });
    assert.equal(failRes.ok, false);
    assert.equal(failRes.rolledBack, true);
    assert.equal(attachments.length, 2);

    stopBridge();
  });
});
