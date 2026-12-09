import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAppExecutionRoutes } from './appRoutes.ts';

test('POST /api/apps/executions starts the headless group execution for explicit snapshot manifest', async () => {
  let called = null;
  const routes = createAppExecutionRoutes({
    headlessSeam: {
      executeHeadless: async (params) => {
        called = params;
        return { executionId: 'exec-1', jobId: 'exec-1', status: 'RUNNING' };
      },
    },
  });
  const result = await routes.tryHandle('POST', '/omnimux-workflow/api/apps/executions', {
    body: {
      manifest: {
        appId: 'app-1',
        workflowBinding: {
          workspaceId: 'ws-1',
          snapshot: {
            nodes: [{ id: 'a', type: 'material', data: { materialType: 'text', content: 'https://www.tiktok.com/@x/video/1' } }],
            edges: [],
          },
        },
        publishPlan: { groupId: 'g', workflows: [], inputs: [], outputs: [{ nodeId: 'a', workflowId: 'w', capabilityId: 'text', outputType: 'text' }], graphHash: 'h' },
      },
      inputs: { a_content: 'https://www.tiktok.com/@x/video/1' },
    },
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.executionId, 'exec-1');
  assert.equal(result.body.workspaceId, 'ws-1');
  assert.deepEqual(result.body.outputNodeIds, ['a']);
  assert.equal(called.workspaceId, 'ws-1');
  assert.deepEqual(called.inputs, { a_content: 'https://www.tiktok.com/@x/video/1' });
});

test('POST /api/apps/executions resolves built-in preset manifest without embedded snapshot', async () => {
  let called = null;
  const routes = createAppExecutionRoutes({
    headlessSeam: {
      executeHeadless: async (params) => {
        called = params;
        return { executionId: 'exec-builtin-1', jobId: 'exec-builtin-1', status: 'RUNNING' };
      },
    },
  });
  const result = await routes.tryHandle('POST', '/omnimux-workflow/api/apps/executions', {
    body: {
      manifest: {
        appId: 'app-creatify-app-demo',
        version: '1.0.0',
        workflowBinding: { workspaceId: 'ws-app-creatify-app-demo', workflowVersion: 1 },
        fieldMappings: {
          product_image: { nodeId: 'node-slot-product-image', targetField: 'mediaUrl', mappingType: 'media', widget: 'product-link', required: true },
          copywriting: { nodeId: 'node-slot-copywriting', targetField: 'content', mappingType: 'text', widget: 'textarea', required: true },
          aspect_ratio: { nodeId: 'node-video-generation-core', targetField: 'params.aspectRatio', mappingType: 'param', widget: 'ratio-cards', required: false },
        },
      },
      inputs: {
        product_image: 'https://files.omnimux.ai/templates/demo.webp',
        copywriting: '测试口播文案',
        aspect_ratio: '16:9',
      },
    },
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.executionId, 'exec-builtin-1');
  assert.equal(result.body.workspaceId, 'ws_app-creatify-app-demo');
  assert.deepEqual(result.body.outputNodeIds, ['node-video-generation-core']);
  assert.equal(called.workspaceId, 'ws_app-creatify-app-demo');
  assert.equal(called.snapshot.nodes.length, 3);
  assert.equal(called.publishPlan.outputs[0].nodeId, 'node-video-generation-core');
  assert.equal(called.fieldMappings.aspect_ratio.targetField, 'params.aspectRatio');
});

test('POST /api/apps/executions rejects unknown manifest and traversal workspaceId fail-closed', async () => {
  const routes = createAppExecutionRoutes({
    headlessSeam: {
      executeHeadless: async () => {
        throw new Error('should not execute invalid request');
      },
    },
  });

  const missingSnapshot = await routes.tryHandle('POST', '/omnimux-workflow/api/apps/executions', {
    body: {
      manifest: {
        appId: 'app-unknown-nonexistent',
        workflowBinding: { workspaceId: 'ws-app-unknown' },
      },
      inputs: {},
    },
  });
  assert.equal(missingSnapshot.status, 400);
  assert.equal(missingSnapshot.body.error, 'invalid-manifest');

  const traversal = await routes.tryHandle('POST', '/omnimux-workflow/api/apps/executions', {
    body: {
      manifest: {
        appId: 'app-creatify-app-demo',
        workflowBinding: { workspaceId: '../escape-dir' },
      },
      inputs: {},
    },
  });
  assert.equal(traversal.status, 400);
  assert.equal(traversal.body.error, 'invalid-workspace-id');
});
