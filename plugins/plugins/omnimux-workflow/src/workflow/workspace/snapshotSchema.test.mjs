import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canvasNodeSchema, sha256HexSchema, safeRelPathSchema, workspaceSnapshotSchema } from './snapshotSchema.ts';

function wrapSnapshot(nodes) {
  return {
    schemaVersion: 3,
    id: 'ws_schema_test',
    name: 'Schema Test',
    version: 1,
    nodes,
    edges: [],
    metadata: {
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      nodeCount: nodes.length,
    },
  };
}

test('snapshotSchema mirrors relPath and relativePath, normalizes sha256 lowercase, and treats blanks as absent', () => {
  const upperDigest = 'B'.repeat(64);
  const lowerDigest = 'b'.repeat(64);

  const parsed = workspaceSnapshotSchema.parse(wrapSnapshot([
    {
      id: 'n1',
      type: 'material',
      position: { x: 0, y: 0 },
      data: {
        materialType: 'image',
        relPath: 'assets/imported/frame.png',
        sha256: upperDigest,
        mediaAssets: [
          {
            type: 'image',
            relativePath: 'assets/imported/frame.png',
            sha256: upperDigest,
          },
        ],
      },
    },
    {
      id: 'n2',
      type: 'material',
      position: { x: 10, y: 10 },
      data: {
        materialType: 'text',
        relativePath: '',
        relPath: '   ',
        sha256: null,
        realPath: '/tmp/legacy-doc.txt',
      },
    },
  ]));

  const n1 = parsed.nodes[0];
  assert.equal(n1.data.relativePath, 'assets/imported/frame.png');
  assert.equal(n1.data.relPath, 'assets/imported/frame.png');
  assert.equal(n1.data.sha256, lowerDigest);
  assert.equal(n1.data.mediaAssets[0].relativePath, 'assets/imported/frame.png');
  assert.equal(n1.data.mediaAssets[0].relPath, 'assets/imported/frame.png');
  assert.equal(n1.data.mediaAssets[0].sha256, lowerDigest);

  const n2 = parsed.nodes[1];
  assert.equal('relativePath' in n2.data, false);
  assert.equal('relPath' in n2.data, false);
  assert.equal('sha256' in n2.data, false);
  assert.equal(n2.data.realPath, '/tmp/legacy-doc.txt');

  assert.equal(sha256HexSchema.parse(upperDigest), lowerDigest);
  assert.equal(safeRelPathSchema.parse('assets\\sub\\a.png'), 'assets/sub/a.png');
});

test('snapshotSchema rejects traversal, absolute relPath/relativePath, mismatches, and malformed sha256', () => {
  for (const invalid of [
    { relativePath: '../escape.png' },
    { relPath: '..\\escape.png' },
    { relPath: '/abs/path.png' },
    { relativePath: 'C:\\clips\\a.mp4' },
    { relPath: 'assets/\0null.png' },
    { relativePath: 'assets/a.png', relPath: 'assets/b.png' },
    { sha256: 'abc123' },
    { sha256: 'g'.repeat(64) },
    { mediaAssets: [{ type: 'image', relPath: '../bad.png' }] },
    { mediaAssets: [{ type: 'image', sha256: 'bad' }] },
    { mediaAssets: [{ type: 'image', relativePath: 'a.png', relPath: 'b.png' }] },
  ]) {
    const res = canvasNodeSchema.safeParse({
      id: 'bad-node',
      type: 'material',
      position: { x: 0, y: 0 },
      data: invalid,
    });
    assert.equal(res.success, false, `expected rejection for ${JSON.stringify(invalid)}`);
  }
});
