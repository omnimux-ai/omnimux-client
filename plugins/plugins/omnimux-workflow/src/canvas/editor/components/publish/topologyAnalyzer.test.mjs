import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeWorkflowHash } from './topologyAnalyzer.ts';

test('T01.5: Computes deterministic workflowHash for graph topology', () => {
  const nodes = [
    { id: 'b', type: 'material', data: { selectedTool: 'video-generation' } },
    { id: 'a', type: 'material', data: { selectedTool: 'text-editor' } },
  ];
  const edges = [{ id: 'e1', source: 'a', target: 'b' }];

  const hash1 = computeWorkflowHash(nodes, edges);

  // Permute order of nodes
  const permutedNodes = [nodes[1], nodes[0]];
  const hash2 = computeWorkflowHash(permutedNodes, edges);

  assert.equal(hash1, hash2, 'Hash must be invariant to node input ordering');
  assert.equal(hash1, '3e48aae1b764bd40a41e1010ae94f18ea22bb2f69cccf9e5a42561193efffd38');

  // Changing edge modifies hash
  const differentEdges = [{ id: 'e2', source: 'b', target: 'a' }];
  const hash3 = computeWorkflowHash(nodes, differentEdges);
  assert.notEqual(hash1, hash3, 'Different topology must yield different hash');
});
