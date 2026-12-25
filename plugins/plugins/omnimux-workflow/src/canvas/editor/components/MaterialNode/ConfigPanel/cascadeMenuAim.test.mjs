import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import React from 'react';
import { createRoot, dom, MaterialNode, ReactFlow, useCanvasStore } from './fixtures/clickablePanel.mjs';
import {
  AIM_BUFFER_Y,
  AIM_DWELL_MS,
  createCascadeAimController,
  isMovingTowardSubmenu,
  isPointInTriangle,
} from './cascadeMenuAim.ts';

const { document, MouseEvent, KeyboardEvent } = dom.window;
const { act, createElement, useMemo } = React;
const nodeTypes = { material: MaterialNode };
const menuSelector = '[role="menu"][aria-label="选择模型与渠道策略"]';

after(() => dom.window.close());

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
    cancel: (id) => {
      timers.delete(id);
    },
    advance: (ms) => {
      const target = time + ms;
      while (true) {
        let earliest = null;
        for (const [id, entry] of timers) {
          if (entry.at <= target && (!earliest || entry.at < earliest.at)) {
            earliest = { id, ...entry };
          }
        }
        if (!earliest) break;
        time = earliest.at;
        timers.delete(earliest.id);
        earliest.fn();
      }
      time = target;
    },
    pendingCount: () => timers.size,
  };
}

test('property: isPointInTriangle covers interior, edges, both windings, and degenerate lines', () => {
  const a = { x: 10, y: 10 };
  const b = { x: 100, y: 0 };
  const c = { x: 100, y: 200 };
  assert.equal(isPointInTriangle({ x: 60, y: 60 }, a, b, c), true);
  assert.equal(isPointInTriangle({ x: 60, y: 60 }, a, c, b), true);
  assert.equal(isPointInTriangle({ x: 10, y: 10 }, a, b, c), true);
  assert.equal(isPointInTriangle({ x: 100, y: 100 }, a, b, c), true);
  assert.equal(isPointInTriangle({ x: 105, y: 100 }, a, b, c), false);
  assert.equal(isPointInTriangle({ x: 50, y: -10 }, a, b, c), false);
  assert.equal(isPointInTriangle({ x: 50, y: 10 }, { x: 0, y: 10 }, { x: 100, y: 10 }, { x: 50, y: 10 }), true);
  assert.equal(isPointInTriangle({ x: 50, y: 11 }, { x: 0, y: 10 }, { x: 100, y: 10 }, { x: 50, y: 10 }), false);
  // Degenerate triangle where a === b must still test collinearity against c.
  assert.equal(isPointInTriangle({ x: 25, y: 25 }, { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 50, y: 50 }), true);
  assert.equal(isPointInTriangle({ x: 25, y: 10 }, { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 50, y: 50 }), false);
});

test('property: diagonal trajectories toward varied child column geometries defer sibling switches', () => {
  const widths = [140, 176, 220];
  const heights = [160, 280, 400];
  let checked = 0;

  for (const colWidth of widths) {
    for (const colHeight of heights) {
      const targetRect = { left: colWidth, top: 0, right: colWidth + 236, bottom: colHeight };
      const startPositions = [
        { x: colWidth * 0.25, y: colHeight * 0.15 },
        { x: colWidth * 0.45, y: colHeight * 0.5 },
        { x: colWidth * 0.3, y: colHeight * 0.85 },
      ];
      const aimTargets = [
        { x: targetRect.left + 8, y: targetRect.top + 8 },
        { x: targetRect.left + 8, y: targetRect.bottom * 0.5 },
        { x: targetRect.left + 8, y: targetRect.bottom - 8 },
      ];

      for (const start of startPositions) {
        for (const end of aimTargets) {
          const clock = createFakeClock();
          const controller = createCascadeAimController({
            now: clock.now,
            schedule: clock.schedule,
            cancel: clock.cancel,
          });
          const committed = [];
          controller.recordPointer(start.x, start.y);

          for (let step = 1; step <= 8; step += 1) {
            const t = step / 8;
            const px = start.x + (end.x - start.x) * t;
            const py = start.y + (end.y - start.y) * t;
            if (px >= targetRect.left) break;
            clock.advance(16);
            controller.recordPointer(px, py);
            const result = controller.requestHover('brand', `sibling-${step}`, targetRect, () => {
              committed.push(`sibling-${step}`);
            });
            assert.equal(result, 'deferred', `Diagonal step ${step} (${colWidth}x${colHeight}) must defer sibling switch`);
            assert.deepEqual(committed, []);
          }

          // Entering the child column cancels the pending sibling switch.
          controller.cancel('brand');
          clock.advance(AIM_DWELL_MS * 2);
          assert.deepEqual(committed, [], 'Arriving in child column must never fire stale sibling switch');
          checked += 1;
        }
      }
    }
  }
  assert.equal(checked, 81);
});

