import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertLocalWrite } from './helpers.ts';

test('workflow local writes reject same-site browser origins', () => {
  assert.throws(
    () => assertLocalWrite({ secFetchSite: 'same-site', origin: 'http://127.0.0.1:5173' }),
    /cross-origin/,
  );
});

test('workflow local writes reject a localhost origin whose port does not match the Host header', () => {
  assert.throws(
    () => assertLocalWrite({ origin: 'http://127.0.0.1:5173', host: '127.0.0.1:64245' }),
    /cross-origin/,
  );
});

test('workflow local writes keep same-origin and native no-origin calls', () => {
  assert.doesNotThrow(() => assertLocalWrite({ secFetchSite: 'same-origin' }));
  assert.doesNotThrow(() => assertLocalWrite({}));
});

test('workflow local writes reject same-site without Origin/Referer and malformed or cross-port Referer (issue #611)', () => {
  assert.throws(() => assertLocalWrite({ secFetchSite: 'same-site' }), /cross-origin/);
  assert.throws(() => assertLocalWrite({ referer: 'not-a-valid-url' }), /cross-origin/);
  assert.throws(
    () => assertLocalWrite({ origin: 'http://127.0.0.1:43120', referer: 'https://evil.example/a' }),
    /cross-origin/,
  );
  assert.throws(
    () => assertLocalWrite({ referer: 'http://127.0.0.1:5173/app', host: '127.0.0.1:64245' }),
    /cross-origin/,
  );
  assert.throws(() => assertLocalWrite({ origin: 'ftp://127.0.0.1:64245' }), /cross-origin/);
  assert.throws(() => assertLocalWrite({ origin: 'http://127.0.0.1:64245 ', host: '127.0.0.1:64245' }), /cross-origin/);
  assert.throws(() => assertLocalWrite({ origin: 'http://127.0.0.1:64245/evil', host: '127.0.0.1:64245' }), /cross-origin/);
  assert.throws(() => assertLocalWrite({ origin: 'http://user:pass@127.0.0.1:64245', host: '127.0.0.1:64245' }), /cross-origin/);
  assert.throws(() => assertLocalWrite({ referer: 'http://user:pass@127.0.0.1:64245/page', host: '127.0.0.1:64245' }), /cross-origin/);
  assert.throws(() => assertLocalWrite({ origin: 'http://127.0.0.1:64245', host: '127.0.0.1:64245/bad' }), /cross-origin/);
  assert.throws(() => assertLocalWrite({ origin: 'http://127.0.0.1:64245', host: '127.0.0.1:64245\\bad' }), /cross-origin/);
  assert.throws(() => assertLocalWrite({ origin: 'http://127.0.0.1', host: '127.0.0.1:' }), /cross-origin/);
  assert.doesNotThrow(() =>
    assertLocalWrite({
      origin: 'http://127.0.0.1:64245',
      referer: 'http://127.0.0.1:64245/canvas',
      host: '127.0.0.1:64245',
      secFetchSite: 'same-origin',
    }),
  );
});
