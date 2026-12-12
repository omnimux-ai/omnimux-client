import assert from 'node:assert/strict';
import test from 'node:test';
import { COMPOSER_EDITOR_SELECTOR, focusEditorElement } from '../src/focus-editor.js';

function createStubEditor(connected = true) {
  const calls = [];
  return {
    calls,
    isConnected: connected,
    focus(opts) {
      calls.push(opts);
    },
  };
}

test('focus-editor: resolves document, window, connected container, and skips disconnected/null targets', () => {
  assert.match(COMPOSER_EDITOR_SELECTOR, /\[data-composer-input="true"\]/);

  const cardEditor = createStubEditor(true);
  const card = {
    isConnected: true,
    querySelector: (selector) => (selector === COMPOSER_EDITOR_SELECTOR ? cardEditor : null),
  };
  focusEditorElement(card);
  assert.deepEqual(cardEditor.calls, [{ preventScroll: true }]);

  const disconnected = {
    isConnected: false,
    querySelector: () => {
      throw new Error('disconnected container should never querySelector');
    },
  };
  focusEditorElement(disconnected);

  for (const empty of [null, undefined, {}]) {
    assert.doesNotThrow(() => focusEditorElement(empty));
  }

  const winEditor = createStubEditor(true);
  const fakeDoc = {
    nodeType: 9,
    documentElement: {},
    querySelector: (selector) => (selector === COMPOSER_EDITOR_SELECTOR ? winEditor : null),
  };
  focusEditorElement({ document: fakeDoc }, { preventScroll: true });
  assert.equal(winEditor.calls.length, 1);

  const hadDoc = 'document' in globalThis;
  const prevDoc = globalThis.document;
  const globalEditor = createStubEditor(true);
  globalThis.document = {
    nodeType: 9,
    documentElement: {},
    querySelector: () => globalEditor,
  };
  try {
    focusEditorElement();
    assert.equal(globalEditor.calls.length, 1);
  } finally {
    if (hadDoc) globalThis.document = prevDoc;
    else delete globalThis.document;
  }
});
