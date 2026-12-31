import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { JSDOM } from 'jsdom';
import {
  cleanAnnotationPrefix,
  resolveAnnotationPromptSync,
} from './media-slot.js';
import {
  clampSelectionOffsets,
  placeCaretInTextNode,
  removeEmptyAdjacentTextNodes,
} from './prompt-caret-helpers.js';

describe('prompt mention caret helpers', () => {
  it('cleanAnnotationPrefix preserves trailing whitespace while editing and still strips malformed prefixes', () => {
    const empty = [];
    assert.equal(cleanAnnotationPrefix('', empty), '');
    assert.equal(cleanAnnotationPrefix('@ref[img_1:0:a.png] ', empty), '@ref[img_1:0:a.png] ');
    assert.equal(cleanAnnotationPrefix('hello ', empty), 'hello ');
    assert.equal(cleanAnnotationPrefix('hello\n', empty), 'hello\n');
    assert.equal(cleanAnnotationPrefix('  leading kept ', empty), '  leading kept ');

    const saved = [
      { index: 1, text: '提亮' },
      { index: 2, text: '换背景' },
    ];
    assert.equal(cleanAnnotationPrefix('标记 1：提亮；标记 2：换背景；@ref[img_1:0:a.png] ', saved), '@ref[img_1:0:a.png] ');
    assert.equal(cleanAnnotationPrefix('标记 1：提亮；标记 2：换背景；   ', saved), '');
    assert.equal(cleanAnnotationPrefix('标记 1：提；标记 2：换背景；保留尾部空格 ', saved), '保留尾部空格 ');
    assert.equal(cleanAnnotationPrefix('标记 1：；换成银色', saved), '换成银色');
    assert.equal(cleanAnnotationPrefix('标记 1：', saved), '');
    assert.equal(cleanAnnotationPrefix(null, saved), '');
  });

  it('resolveAnnotationPromptSync only overwrites prompt when annotation prefix transitions or drifts', () => {
    assert.equal(
      resolveAnnotationPromptSync({
        nextAnnotationPrefix: '',
        prevAnnotationPrefix: '',
        currentDraft: '@ref[img_1:0:a.png] ',
        userPromptSuffix: '@ref[img_1:0:a.png]',
      }),
      null,
    );

    assert.equal(
      resolveAnnotationPromptSync({
        nextAnnotationPrefix: '标记 1：提亮',
        prevAnnotationPrefix: '标记 1：提亮',
        currentDraft: '标记 1：提亮；@ref[img_1:0:a.png] ',
        userPromptSuffix: '@ref[img_1:0:a.png] ',
      }),
      null,
    );

    assert.equal(
      resolveAnnotationPromptSync({
        nextAnnotationPrefix: '标记 1：提亮',
        prevAnnotationPrefix: '',
        currentDraft: '@ref[img_1:0:a.png] ',
        userPromptSuffix: '@ref[img_1:0:a.png] ',
      }),
      '标记 1：提亮；@ref[img_1:0:a.png] ',
    );

    assert.equal(
      resolveAnnotationPromptSync({
        nextAnnotationPrefix: '标记 1：提亮',
        prevAnnotationPrefix: '标记 1：提',
        currentDraft: '标记 1：提；说明 ',
        userPromptSuffix: '说明 ',
      }),
      '标记 1：提亮；说明 ',
    );

    assert.equal(
      resolveAnnotationPromptSync({
        nextAnnotationPrefix: '标记 1：提亮',
        prevAnnotationPrefix: '标记 1：提亮',
        currentDraft: '被外部清空',
        userPromptSuffix: '说明',
      }),
      '标记 1：提亮；说明',
    );

    assert.equal(
      resolveAnnotationPromptSync({
        nextAnnotationPrefix: '标记 1：提亮',
        prevAnnotationPrefix: '',
        currentDraft: '',
        userPromptSuffix: '',
      }),
      '标记 1：提亮',
    );

    assert.equal(
      resolveAnnotationPromptSync({
        nextAnnotationPrefix: '',
        prevAnnotationPrefix: '标记 1：提亮',
        currentDraft: '标记 1：提亮；@ref[img_1:0:a.png] ',
        userPromptSuffix: '@ref[img_1:0:a.png] ',
      }),
      '@ref[img_1:0:a.png] ',
    );
  });

  it('clampSelectionOffsets clamps selection bounds cleanly to shorter or empty values', () => {
    assert.equal(clampSelectionOffsets(null, 10), null);
    assert.equal(clampSelectionOffsets({ start: NaN, end: 2 }, 10), null);
    assert.deepEqual(clampSelectionOffsets({ start: 8, end: 15 }, 5), { start: 5, end: 5 });
    assert.deepEqual(clampSelectionOffsets({ start: -2, end: 3 }, 5), { start: 0, end: 3 });
    assert.deepEqual(clampSelectionOffsets({ start: 4, end: 1 }, 5), { start: 1, end: 4 });
    assert.deepEqual(clampSelectionOffsets({ start: 3, end: 3 }, 0), { start: 0, end: 0 });
  });

  it('removeEmptyAdjacentTextNodes strips empty split text nodes around inserted pill without touching non-empty siblings', () => {
    const dom = new JSDOM('<div id="ed"></div>');
    const doc = dom.window.document;
    const ed = doc.getElementById('ed');
    const beforeKeep = doc.createTextNode('请把');
    const emptyPrev1 = doc.createTextNode('');
    const emptyPrev2 = doc.createTextNode('');
    const pill = doc.createElement('span');
    pill.className = 'omx-prompt-token';
    const emptyNext = doc.createTextNode('');
    const afterKeep = doc.createTextNode('换成红色');
    ed.append(beforeKeep, emptyPrev1, emptyPrev2, pill, emptyNext, afterKeep);

    const removed = removeEmptyAdjacentTextNodes(pill);
    assert.equal(removed, 3);
    assert.equal(ed.childNodes.length, 3);
    assert.equal(ed.childNodes.item(0)?.nodeValue, '请把');
    assert.equal(ed.childNodes.item(1), pill);
    assert.equal(ed.childNodes.item(2)?.nodeValue, '换成红色');
    dom.window.close();
  });

  it('placeCaretInTextNode places collapsed caret inside the trailing space text node instead of the parent div', () => {
    const dom = new JSDOM('<div id="ed" contenteditable="true"></div>');
    const doc = dom.window.document;
    const sel = dom.window.getSelection();
    const ed = doc.getElementById('ed');
    const pill = doc.createElement('span');
    pill.setAttribute('contenteditable', 'false');
    const spaceNode = doc.createTextNode(' ');
    ed.append(pill, spaceNode);

    const placed = placeCaretInTextNode(doc, sel, spaceNode, 1);
    assert.equal(Boolean(placed), true);
    assert.equal(sel.rangeCount, 1);
    const live = sel.getRangeAt(0);
    assert.equal(live.collapsed, true);
    assert.equal(live.startContainer, spaceNode);
    assert.equal(live.startOffset, 1);

    const clamped = placeCaretInTextNode(doc, sel, spaceNode, 99);
    assert.equal(Boolean(clamped), true);
    assert.equal(sel.getRangeAt(0).startContainer, spaceNode);
    assert.equal(sel.getRangeAt(0).startOffset, 1);

    assert.equal(placeCaretInTextNode(doc, sel, ed, 0), null);
    dom.window.close();
  });
});