test('property: vertical browsing and leftward moves commit immediately at 0ms', () => {
  const targetRect = { left: 176, top: 0, right: 412, bottom: 320 };
  const clock = createFakeClock();
  const controller = createCascadeAimController({
    now: clock.now,
    schedule: clock.schedule,
    cancel: clock.cancel,
  });
  const committed = [];
  controller.recordPointer(80, 120);
  // Pure vertical down/up movement.
  controller.recordPointer(80, 155);
  assert.equal(controller.requestHover('brand', 'down', targetRect, () => committed.push('down')), 'committed');
  controller.recordPointer(80, 90);
  assert.equal(controller.requestHover('brand', 'up', targetRect, () => committed.push('up')), 'committed');
  // Slight leftward movement.
  controller.recordPointer(72, 110);
  assert.equal(controller.requestHover('brand', 'left', targetRect, () => committed.push('left')), 'committed');
  assert.deepEqual(committed, ['down', 'up', 'left']);
  assert.equal(clock.pendingCount(), 0);
  assert.equal(isMovingTowardSubmenu({ x: 80, y: 120 }, { x: 80, y: 155 }, targetRect, AIM_BUFFER_Y), false);
});

test('dwell timeout commits if pointer stalls on a sibling row inside the triangle', () => {
  const targetRect = { left: 176, top: 0, right: 412, bottom: 320 };
  const clock = createFakeClock();
  const controller = createCascadeAimController({
    now: clock.now,
    schedule: clock.schedule,
    cancel: clock.cancel,
  });
  const committed = [];
  controller.recordPointer(40, 180);
  clock.advance(20);
  controller.recordPointer(110, 140);
  assert.equal(controller.requestHover('brand', 'midjourney', targetRect, () => committed.push('midjourney')), 'deferred');
  clock.advance(AIM_DWELL_MS - 1);
  assert.deepEqual(committed, []);
  clock.advance(1);
  assert.deepEqual(committed, ['midjourney']);
});

test('trackpad stair-step diagonal path preserves initial anchor without premature commit', () => {
  const targetRect = { left: 176, top: 0, right: 412, bottom: 320 };
  const clock = createFakeClock();
  const controller = createCascadeAimController({
    now: clock.now,
    schedule: clock.schedule,
    cancel: clock.cancel,
  });
  const committed = [];
  const path = [
    { x: 40, y: 210 },
    { x: 64, y: 196 },
    { x: 64, y: 195 }, // 1px vertical trackpad stair-step tick
    { x: 88, y: 180 },
    { x: 88, y: 179 }, // 1px vertical trackpad stair-step tick
    { x: 118, y: 162 },
    { x: 146, y: 144 },
  ];
  controller.recordPointer(path[0].x, path[0].y);
  for (let i = 1; i < path.length; i += 1) {
    clock.advance(12);
    controller.recordPointer(path[i].x, path[i].y);
    const result = controller.requestHover('brand', `row-${i}`, targetRect, () => committed.push(`row-${i}`));
    assert.equal(result, 'deferred', `Stair-step sample ${i} (${path[i].x},${path[i].y}) must stay deferred`);
    assert.deepEqual(committed, []);
  }
  controller.cancel('brand');
  clock.advance(AIM_DWELL_MS * 2);
  assert.deepEqual(committed, []);
});

