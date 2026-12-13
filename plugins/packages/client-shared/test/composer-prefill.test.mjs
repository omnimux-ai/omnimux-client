import assert from 'node:assert/strict';
import test from 'node:test';
import {
  peekComposerPrefill,
  queueComposerPrefill,
  resetComposerPrefill,
  subscribeComposerPrefill,
  takeComposerPrefill,
} from '../src/composer-prefill.js';
import * as hub from '../src/composer-prefill.js?bundle=hub';
import * as viewer from '../src/composer-prefill.js?bundle=viewer';

test('填入请求只被取走一次，空内容不入队', () => {
  resetComposerPrefill();
  assert.equal(queueComposerPrefill({ prompt: '   ', kind: 'image' }), null);
  const queued = queueComposerPrefill({ prompt: 'blue hill', kind: 'video', token: 'a' });
  assert.equal(queued.kind, 'video');
  assert.equal(takeComposerPrefill('other'), null);
  assert.equal(peekComposerPrefill()?.prompt, 'blue hill');
  const seen = [];
  const stop = subscribeComposerPrefill((value) => seen.push(value));
  assert.equal(takeComposerPrefill('a')?.prompt, 'blue hill');
  assert.equal(peekComposerPrefill(), null);
  assert.equal(seen.at(-1), null);
  queueComposerPrefill({ prompt: 'again', kind: 'image', token: 'b' });
  resetComposerPrefill();
  assert.equal(seen.at(-1), null);
  stop();
});

test('两个插件各打一份模块时，写入方与读取方仍共用同一个队列（Issue #2999）', () => {
  // hub 与 viewer 各自打包这个文件；用不同 query 静态导入得到两份独立模块实例来模拟。
  assert.notEqual(hub.queueComposerPrefill, viewer.queueComposerPrefill);
  hub.resetComposerPrefill();

  const seen = [];
  const stop = viewer.subscribeComposerPrefill((value) => seen.push(value));
  hub.queueComposerPrefill({ prompt: 'street interview', kind: 'video', token: 't1' });

  assert.equal(viewer.peekComposerPrefill()?.prompt, 'street interview');
  assert.equal(seen.at(-1)?.kind, 'video');
  assert.equal(viewer.takeComposerPrefill('t1')?.prompt, 'street interview');
  assert.equal(hub.peekComposerPrefill(), null);
  assert.equal(seen.at(-1), null);
  stop();
});

test('一个订阅者出错时，其余订阅者仍收到通知（Issue #3013）', () => {
  resetComposerPrefill();
  const seen = [];
  const stopBad = subscribeComposerPrefill(() => { throw new Error('closed page'); });
  const stopGood = subscribeComposerPrefill((value) => seen.push(value));
  try {
    queueComposerPrefill({ prompt: 'still delivered', kind: 'image', token: 'e1' });
    assert.equal(seen.at(-1)?.prompt, 'still delivered');
    assert.equal(takeComposerPrefill('e1')?.prompt, 'still delivered');
    assert.equal(seen.at(-1), null);
  } finally {
    stopBad();
    stopGood();
    resetComposerPrefill();
  }
});
