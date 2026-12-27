import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_ANNOTATE_TEXT_LEN,
  clearAnnotations,
  createInitialAnnotationState,
  pushAnnotation,
  redoAnnotation,
  sanitizeAnnotationItem,
  undoAnnotation,
} from './annotateModel.ts';

test('prunes zero-length brush, tiny rect, and blank text annotations', () => {
  assert.equal(sanitizeAnnotationItem({
    id: 'b1',
    type: 'brush',
    color: '#ef4444',
    strokeWidth: 4,
    points: [{ x: 0.5, y: 0.5 }, { x: 0.5, y: 0.5 }],
  }), null);
  assert.equal(sanitizeAnnotationItem({
    id: 'r1',
    type: 'rect',
    color: '#ef4444',
    strokeWidth: 4,
    x: 0.1,
    y: 0.1,
    width: 0.002,
    height: 0.2,
  }), null);
  assert.equal(sanitizeAnnotationItem({
    id: 't1',
    type: 'text',
    color: '#ef4444',
    strokeWidth: 4,
    x: 0.2,
    y: 0.2,
    text: '   ',
  }), null);
});

test('clamps text length, invalid hex color, and stroke width', () => {
  const clean = sanitizeAnnotationItem({
    id: 't2',
    type: 'text',
    color: 'not-a-color',
    strokeWidth: 99,
    x: 1.5,
    y: -0.2,
    text: 'a'.repeat(200),
  });
  assert.ok(clean && clean.type === 'text');
  assert.equal(clean.color, '#ef4444');
  assert.equal(clean.strokeWidth, 18);
  assert.equal(clean.x, 1);
  assert.equal(clean.y, 0);
  assert.equal(clean.text.length, MAX_ANNOTATE_TEXT_LEN);
});

test('undo/redo stacks operate immutably and new pushes clear redo history', () => {
  let s = createInitialAnnotationState();
  s = pushAnnotation(s, {
    id: 'r1',
    type: 'rect',
    color: '#3b82f6',
    strokeWidth: 6,
    x: 0.1,
    y: 0.1,
    width: 0.3,
    height: 0.3,
  });
  s = pushAnnotation(s, {
    id: 'b1',
    type: 'brush',
    color: '#22c55e',
    strokeWidth: 4,
    points: [{ x: 0.2, y: 0.2 }, { x: 0.5, y: 0.5 }],
  });
  assert.equal(s.items.length, 2);

  s = undoAnnotation(s);
  assert.equal(s.items.length, 1);
  assert.equal(s.redoStack.length, 1);

  s = redoAnnotation(s);
  assert.equal(s.items.length, 2);
  assert.equal(s.redoStack.length, 0);

  s = undoAnnotation(s);
  s = pushAnnotation(s, {
    id: 't1',
    type: 'text',
    color: '#ffffff',
    strokeWidth: 5,
    x: 0.2,
    y: 0.2,
    text: 'Note',
  });
  assert.equal(s.redoStack.length, 0);
  assert.equal(s.items.length, 2);

  s = clearAnnotations();
  assert.equal(s.items.length, 0);
});

test('filters non-finite brush coordinates instead of clamping NaN to origin', () => {
  const s = createInitialAnnotationState();
  const next = pushAnnotation(s, {
    id: 'nan_brush',
    type: 'brush',
    color: '#ef4444',
    strokeWidth: 4,
    points: [{ x: 0.5, y: 0.5 }, { x: Number.NaN, y: Number.NaN }],
  });
  assert.equal(next.items.length, 0);
});