test('sustained vertical browsing immediately commits even right after horizontal entry', () => {
  const targetRect = { left: 176, top: 0, right: 412, bottom: 320 };
  const clock = createFakeClock();
  const controller = createCascadeAimController({
    now: clock.now,
    schedule: clock.schedule,
    cancel: clock.cancel,
  });
  const committed = [];
  // Horizontal entry into the brand column
  controller.recordPointer(30, 150);
  clock.advance(20);
  controller.recordPointer(110, 150);
  // Sustained vertical browsing down sibling rows
  clock.advance(80);
  controller.recordPointer(110, 185);
  const r1 = controller.requestHover('brand', 'b1', targetRect, () => committed.push('b1'));
  clock.advance(40);
  controller.recordPointer(110, 210);
  const r2 = controller.requestHover('brand', 'b2', targetRect, () => committed.push('b2'));
  clock.advance(40);
  controller.recordPointer(110, 235);
  const r3 = controller.requestHover('brand', 'b3', targetRect, () => committed.push('b3'));
  assert.deepEqual([r1, r2, r3], ['committed', 'committed', 'committed']);
  assert.deepEqual(committed, ['b1', 'b2', 'b3']);
  assert.equal(clock.pendingCount(), 0);
});

function Canvas({ catalog }) {
  const nodes = useCanvasStore((state) => state.nodes);
  const edges = useCanvasStore((state) => state.edges);
  const onNodesChange = useCanvasStore((state) => state.onNodesChange);
  const flowNodes = useMemo(() => nodes.map((node) => ({ ...node, data: { ...node.data, __catalog: catalog } })), [nodes, catalog]);
  return createElement(ReactFlow, { nodes: flowNodes, edges, nodeTypes, onNodesChange, width: 1024, height: 720 });
}

