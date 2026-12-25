import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AIM_DWELL_MS,
  createCascadeAimController,
  isMovingTowardSubmenu,
} from './cascadeMenuAim.js';

function createFakeClock() {
  let time = 1000;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => time,
    schedule: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { fn, at: time + ms });
      return id;
    },
    cancel: (id) => timers.delete(id),
    advance: (ms) => {
      const target = time + ms;
      while (true) {
        let earliest = null;
        for (const [id, entry] of timers) {
          if (entry.at <= target && (!earliest || entry.at < earliest.at)) earliest = { id, ...entry };
        }
        if (!earliest) break;
        time = earliest.at;
        timers.delete(earliest.id);
        earliest.fn();
      }
      time = target;
    },
  };
}

test('omnimux-viewer safe triangle protects diagonal brand-to-model travel', () => {
  const targetRect = { left: 180, top: 0, right: 430, bottom: 340 };
  const clock = createFakeClock();
  const controller = createCascadeAimController({
    now: clock.now,
    schedule: clock.schedule,
    cancel: clock.cancel,
  });
  const switched = [];

  controller.recordPointer(60, 220);
  clock.advance(16);
  controller.recordPointer(110, 175);
  assert.equal(isMovingTowardSubmenu({ x: 60, y: 220 }, { x: 110, y: 175 }, targetRect), true);
  assert.equal(controller.requestHover('brand', 'other', targetRect, () => switched.push('other')), 'deferred');
  // Crossing into model column cancels pending switch.
  controller.cancel('brand');
  clock.advance(AIM_DWELL_MS * 2);
  assert.deepEqual(switched, []);
});

test('omnimux-viewer safe triangle commits vertical browsing immediately', () => {
  const targetRect = { left: 180, top: 0, right: 430, bottom: 340 };
  const clock = createFakeClock();
  const controller = createCascadeAimController({
    now: clock.now,
    schedule: clock.schedule,
    cancel: clock.cancel,
  });
  const switched = [];

  controller.recordPointer(70, 120);
  clock.advance(16);
  controller.recordPointer(70, 160);
  assert.equal(controller.requestHover('brand', 'next', targetRect, () => switched.push('next')), 'committed');
  assert.deepEqual(switched, ['next']);
});

test('omnimux-viewer safe triangle preserves anchor across trackpad stair-step ticks', () => {
  const targetRect = { left: 180, top: 0, right: 430, bottom: 340 };
  const clock = createFakeClock();
  const controller = createCascadeAimController({
    now: clock.now,
    schedule: clock.schedule,
    cancel: clock.cancel,
  });
  const switched = [];
  const path = [
    { x: 50, y: 210 },
    { x: 76, y: 194 },
    { x: 76, y: 193 },
    { x: 108, y: 174 },
    { x: 142, y: 152 },
  ];
  controller.recordPointer(path[0].x, path[0].y);
  for (let i = 1; i < path.length; i += 1) {
    clock.advance(12);
    controller.recordPointer(path[i].x, path[i].y);
    assert.equal(controller.requestHover('brand', `b-${i}`, targetRect, () => switched.push(`b-${i}`)), 'deferred');
  }
  assert.deepEqual(switched, []);
});

test('omnimux-viewer safe triangle commits sustained vertical browsing after horizontal entry', () => {
  const targetRect = { left: 180, top: 0, right: 430, bottom: 340 };
  const clock = createFakeClock();
  const controller = createCascadeAimController({
    now: clock.now,
    schedule: clock.schedule,
    cancel: clock.cancel,
  });
  const switched = [];
  controller.recordPointer(30, 150);
  clock.advance(20);
  controller.recordPointer(110, 150);
  clock.advance(80);
  controller.recordPointer(110, 185);
  const r1 = controller.requestHover('brand', 'b1', targetRect, () => switched.push('b1'));
  clock.advance(40);
  controller.recordPointer(110, 210);
  const r2 = controller.requestHover('brand', 'b2', targetRect, () => switched.push('b2'));
  assert.deepEqual([r1, r2], ['committed', 'committed']);
  assert.deepEqual(switched, ['b1', 'b2']);
});
