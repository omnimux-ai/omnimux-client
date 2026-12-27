import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  compileErasePrompt,
  compileInpaintPrompt,
  createEmptyMaskHistory,
  pushMaskStroke,
  redoMaskStroke,
  selectMaskReferenceMode,
  summarizeMaskBounds,
  undoMaskStroke,
} from './maskEditPrompt.ts';

describe('maskEditPrompt pure planner', () => {
  it('supports push, undo, and redo across brush, box, and eraser strokes', () => {
    let history = createEmptyMaskHistory();
    history = pushMaskStroke(history, { id: 'b1', kind: 'box', x: 0.2, y: 0.2, w: 0.3, h: 0.3 });
    assert.equal(history.strokes.length, 1);

    // Tiny box ignored
    history = pushMaskStroke(history, { id: 'tiny', kind: 'box', x: 0.1, y: 0.1, w: 0.002, h: 0.002 });
    assert.equal(history.strokes.length, 1);

    history = pushMaskStroke(history, {
      id: 'br1',
      kind: 'brush',
      radius: 0.04,
      points: [{ x: 0.6, y: 0.6 }, { x: 0.7, y: 0.7 }],
    });
    assert.equal(history.strokes.length, 2);

    history = undoMaskStroke(history);
    assert.equal(history.strokes.length, 1);
    assert.equal(history.redoStack.length, 1);

    history = redoMaskStroke(history);
    assert.equal(history.strokes.length, 2);
    assert.equal(history.redoStack.length, 0);

    // New stroke clears redo stack
    history = undoMaskStroke(history);
    history = pushMaskStroke(history, { id: 'e1', kind: 'eraser', radius: 0.25, points: [{ x: 0.35, y: 0.35 }] });
    assert.equal(history.redoStack.length, 0);
  });

  it('summarizes mask bounds accurately and clears hasMask when fully erased', () => {
    const empty = summarizeMaskBounds([]);
    assert.equal(empty.hasMask, false);
    assert.equal(empty.bounds, null);

    const boxed = summarizeMaskBounds([{ id: 'b1', kind: 'box', x: 0.1, y: 0.1, w: 0.2, h: 0.2 }]);
    assert.equal(boxed.hasMask, true);
    assert.equal(boxed.regionLabel, 'upper-left');
    assert.ok(boxed.areaFraction > 0.02);

    const erased = summarizeMaskBounds([
      { id: 'b1', kind: 'box', x: 0.2, y: 0.2, w: 0.2, h: 0.2 },
      { id: 'e1', kind: 'eraser', radius: 0.22, points: [{ x: 0.3, y: 0.3 }] },
    ]);
    assert.equal(erased.hasMask, false);
  });

  it('selects dual reference mode when maxReferences >= 2 or null, else guide_only', () => {
    assert.equal(selectMaskReferenceMode({ maxReferences: null }), 'dual');
    assert.equal(selectMaskReferenceMode({ maxReferences: 4 }), 'dual');
    assert.equal(selectMaskReferenceMode({ maxReferences: 2 }), 'dual');
    assert.equal(selectMaskReferenceMode({ maxReferences: 1 }), 'guide_only');
    assert.equal(selectMaskReferenceMode({ maxReferences: 0 }), 'guide_only');
    assert.equal(selectMaskReferenceMode(null), 'guide_only');
  });

  it('compiles erase and inpaint prompts with reference strategy instructions', () => {
    const summary = summarizeMaskBounds([{ id: 'b1', kind: 'box', x: 0.5, y: 0.5, w: 0.3, h: 0.3 }]);
    const eraseDual = compileErasePrompt(summary, 'dual');
    assert.match(eraseDual, /Reference image 1 is the clean original/);
    assert.match(eraseDual, /Remove all magenta mask overlay marks/);

    const eraseSingle = compileErasePrompt(summary, 'guide_only');
    assert.match(eraseSingle, /The reference image marks the exact region/);

    const inpaint = compileInpaintPrompt('a ceramic vase with sunlight', summary, 'dual');
    assert.match(inpaint, /a ceramic vase with sunlight/);
    assert.match(inpaint, /Keep every unmasked region completely unchanged/);
  });
});