function makeImageModel(id, family, channelGroups) {
  return {
    id,
    label: id,
    family,
    selectable: true,
    channelGroups,
    operations: [
      { id: 'text_to_image', listed: true, output: { type: 'image' }, inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', min: 1, max: 1 }] },
    ],
  };
}

async function mountCascade(t) {
  const models = [
    makeImageModel('gpt-image-2', 'openai', [{ id: 'std', label: '标准线路', enabled: true, default: true }]),
    makeImageModel('mj-v7', 'midjourney', [{ id: 'fast', label: 'Fast', enabled: true, default: true }]),
    makeImageModel('muse-image', 'muse', [{ id: 'std', label: '标准线路', enabled: true, default: true }]),
    makeImageModel('imagen-4', 'google', [{ id: 'std', label: '标准线路', enabled: true, default: true }, { id: 'pro', label: '高速线路', enabled: true }]),
  ];
  const catalog = { source: 'omnimux', models, image: models, video: [] };
  useCanvasStore.setState({
    nodes: [{
      id: 'n-img',
      type: 'material',
      selected: true,
      position: { x: 260, y: 100 },
      width: 240,
      height: 160,
      data: {
        materialType: 'image',
        nodeKind: 'generate',
        selectedTool: 'text-to-image',
        status: 'ready',
        label: 'Image Draft',
        prompt: 'Test apple hig menu',
        params: { model: 'imagen-4', operation: 'text_to_image', routing: { strategy: 'auto', allowedGroups: ['std'] } },
      },
    }],
    edges: [],
    catalogRuntime: catalog,
    past: [],
    future: [],
    selectedElement: { type: 'node', id: 'n-img' },
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  t.after(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () => root.render(createElement(Canvas, { catalog })));
  await act(async () => document.querySelector('[data-testid="wf-model-cascade-trigger"]').click());
  const menu = document.querySelector(menuSelector);
  assert.ok(menu, 'Cascade menu must open');
  return menu;
}

test('ModelCascadeMenu DOM: single active branch highlight, no neon green, edge overshoot preserves preview, keyboard navigation works', async (t) => {
  const menu = await mountCascade(t);
  const brandCol = menu.querySelector('.wf-loomi-col--brand[role="group"]');
  const modelCol = menu.querySelector('.wf-loomi-col--model[role="group"]');
  assert.ok(brandCol && modelCol);

  // Mock predictable bounding boxes for safe-triangle testing in JSDOM.
  modelCol.getBoundingClientRect = () => ({ left: 176, top: 0, right: 412, bottom: 300, width: 236, height: 300, x: 176, y: 0, toJSON: () => ({}) });

  const museBrand = menu.querySelector('[data-testid="wf-cascade-brand-muse"]');
  const googleBrand = menu.querySelector('[data-testid="wf-cascade-brand-google"]');
  const midjourneyBrand = menu.querySelector('[data-testid="wf-cascade-brand-midjourney"]');
  assert.ok(museBrand && googleBrand && midjourneyBrand);

  // Hover Muse vertically (no prior rightward move) -> switches immediately.
  await act(async () => {
    menu.dispatchEvent(new MouseEvent('mousemove', { clientX: 60, clientY: 160, bubbles: true }));
    menu.dispatchEvent(new MouseEvent('mousemove', { clientX: 60, clientY: 110, bubbles: true }));
    museBrand.dispatchEvent(new MouseEvent('mouseover', { clientX: 60, clientY: 110, bubbles: true }));
  });
  assert.equal(museBrand.classList.contains('is-branch-active'), true);
  assert.equal(googleBrand.classList.contains('is-branch-active'), false);
  assert.equal(googleBrand.classList.contains('is-selected'), true);
  assert.deepEqual(
    Array.from(modelCol.querySelectorAll('[data-testid^="wf-cascade-model-"]')).map((el) => el.getAttribute('data-testid')),
    ['wf-cascade-model-muse-image'],
  );

  // Diagonal sweep from Muse toward Model column passing over Midjourney must keep Muse models visible.
  await act(async () => {
    menu.dispatchEvent(new MouseEvent('mousemove', { clientX: 110, clientY: 96, bubbles: true }));
    midjourneyBrand.dispatchEvent(new MouseEvent('mouseover', { clientX: 110, clientY: 96, bubbles: true }));
  });
  assert.deepEqual(
    Array.from(modelCol.querySelectorAll('[data-testid^="wf-cascade-model-"]')).map((el) => el.getAttribute('data-testid')),
    ['wf-cascade-model-muse-image'],
  );

  // Leaving menu edge slightly cancels pending switch without snapping back to Google.
  await act(async () => {
    menu.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
  });
  assert.equal(museBrand.classList.contains('is-branch-active'), true);
  assert.deepEqual(
    Array.from(modelCol.querySelectorAll('[data-testid^="wf-cascade-model-"]')).map((el) => el.getAttribute('data-testid')),
    ['wf-cascade-model-muse-image'],
  );

  // Keyboard navigation: ArrowDown from Muse moves to Google, ArrowRight enters models, ArrowLeft returns to brand.
  museBrand.focus();
  await act(async () => {
    museBrand.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  });
  assert.equal(document.activeElement, googleBrand);
  assert.equal(googleBrand.classList.contains('is-branch-active'), true);
  await act(async () => {
    googleBrand.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  });
  assert.equal(document.activeElement?.getAttribute('data-testid'), 'wf-cascade-model-imagen-4');
  await act(async () => {
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
  });
  assert.equal(document.activeElement, googleBrand);

  // Verify no hardcoded neon green checkmark remains in source.
  const cascadeSrc = readFileSync(new URL('./ModelCascadeMenu.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(cascadeSrc, /rgb\(0,\s*230,\s*118\)/);
  assert.match(cascadeSrc, /ChevronRight/);
});
