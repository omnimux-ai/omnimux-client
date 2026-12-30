import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeGridSliceRects,
  normalizeGridDimensions,
  planGridSplitDownstream,
} from './gridSplitPlanner.ts';

test('normalizeGridDimensions rejects 1x1 and non-finite inputs, accepts 1x2/2x1, and clamps to 1..5', () => {
  assert.equal(normalizeGridDimensions(1, 1), null);
  assert.equal(normalizeGridDimensions(0, 1), null);
  assert.equal(normalizeGridDimensions(Number.NaN, 2), null);
  assert.equal(normalizeGridDimensions(2, Number.POSITIVE_INFINITY), null);
  assert.deepEqual(normalizeGridDimensions(1, 2), { rows: 1, cols: 2 });
  assert.deepEqual(normalizeGridDimensions(2, 1), { rows: 2, cols: 1 });
  assert.deepEqual(normalizeGridDimensions(2, 3), { rows: 2, cols: 3 });
  assert.deepEqual(normalizeGridDimensions(9, 7), { rows: 5, cols: 5 });
});

test('computeGridSliceRects rejects images smaller than requested grid', () => {
  assert.throws(() => computeGridSliceRects(2, 100, 2, 3), /too small/);
  assert.throws(() => computeGridSliceRects(100, 1, 2, 2), /too small/);
});

test('computeGridSliceRects covers odd dimensions losslessly with zero gaps or overlap', () => {
  for (const [w, h] of [[1254, 1254], [1001, 777], [600, 901]]) {
    for (const [r, c] of [[2, 2], [3, 3], [5, 5], [2, 3], [3, 5]]) {
      const rects = computeGridSliceRects(w, h, r, c);
      assert.equal(rects.length, r * c);
      const area = rects.reduce((acc, item) => acc + item.width * item.height, 0);
      assert.equal(area, w * h, `${w}x${h} split ${r}x${c} area mismatch`);
      for (let row = 0; row < r; row += 1) {
        const rowRects = rects.filter((x) => x.row === row).sort((a, b) => a.col - b.col);
        assert.equal(rowRects[0].x, 0);
        assert.equal(rowRects.at(-1).x + rowRects.at(-1).width, w);
        for (let i = 1; i < rowRects.length; i += 1) {
          assert.equal(rowRects[i].x, rowRects[i - 1].x + rowRects[i - 1].width);
        }
      }
      for (let col = 0; col < c; col += 1) {
        const colRects = rects.filter((x) => x.col === col).sort((a, b) => a.row - b.row);
        assert.equal(colRects[0].y, 0);
        assert.equal(colRects.at(-1).y + colRects.at(-1).height, h);
        for (let i = 1; i < colRects.length; i += 1) {
          assert.equal(colRects[i].y, colRects[i - 1].y + colRects[i - 1].height);
        }
      }
    }
  }
});

test('planGridSplitDownstream arranges non-overlapping matrix and avoids existing siblings', () => {
  const plan = planGridSplitDownstream({
    sourceNodeId: 'src',
    sourcePosition: { x: 0, y: 0 },
    sourceNodeWidth: 350,
    baseLabel: 'Poster',
    imageWidth: 900,
    imageHeight: 600,
    rows: 2,
    cols: 3,
    currentNodes: [
      { id: 'src', position: { x: 0, y: 0 }, data: { nodeWidth: 350, nodeHeight: 240 } },
      { id: 'occ', position: { x: 470, y: 0 }, data: { nodeWidth: 300, nodeHeight: 240 } },
    ],
    createNodeId: (r, c) => `t_${r}_${c}`,
  });
  assert.equal(plan.addNodes.length, 6);
  assert.equal(plan.addEdges.length, 6);
  assert.ok(plan.addNodes.every((n) => n.position.y > 240), 'matrix shifts below occupied sibling');
  assert.equal(plan.tileWidth, 250);
  for (let i = 0; i < plan.addNodes.length; i += 1) {
    for (let j = i + 1; j < plan.addNodes.length; j += 1) {
      const a = plan.addNodes[i];
      const b = plan.addNodes[j];
      const aw = Number(a.data.nodeWidth);
      const ah = Number(a.data.nodeHeight);
      const bw = Number(b.data.nodeWidth);
      const bh = Number(b.data.nodeHeight);
      const separatedX = a.position.x + aw <= b.position.x || b.position.x + bw <= a.position.x;
      const separatedY = a.position.y + ah <= b.position.y || b.position.y + bh <= a.position.y;
      assert.ok(separatedX || separatedY, `tiles ${a.id} and ${b.id} overlap`);
    }
  }
});

