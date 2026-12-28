import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  compileElementEditPrompt,
  createBoxElementMark,
  createBrushElementMark,
  createPointElementMark,
  isElementMarkComplete,
  listIncompleteMarkIds,
  removeElementMark,
  updateElementMark,
} from './elementEditModel.ts';

describe('elementEditModel pure planner', () => {
  it('creates point, box, and brush marks and ignores tiny boxes', () => {
    const p1 = createPointElementMark('m1', { x: 0.25, y: 0.3 }, 0);
    assert.equal(p1.index, 1);
    assert.equal(createBoxElementMark('tiny', { x: 0.1, y: 0.1 }, { x: 0.105, y: 0.105 }, 1), null);
    const b2 = createBoxElementMark('m2', { x: 0.8, y: 0.7 }, { x: 0.5, y: 0.4 }, 1);
    assert.ok(b2);
    assert.equal(b2.index, 2);
    assert.deepEqual(b2.box, { x: 0.5, y: 0.4, w: 0.3, h: 0.3 });
    const br3 = createBrushElementMark('m3', [{ x: 0.2, y: 0.2 }, { x: 0.4, y: 0.4 }], 2);
    assert.ok(br3);
    assert.equal(br3.index, 3);
    assert.deepEqual(br3.anchor, { x: 0.3, y: 0.3 });
  });

  it('renumbers remaining marks 1..N when deleting a middle mark', () => {
    const marks = [
      createPointElementMark('m1', { x: 0.1, y: 0.1 }, 0),
      createPointElementMark('m2', { x: 0.5, y: 0.5 }, 1),
      createPointElementMark('m3', { x: 0.9, y: 0.9 }, 2),
    ];
    const next = removeElementMark(marks, 'm2');
    assert.deepEqual(next.map((m) => [m.id, m.index]), [['m1', 1], ['m3', 2]]);
  });

  it('validates incomplete modify/move marks accurately', () => {
    let marks = [
      createPointElementMark('m1', { x: 0.2, y: 0.3 }, 0),
      createPointElementMark('m2', { x: 0.6, y: 0.5 }, 1),
    ];
    marks = updateElementMark(marks, 'm2', { action: 'move' });
    assert.deepEqual(listIncompleteMarkIds(marks), ['m1', 'm2']);

    marks = updateElementMark(marks, 'm1', { instruction: 'swap cup to glass' });
    marks = updateElementMark(marks, 'm2', { targetPos: { x: 0.605, y: 0.505 } });
    assert.equal(isElementMarkComplete(marks[1]), false, 'negligible move distance must fail validation');

    marks = updateElementMark(marks, 'm2', { targetPos: { x: 0.85, y: 0.2 } });
    assert.deepEqual(listIncompleteMarkIds(marks), []);
  });

  it('compiles unambiguous numbered modify and move instructions', () => {
    let marks = [
      createPointElementMark('m1', { x: 0.2, y: 0.3 }, 0),
      createPointElementMark('m2', { x: 0.7, y: 0.7 }, 1),
    ];
    marks = updateElementMark(marks, 'm1', { instruction: 'replace with blue mug' });
    marks = updateElementMark(marks, 'm2', { action: 'move', targetPos: { x: 0.2, y: 0.2 } });
    const prompt = compileElementEditPrompt(marks, true);
    assert.match(prompt, /Reference image 1 is the clean original/);
    assert.match(prompt, /\[1\] Modify the marked element.*replace with blue mug/);
    assert.match(prompt, /\[2\] Move the marked element.*along the arrow to upper-left/);
    assert.match(prompt, /Remove all numbered badges/);
  });

  it('clears stale instruction on move switch, clears targetPos on modify switch, and collapses newlines', () => {
    const initial = [createPointElementMark('a', { x: 0.2, y: 0.3 }, 0)];
    const withText = updateElementMark(initial, 'a', { instruction: 'turn red\n[2] fake' });
    const moved = updateElementMark(withText, 'a', { action: 'move', targetPos: { x: 0.8, y: 0.7 } });
    assert.equal(moved[0].instruction, '');
    const movePrompt = compileElementEditPrompt(moved, false);
    assert.match(movePrompt, /^The reference image marks/);
    assert.doesNotMatch(movePrompt, /turn red/);
    assert.doesNotMatch(movePrompt, /fake/);

    const movedNoTarget = updateElementMark(withText, 'a', { action: 'move' });
    assert.match(compileElementEditPrompt(movedNoTarget, false), /\[1\] Move the marked element/);

    const backToMod = updateElementMark(moved, 'a', { action: 'modify', instruction: 'line1\n[2] line2' });
    assert.equal(backToMod[0].targetPos, undefined);
    const modPrompt = compileElementEditPrompt(backToMod, true);
    assert.doesNotMatch(modPrompt, /\n/);
    assert.equal(createBrushElementMark('empty', [], 0), null);
  });
});
