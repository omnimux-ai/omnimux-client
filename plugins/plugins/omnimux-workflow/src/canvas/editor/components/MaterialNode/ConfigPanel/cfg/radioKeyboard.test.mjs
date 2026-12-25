import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleRadioGroupKeyDown } from './radioKeyboard.ts';

function makeEvent(key, extra = {}) {
  let prevented = false;
  return {
    key,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    currentTarget: {
      closest: () => null,
    },
    preventDefault() {
      prevented = true;
    },
    get prevented() {
      return prevented;
    },
    ...extra,
  };
}

test('handleRadioGroupKeyDown skips disabled and readOnly items in linear and grid stepping', () => {
  const items = [
    { value: 'a' },
    { value: 'b', disabled: true },
    { value: 'c', readOnly: true },
    { value: 'd' },
  ];
  const picked = [];
  const ev = makeEvent('ArrowRight');
  handleRadioGroupKeyDown(ev, {
    items,
    currentIndex: 0,
    columns: 1,
    onSelect: (item, index) => picked.push([item.value, index]),
  });
  assert.equal(ev.prevented, true);
  assert.deepEqual(picked, [['d', 3]]);

  // 2x2 grid where cell directly below index 0 (index 2) is readOnly -> falls back to enabled cell in same row (index 3).
  const gridPicked = [];
  const evDown = makeEvent('ArrowDown');
  handleRadioGroupKeyDown(evDown, {
    items,
    currentIndex: 0,
    columns: 2,
    onSelect: (item, index) => gridPicked.push([item.value, index]),
  });
  assert.equal(evDown.prevented, true);
  assert.deepEqual(gridPicked, [['d', 3]]);
});

test('handleRadioGroupKeyDown ignores modifier combos and handles Home/End skipping disabled edges', () => {
  const items = [
    { value: 'first', disabled: true },
    { value: 'second' },
    { value: 'third' },
    { value: 'last', readOnly: true },
  ];
  const picked = [];

  for (const mod of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }, { shiftKey: true }]) {
    const ev = makeEvent('ArrowRight', mod);
    handleRadioGroupKeyDown(ev, {
      items,
      currentIndex: 1,
      columns: 1,
      onSelect: (item) => picked.push(item.value),
    });
    assert.equal(ev.prevented, false);
  }
  assert.deepEqual(picked, []);

  handleRadioGroupKeyDown(makeEvent('End'), {
    items,
    currentIndex: 1,
    columns: 1,
    onSelect: (item) => picked.push(item.value),
  });
  handleRadioGroupKeyDown(makeEvent('Home'), {
    items,
    currentIndex: 2,
    columns: 1,
    onSelect: (item) => picked.push(item.value),
  });
  assert.deepEqual(picked, ['third', 'second']);
});