test('planGridSplitDownstream scopes collisions to parentGroupId and reads node.width/height fallback', () => {
  const plan = planGridSplitDownstream({
    sourceNodeId: 'src',
    sourcePosition: { x: 0, y: 0 },
    sourceNodeWidth: 350,
    parentGroupId: 'grp_1',
    baseLabel: 'GroupTile',
    imageWidth: 800,
    imageHeight: 800,
    rows: 2,
    cols: 2,
    currentNodes: [
      { id: 'src', parentId: 'grp_1', position: { x: 0, y: 0 }, data: { nodeWidth: 350 } },
      { id: 'other_group_node', parentId: 'grp_2', position: { x: 470, y: 0 }, width: 300, height: 300 },
    ],
    createNodeId: (r, c) => `g_${r}_${c}`,
  });
  assert.equal(plan.tileWidth, 280);
  assert.equal(plan.addNodes[0].position.y, 0, 'unrelated group node must not shift placement');
  assert.ok(plan.addNodes.every((n) => n.parentId === 'grp_1'));
});

test('planGridSplitDownstream filters selectedIndices and returns empty plan when none selected', () => {
  const empty = planGridSplitDownstream({
    sourceNodeId: 'src',
    sourcePosition: { x: 0, y: 0 },
    sourceNodeWidth: 350,
    baseLabel: 'Grid',
    imageWidth: 800,
    imageHeight: 800,
    rows: 2,
    cols: 2,
    selectedIndices: [],
    currentNodes: [],
  });
  assert.equal(empty.tiles.length, 0);
  assert.equal(empty.addNodes.length, 0);
  assert.equal(empty.addEdges.length, 0);

  const subset = planGridSplitDownstream({
    sourceNodeId: 'src',
    sourcePosition: { x: 0, y: 0 },
    sourceNodeWidth: 350,
    baseLabel: 'Grid',
    imageWidth: 800,
    imageHeight: 800,
    rows: 2,
    cols: 2,
    selectedIndices: [3, 1, 1, 99],
    currentNodes: [],
    createNodeId: (r, c) => `sub_${r}_${c}`,
  });
  assert.deepEqual(subset.tiles.map((t) => t.index), [1, 3]);
  assert.equal(subset.addNodes.length, 2);
  assert.equal(subset.addEdges.length, 2);
  assert.equal(subset.addNodes[0].position.x, subset.addNodes[1].position.x);
  assert.ok(subset.addNodes[1].position.y > subset.addNodes[0].position.y);
});

test('planGridSplitDownstream wraps selected tiles in a parent group node before children when createGroup is true', () => {
  const grouped = planGridSplitDownstream({
    sourceNodeId: 'src',
    sourcePosition: { x: 0, y: 0 },
    sourceNodeWidth: 350,
    baseLabel: 'Board',
    groupTitle: '分镜组',
    createGroup: true,
    selectedIndices: [0, 1, 2],
    imageWidth: 900,
    imageHeight: 900,
    rows: 2,
    cols: 2,
    currentNodes: [],
    createNodeId: (r, c) => `g_${r}_${c}`,
    createGroupId: () => 'grp_storyboard_1',
  });
  assert.equal(grouped.groupId, 'grp_storyboard_1');
  assert.equal(grouped.addNodes.length, 4);
  const groupNode = grouped.addNodes[0];
  assert.equal(groupNode.type, 'group');
  assert.equal(groupNode.id, 'grp_storyboard_1');
  assert.equal(groupNode.data.title, '分镜组');
  assert.deepEqual(groupNode.data.nodeIds, ['g_0_0', 'g_0_1', 'g_1_0']);
  assert.equal(groupNode.position.y, -60, 'groupY shifts up by 28px headerOffset + 32px padding');
  assert.equal(grouped.addNodes[1].position.y, 60, 'top-row child leaves 60px (32px pad + 28px header)');
  for (const child of grouped.addNodes.slice(1)) {
    assert.equal(child.parentId, 'grp_storyboard_1');
    assert.equal(child.extent, 'parent');
    assert.ok(child.position.x >= 0 && child.position.y >= 0);
  }
});
