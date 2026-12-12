import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createAttachmentStore,
  inferExtension,
  generateFingerprint,
  normalizeAttachmentPreviewUrl,
  MAX_ATTACHMENTS_PER_SESSION,
} from '../src/attachments-store.js';
import * as hubStoreCopy from '../src/attachments-store.js?bundle=hub';
import * as assetsStoreCopy from '../src/attachments-store.js?bundle=assets';

function makePayload(overrides) {
  return {
    sourcePlugin: 'omnimux-workflow',
    kind: 'document',
    relativePath: `docs/${overrides.entityId}.md`,
    ...overrides,
  };
}

function installFakeWindow() {
  const listeners = new Map();
  const fakeWindow = {
    addEventListener(type, listener) {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    dispatchEvent(event) {
      for (const listener of [...(listeners.get(event.type) ?? [])]) listener(event);
      return true;
    },
  };
  globalThis.window = fakeWindow;
  return {
    listenerCount(type) {
      return listeners.get(type)?.size ?? 0;
    },
    dispatch(type, detail) {
      return fakeWindow.dispatchEvent({ type, detail });
    },
  };
}

test('normalizeAttachmentPreviewUrl sanitizes unsafe values and normalizes local-file prefix', () => {
  assert.equal(normalizeAttachmentPreviewUrl(null), '');
  assert.equal(normalizeAttachmentPreviewUrl('[object Object]'), '');
  assert.equal(normalizeAttachmentPreviewUrl('javascript:alert(1)'), '');
  assert.equal(normalizeAttachmentPreviewUrl('data:text/html,<script>'), '');
  assert.equal(normalizeAttachmentPreviewUrl('data:image/png;base64,abc'), 'data:image/png;base64,abc');
  assert.equal(
    normalizeAttachmentPreviewUrl(' /api/local-file?path=%2Ftmp%2Fa.mp4 '),
    '/omnimux-workflow/api/local-file?path=%2Ftmp%2Fa.mp4',
  );
  assert.equal(
    normalizeAttachmentPreviewUrl('http://127.0.0.1:3000/api/local-file?path=x.png'),
    'http://127.0.0.1:3000/omnimux-workflow/api/local-file?path=x.png',
  );
});

test('inferExtension: 正确提取全大写格式扩展名', () => {
  assert.equal(inferExtension('未命名表格.htable', '.hilo/tables/node-01.htable'), 'HTABLE');
  assert.equal(inferExtension('请创作一个[时长]的[类.md', 'prompts/template.md'), 'MD');
  assert.equal(inferExtension('镜头_01.mp4', 'assets/videos/shot1.mp4'), 'MP4');
  assert.equal(inferExtension('无扩展名文件', 'some/path', 'custom_ext'), 'CUSTOM_EXT');
});

test('AttachmentStore: 基础增删与多会话隔离', () => {
  const store = createAttachmentStore();
  const sessionA = 'session-alpha';
  const sessionB = 'session-beta';

  let sessionANotifyCount = 0;
  let sessionBNotifyCount = 0;

  const unsubA = store.subscribe(sessionA, () => {
    sessionANotifyCount++;
  });
  const unsubB = store.subscribe(sessionB, () => {
    sessionBNotifyCount++;
  });

  const res1 = store.addAttachment(sessionA, {
    sourcePlugin: 'omnimux-workflow',
    kind: 'table',
    entityId: 'node-tbl-01',
    title: '未命名表格.htable',
    relativePath: '.hilo/tables/node-tbl-01.htable',
  });
  assert.equal(res1.ok, true);
  assert.equal(sessionANotifyCount, 1);
  assert.equal(sessionBNotifyCount, 0);

  const snapA1 = store.getSnapshot(sessionA);
  const snapB1 = store.getSnapshot(sessionB);
  assert.equal(snapA1.length, 1);
  assert.equal(snapA1[0].extension, 'HTABLE');
  assert.equal(snapB1.length, 0);

  const res2 = store.addAttachment(sessionB, {
    sourcePlugin: 'omnimux-workflow',
    kind: 'video',
    entityId: 'node-vid-01',
    title: '主角镜头.mp4',
    relativePath: 'assets/videos/shot1.mp4',
    duration: '0:31',
    previewUrl: 'blob:http://localhost/video-thumb.png',
  });
  assert.equal(res2.ok, true);
  assert.equal(sessionBNotifyCount, 1);

  const snapB2 = store.getSnapshot(sessionB);
  assert.equal(snapB2.length, 1);
  assert.equal(snapB2[0].duration, '0:31');
  assert.equal(snapB2[0].extension, 'MP4');

  const resDuplicate = store.addAttachment(sessionA, {
    sourcePlugin: 'omnimux-workflow',
    kind: 'table',
    entityId: 'node-tbl-01',
    title: '未命名表格.htable',
    relativePath: '.hilo/tables/node-tbl-01.htable',
  });
  assert.equal(resDuplicate.ok, false);
  assert.equal(resDuplicate.reason, 'duplicate');
  assert.equal(store.getSnapshot(sessionA).length, 1);

  store.removeAttachment(sessionA, snapA1[0].id);
  assert.equal(store.getSnapshot(sessionA).length, 0);

  store.clear(sessionB);
  assert.equal(store.getSnapshot(sessionB).length, 0);

  unsubA();
  unsubB();
});

test('AttachmentStore: 单会话上限约束 (MAX_ATTACHMENTS_PER_SESSION = 20)', () => {
  const store = createAttachmentStore();
  const sessionId = 'session-limit-test';

  for (let i = 0; i < MAX_ATTACHMENTS_PER_SESSION; i++) {
    const res = store.addAttachment(sessionId, {
      sourcePlugin: 'omnimux-workflow',
      kind: 'document',
      entityId: `doc-${i}`,
      title: `文档_${i}.md`,
      relativePath: `docs/doc_${i}.md`,
    });
    assert.equal(res.ok, true);
  }

  assert.equal(store.getSnapshot(sessionId).length, 20);

  const resOverflow = store.addAttachment(sessionId, {
    sourcePlugin: 'omnimux-workflow',
    kind: 'document',
    entityId: 'doc-overflow',
    title: '超限文档.md',
    relativePath: 'docs/doc_overflow.md',
  });
  assert.equal(resOverflow.ok, false);
  assert.equal(resOverflow.reason, 'quota-exceeded');
  assert.equal(store.getSnapshot(sessionId).length, 20);
});

test('AttachmentStore: Stage 无 sessionId 落入 default，claimPendingAttachments 认领到目标会话并通知', () => {
  const store = createAttachmentStore();
  const targetSession = 'session-xxx';

  let defaultNotifyCount = 0;
  let targetNotifyCount = 0;
  const unsubDefault = store.subscribe('default', () => {
    defaultNotifyCount++;
  });
  const unsubTarget = store.subscribe(targetSession, () => {
    targetNotifyCount++;
  });

  const pendingRes = store.addAttachment('', {
    sourcePlugin: 'omnimux-inspiration',
    kind: 'inspiration',
    entityId: 'insp-01',
    title: '灵感封面.png',
    relativePath: 'inspiration/insp-01.png',
    previewUrl: 'blob:http://localhost/cover.png',
  });
  assert.equal(pendingRes.ok, true);
  assert.equal(pendingRes.attachment?.sessionId, 'default');
  assert.equal(store.getSnapshot('default').length, 1);
  assert.equal(store.getSnapshot(targetSession).length, 0);
  assert.equal(defaultNotifyCount, 1);
  assert.equal(targetNotifyCount, 0);

  const pendingId = store.getSnapshot('default')[0].id;

  const migrated = store.claimPendingAttachments(targetSession);
  assert.equal(migrated, 1);
  assert.equal(store.getSnapshot('default').length, 0);
  const claimed = store.getSnapshot(targetSession);
  assert.equal(claimed.length, 1);
  assert.equal(claimed[0].id, pendingId);
  assert.equal(claimed[0].sessionId, targetSession);
  assert.equal(claimed[0].title, '灵感封面.png');
  assert.equal(targetNotifyCount, 1);
  assert.equal(defaultNotifyCount, 2);

  assert.equal(store.claimPendingAttachments(targetSession), 0);
  assert.equal(store.claimPendingAttachments('default'), 0);
  assert.equal(store.claimPendingAttachments(''), 0);

  unsubDefault();
  unsubTarget();
});

test('AttachmentStore: setActiveSessionId 自动触发 claimPendingAttachments', () => {
  const store = createAttachmentStore();
  const targetSession = 'session-auto-claim';

  let targetNotifyCount = 0;
  const unsubTarget = store.subscribe(targetSession, () => {
    targetNotifyCount++;
  });

  store.addAttachment('', makePayload({
    entityId: 'auto-1',
    title: '自动认领.md',
    kind: 'document',
  }));
  store.addAttachment('', {
    sourcePlugin: 'omnimux-workflow',
    kind: 'video',
    entityId: 'auto-vid',
    title: '镜头.mp4',
    relativePath: 'assets/auto.mp4',
  });

  assert.equal(store.getActiveSessionId(), 'default');
  assert.equal(store.getSnapshot('default').length, 2);
  assert.equal(store.getSnapshot(targetSession).length, 0);
  assert.equal(targetNotifyCount, 0);

  store.setActiveSessionId(targetSession);

  assert.equal(store.getActiveSessionId(), targetSession);
  assert.equal(store.getSnapshot('default').length, 0);
  const claimed = store.getSnapshot(targetSession);
  assert.equal(claimed.length, 2);
  assert.ok(claimed.every((item) => item.sessionId === targetSession));
  assert.equal(targetNotifyCount, 1);

  const directRes = store.addAttachment('', makePayload({
    entityId: 'auto-2',
    title: '直达活跃会话.md',
  }));
  assert.equal(directRes.ok, true);
  assert.equal(directRes.attachment?.sessionId, targetSession);
  assert.equal(store.getSnapshot(targetSession).length, 3);
  assert.equal(store.getSnapshot('default').length, 0);

  unsubTarget();
});

test('AttachmentStore: claimPendingAttachments 指纹去重，不重复迁入已有附件', () => {
  const store = createAttachmentStore();
  const targetSession = 'session-dedup';

  const sharedPayload = {
    sourcePlugin: 'omnimux-workflow',
    kind: 'table',
    entityId: 'node-tbl-dup',
    title: '未命名表格.htable',
    relativePath: '.hilo/tables/node-tbl-dup.htable',
  };

  const existing = store.addAttachment(targetSession, sharedPayload);
  assert.equal(existing.ok, true);

  store.addAttachment('default', sharedPayload);
  store.addAttachment('default', makePayload({
    entityId: 'fresh-doc',
    title: '新文档.md',
  }));

  assert.equal(store.getSnapshot('default').length, 2);
  assert.equal(store.getSnapshot(targetSession).length, 1);

  const fingerprint = generateFingerprint(sharedPayload);
  const migrated = store.claimPendingAttachments(targetSession);
  assert.equal(migrated, 1);
  assert.equal(store.getSnapshot('default').length, 0);

  const snap = store.getSnapshot(targetSession);
  assert.equal(snap.length, 2);
  assert.equal(snap.filter((item) => item.fingerprint === fingerprint).length, 1);
  assert.equal(snap[0].id, existing.attachment?.id);
  assert.equal(snap[1].entityId, 'fresh-doc');
  assert.equal(snap[1].sessionId, targetSession);
});

test('AttachmentStore: claimPendingAttachments 遵守单会话容量上限', () => {
  const store = createAttachmentStore();
  const targetSession = 'session-claim-cap';

  for (let i = 0; i < MAX_ATTACHMENTS_PER_SESSION - 2; i++) {
    const res = store.addAttachment(targetSession, makePayload({
      entityId: `existing-${i}`,
      title: `已有_${i}.md`,
    }));
    assert.equal(res.ok, true);
  }
  for (let i = 0; i < 4; i++) {
    const res = store.addAttachment('default', makePayload({
      entityId: `pending-${i}`,
      title: `待认领_${i}.md`,
    }));
    assert.equal(res.ok, true);
  }

  const migrated = store.claimPendingAttachments(targetSession);
  assert.equal(migrated, 2);
  assert.equal(store.getSnapshot(targetSession).length, MAX_ATTACHMENTS_PER_SESSION);
  assert.equal(store.getSnapshot('default').length, 0);

  const titles = store.getSnapshot(targetSession).map((item) => item.title);
  assert.ok(titles.includes('待认领_0.md'));
  assert.ok(titles.includes('待认领_1.md'));
  assert.ok(!titles.includes('待认领_2.md'));
  assert.ok(!titles.includes('待认领_3.md'));
});

test('AttachmentStore: addAttachment 空 sessionId 在无活跃会话时落入 default', () => {
  const store = createAttachmentStore();
  assert.equal(store.getActiveSessionId(), 'default');

  const res = store.addAttachment('', makePayload({
    entityId: 'parked',
    title: '暂存.md',
  }));
  assert.equal(res.ok, true);
  assert.equal(res.attachment?.sessionId, 'default');
  assert.equal(store.getSnapshot('default').length, 1);
  assert.equal(store.getSnapshot('session-nobody').length, 0);
});

test('AttachmentStore: addAttachment 运行时门禁拦截 [object Object] 与自动自愈商品对象', () => {
  const store = createAttachmentStore();

  const dirtyRes = store.addAttachment('s1', makePayload({
    entityId: 'dirty-1',
    title: '脏预览.png',
    previewUrl: '[object Object]',
  }));
  assert.equal(dirtyRes.ok, true);
  assert.equal(dirtyRes.attachment?.previewUrl, '');

  const dirtyPrefixRes = store.addAttachment('s1', makePayload({
    entityId: 'dirty-2',
    title: '脏前缀.png',
    previewUrl: 'http://localhost:43120/[object Object]',
  }));
  assert.equal(dirtyPrefixRes.ok, true);
  assert.equal(dirtyPrefixRes.attachment?.previewUrl, '');

  const objRes = store.addAttachment('s1', makePayload({
    entityId: 'prd_bra',
    title: '中老年纯棉文胸',
    previewUrl: {
      id: 'prd_bra',
      cover: { id: 'med_bra_cover' },
    },
  }));
  assert.equal(objRes.ok, true);
  assert.equal(
    objRes.attachment?.previewUrl,
    '/omnimux/products/prd_bra?preview=med_bra_cover',
  );
});

const globalEventPayload = {
  sourcePlugin: 'omnimux-workflow',
  kind: 'video',
  entityId: 'node-video-1',
  title: 'video.mp4',
  relativePath: 'assets/videos/video.mp4',
};

test('installGlobalEvents 幂等：重复安装只保留一套监听', () => {
  const hadWindow = 'window' in globalThis;
  const prevWindow = globalThis.window;
  try {
    const host = installFakeWindow();
    const store = createAttachmentStore();

    store.installGlobalEvents();
    store.installGlobalEvents();

    assert.equal(host.listenerCount('omnimux:add-to-conversation'), 1);
    assert.equal(host.listenerCount('omnimux:remove-from-conversation'), 1);
    assert.equal(host.listenerCount('omnimux:clear-conversation-attachments'), 1);
  } finally {
    if (hadWindow) globalThis.window = prevWindow;
    else delete globalThis.window;
  }
});

test('重复安装后同一事件只入桶一次', () => {
  const hadWindow = 'window' in globalThis;
  const prevWindow = globalThis.window;
  try {
    const host = installFakeWindow();
    const store = createAttachmentStore();

    store.installGlobalEvents();
    store.installGlobalEvents();
    host.dispatch('omnimux:add-to-conversation', globalEventPayload);

    assert.equal(store.getSnapshot('default').length, 1);
  } finally {
    if (hadWindow) globalThis.window = prevWindow;
    else delete globalThis.window;
  }
});

test('先安装方撤销后仍可重新安装并在新桶内生效', () => {
  const hadWindow = 'window' in globalThis;
  const prevWindow = globalThis.window;
  try {
    const host = installFakeWindow();
    const store = createAttachmentStore();

    const dispose = store.installGlobalEvents();
    dispose();
    assert.equal(host.listenerCount('omnimux:add-to-conversation'), 0);

    store.installGlobalEvents();
    host.dispatch('omnimux:add-to-conversation', { ...globalEventPayload, sessionId: 'sess-1' });

    assert.equal(host.listenerCount('omnimux:add-to-conversation'), 1);
    assert.equal(store.getSnapshot('sess-1').length, 1);
  } finally {
    if (hadWindow) globalThis.window = prevWindow;
    else delete globalThis.window;
  }
});

test('getGlobalAttachmentStore: shares one global singleton via window.__omnimuxAttachments across bundles', () => {
  assert.notEqual(hubStoreCopy.getGlobalAttachmentStore, assetsStoreCopy.getGlobalAttachmentStore);
  const hadWindow = 'window' in globalThis;
  const prevWindow = globalThis.window;
  try {
    installFakeWindow();
    const a = hubStoreCopy.getGlobalAttachmentStore();
    const b = assetsStoreCopy.getGlobalAttachmentStore();
    assert.equal(a, b);
    assert.equal(globalThis.window.__omnimuxAttachments, a);
    a.addAttachment('sess-cross', makePayload({ entityId: 'shared-1', title: 'Shared.md' }));
    assert.equal(b.getSnapshot('sess-cross').length, 1);
  } finally {
    if (hadWindow) globalThis.window = prevWindow;
    else delete globalThis.window;
  }
});
