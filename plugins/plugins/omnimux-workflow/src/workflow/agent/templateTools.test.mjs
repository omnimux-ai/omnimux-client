import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkspaceStore } from '../workspace/WorkspaceStore.ts';
import { TemplateStore } from '../templates/TemplateStore.ts';
import { createWorkflowTemplatesTool } from './templateTools.ts';

const FORBIDDEN_SCHEMA_KEYS = new Set([
  'minimum',
  'maximum',
  'minLength',
  'maxLength',
  'pattern',
  'format',
  'minItems',
  'maxItems',
  'uniqueItems',
  'anyOf',
  'allOf',
  'not',
  'nullable',
  '$ref',
  '$defs',
]);

function collectSchemaKeys(node, out = new Set()) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) collectSchemaKeys(item, out);
    return out;
  }
  for (const [k, v] of Object.entries(node)) {
    out.add(k);
    collectSchemaKeys(v, out);
  }
  return out;
}

function makeDeps() {
  const dir = mkdtempSync(join(tmpdir(), 'omx-wf-templates-tool-'));
  const store = createWorkspaceStore({ workspacesDir: join(dir, 'workspaces') });
  const templates = new TemplateStore({ templatesDir: join(dir, 'templates') });
  const tool = createWorkflowTemplatesTool({
    store,
    templates,
    executionManager: {},
    mediaDir: join(dir, 'media'),
    getCatalog: () => null,
  });
  return {
    dir,
    store,
    templates,
    tool,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test('workflow_templates tool schema stays compact and avoids forbidden DSH keywords', () => {
  const { tool, cleanup } = makeDeps();
  try {
    const serialized = JSON.stringify({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    });
    assert.ok(serialized.length <= 1250, `expected <= 1250 chars, got ${serialized.length}`);
    for (const key of collectSchemaKeys(tool.parameters)) {
      assert.equal(FORBIDDEN_SCHEMA_KEYS.has(key), false, `forbidden schema key: ${key}`);
    }
  } finally {
    cleanup();
  }
});

test('workflow_templates covers list, get, instantiate, save, and delete lifecycle safely', async () => {
  const { dir, store, templates, tool, cleanup } = makeDeps();
  try {
    // 1. list built-ins (10)
    const listAll = await tool.execute({ action: 'list' });
    assert.equal(listAll.ok, true);
    assert.equal(listAll.total, 10);
    assert.equal(listAll.items.length, 10);

    // Chinese query ranks matching preset first
    const listZh = await tool.execute({ action: 'list', query: '商品生视频' });
    assert.equal(listZh.ok, true);
    assert.ok(listZh.total >= 1);
    assert.equal(listZh.items[0].id, 'app-builtin-product-video');

    // Zero-hit returns facets
    const listEmpty = await tool.execute({ action: 'list', query: 'zzzz-unmatchable-99999' });
    assert.equal(listEmpty.ok, true);
    assert.equal(listEmpty.total, 0);
    assert.deepEqual(listEmpty.facets.sources, [
      { id: 'builtin', count: 10 },
      { id: 'user', count: 0 },
    ]);

    // Invalid limit rejected
    const badLimit = await tool.execute({ action: 'list', limit: 99 });
    assert.equal(badLimit.error, 'invalid-limit');

    // 2. get built-in and reject traversal
    const got = await tool.execute({ action: 'get', template_id: 'app-builtin-product-video' });
    assert.equal(got.ok, true);
    assert.equal(got.template.source, 'builtin');
    assert.equal(got.template.nodes.length, 4);

    const badGet = await tool.execute({ action: 'get', template_id: '../secret' });
    assert.equal(badGet.error, 'invalid-template-id');

    const missingGet = await tool.execute({ action: 'get', template_id: 'missing-tpl' });
    assert.equal(missingGet.error, 'template-not-found');

    // 3. instantiate onto empty canvas
    const emptyWs = store.create('空画布');
    const inst1 = await tool.execute({
      action: 'instantiate',
      template_id: 'app-builtin-product-video',
      workspace_id: emptyWs.id,
    });
    assert.equal(inst1.ok, true);
    assert.equal(inst1.addedNodeIds.length, 4);
    assert.equal(inst1.addedEdgeIds.length, 2);
    assert.equal(inst1.slotNodes.length, 3);

    const snap1 = store.get(emptyWs.id);
    assert.equal(snap1.nodes.length, 4);
    assert.equal(snap1.edges.length, 2);
    const genNode1 = snap1.nodes.find((n) => n.data?.nodeKind === 'generate');
    assert.ok(genNode1);
    const nodeIdSet1 = new Set(snap1.nodes.map((n) => n.id));
    for (const boundId of Object.values(genNode1.data.upstreamBindings)) {
      assert.ok(nodeIdSet1.has(boundId), `upstreamBinding ${boundId} must point to remapped node id`);
    }

    // 4. instantiate onto non-empty canvas offsets right and avoids id collisions
    const inst2 = await tool.execute({
      action: 'instantiate',
      template_id: 'app-builtin-video-to-prompt',
      workspace_id: emptyWs.id,
    });
    assert.equal(inst2.ok, true);
    assert.equal(inst2.addedNodeIds.length, 2);
    const snap2 = store.get(emptyWs.id);
    assert.equal(snap2.nodes.length, 6);
    const maxOldX = Math.max(...snap1.nodes.map((n) => n.position.x));
    const addedSet = new Set(inst2.addedNodeIds);
    const minNewX = Math.min(...snap2.nodes.filter((n) => addedSet.has(n.id)).map((n) => n.position.x));
    assert.ok(minNewX >= maxOldX + 300, `expected auto offset right of existing nodes (${minNewX} vs ${maxOldX})`);

    // 5. instantiate with create_workspace: true
    const inst3 = await tool.execute({
      action: 'instantiate',
      template_id: 'app-creatify-app-demo',
      create_workspace: true,
      workspace_name: '新建模板画布',
    });
    assert.equal(inst3.ok, true);
    assert.notEqual(inst3.workspaceId, emptyWs.id);
    assert.equal(store.get(inst3.workspaceId).name, '新建模板画布');
    assert.equal(store.get(inst3.workspaceId).nodes.length, 3);

    // 6. save subset and reject < 2 nodes
    const tooFew = await tool.execute({
      action: 'save',
      workspace_id: emptyWs.id,
      name: '单节点',
      node_ids: [snap2.nodes[0].id],
    });
    assert.equal(tooFew.error, 'invalid-template');

    const saved = await tool.execute({
      action: 'save',
      workspace_id: inst3.workspaceId,
      name: '我的实机演示模板',
      description: '可复用三节点',
      tags: ['demo', 'reuse'],
    });
    assert.equal(saved.ok, true);
    assert.equal(saved.template.source, 'user');
    assert.ok(templates.get(saved.template.id));

    const listUser = await tool.execute({ action: 'list', source: 'user' });
    assert.equal(listUser.total, 1);
    assert.equal(listUser.items[0].id, saved.template.id);

    // 7. delete rejects builtin and missing confirm, succeeds with confirm: true
    const delBuiltin = await tool.execute({
      action: 'delete',
      template_id: 'app-builtin-product-video',
      confirm: true,
    });
    assert.equal(delBuiltin.error, 'cannot-delete-builtin');

    const delNoConfirm = await tool.execute({
      action: 'delete',
      template_id: saved.template.id,
    });
    assert.equal(delNoConfirm.error, 'confirmation-required');
    assert.ok(templates.get(saved.template.id));

    const delOk = await tool.execute({
      action: 'delete',
      template_id: saved.template.id,
      confirm: true,
    });
    assert.equal(delOk.ok, true);
    assert.equal(templates.get(saved.template.id), null);

    // 8. create_workspace rejects overlong workspace_name without throwing
    const longNameOut = await tool.execute({
      action: 'instantiate',
      template_id: 'app-builtin-product-video',
      create_workspace: true,
      workspace_name: 'a'.repeat(201),
    });
    assert.equal(longNameOut.error, 'invalid-args');

    // 9. save subset strips upstreamBindings targeting excluded nodes
    const subsetSource = store.get(emptyWs.id);
    const genNode = subsetSource.nodes.find((n) => n.data?.nodeKind === 'generate');
    const keptOther = subsetSource.nodes.find((n) => n.id !== genNode.id && !Object.values(genNode.data.upstreamBindings).includes(n.id));
    assert.ok(genNode && keptOther);
    const subsetSaved = await tool.execute({
      action: 'save',
      workspace_id: emptyWs.id,
      name: '裁剪子图绑定校验',
      node_ids: [genNode.id, keptOther.id],
    });
    assert.equal(subsetSaved.ok, true);
    const savedGen = templates.get(subsetSaved.template.id).nodes.find((n) => n.id === genNode.id);
    assert.equal(savedGen.data.upstreamBindings, undefined);

    // 10. create_workspace rolls back orphan workspace & skips project bind when mutation fails
    const badTpl = templates.save({
      name: '自环异常模板',
      nodes: [
        { id: 'x1', type: 'material', position: { x: 0, y: 0 }, data: { materialType: 'text', nodeKind: 'import' } },
        { id: 'x2', type: 'material', position: { x: 200, y: 0 }, data: { materialType: 'text', nodeKind: 'import' } },
      ],
      edges: [
        { id: 'e_self', source: 'x1', target: 'x1' },
      ],
    });
    let bindCalled = 0;
    const rollbackTool = createWorkflowTemplatesTool({
      store,
      templates,
      executionManager: {},
      mediaDir: join(dir, 'media'),
      bindWorkspaceProject: async () => { bindCalled += 1; },
      getCatalog: () => null,
    });
    const beforeCount = store.list().length;
    const rollbackOut = await rollbackTool.execute({
      action: 'instantiate',
      template_id: badTpl.id,
      create_workspace: true,
      workspace_name: '应回滚画布',
    });
    assert.ok(rollbackOut.error);
    assert.equal(store.list().length, beforeCount, 'failed instantiate must remove orphan workspace');
    assert.equal(bindCalled, 0, 'failed instantiate must not bind orphan workspace to project');
  } finally {
    cleanup();
  }
});
