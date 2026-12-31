import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '../../../..');
const req = createRequire(join(pkgRoot, 'package.json'));
const esbuild = req('esbuild');

test('commitLipSyncNode rejects missing, offline, generating, or failed selected nodes and commits ready nodes with workspaceId', async () => {
  const entry = join(here, 'commitLipSyncNode.ts');
  const errors = [];
  const mutations = [];
  const mockNodes = [
    { id: 'img_ready', type: 'material', position: { x: 0, y: 0 }, data: { materialType: 'image', status: 'ready', mediaUrl: '/ok.png' } },
    { id: 'aud_offline', type: 'material', position: { x: 0, y: 120 }, data: { materialType: 'audio', status: 'offline', mediaUrl: '/off.wav' } },
    { id: 'aud_generating', type: 'material', position: { x: 0, y: 180 }, data: { materialType: 'audio', status: 'generating', mediaUrl: '/gen.wav' } },
    { id: 'aud_failed', type: 'material', position: { x: 0, y: 210 }, data: { materialType: 'audio', status: 'failed', mediaUrl: '/fail.wav' } },
    { id: 'aud_ready', type: 'material', position: { x: 0, y: 240 }, data: { materialType: 'audio', status: 'ready', audioPath: '/ok.wav' } },
  ];
  globalThis.__lipSyncTest = { errors, mutations, nodes: mockNodes };
  try {
    const compiled = await esbuild.build({
      entryPoints: [entry],
      bundle: true,
      write: false,
      format: 'cjs',
      platform: 'node',
      plugins: [
        {
          name: 'commit-stubs',
          setup(build) {
            build.onResolve({ filter: /store\/canvasStore/ }, () => ({ path: 'store', namespace: 'stub' }));
            build.onResolve({ filter: /^\.\.\/\.\.\/ui$/ }, () => ({ path: 'ui', namespace: 'stub' }));
            build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
              if (args.path === 'store') {
                return {
                  contents: `
                    export const useCanvasStore = {
                      getState: () => ({
                        nodes: globalThis.__lipSyncTest.nodes,
                        catalogRuntime: null,
                        applyCanvasInputMutation: (m, opts) => {
                          globalThis.__lipSyncTest.mutations.push({ m, opts });
                          return { status: 'allowed' };
                        },
                        setNodes: () => {},
                        setSelectedElement: () => {},
                      }),
                    };
                  `,
                  loader: 'js',
                };
              }
              return {
                contents: `export const toast = { error: (msg) => globalThis.__lipSyncTest.errors.push(msg) };`,
                loader: 'js',
              };
            });
          },
        },
      ],
    });
    const mod = { exports: {} };
    new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(req, mod, mod.exports);
    const { commitLipSyncNode } = mod.exports;
    const model = {
      modelId: 'minimax-h3-video',
      label: 'H3',
      operationId: 'digital_human',
      maxImageRefs: 1,
      maxVideoRefs: 0,
      aspectRatioOptions: [],
      durationOptions: [],
      resolutionOptions: [],
      defaultParams: {},
    };

    for (const badAudioId of ['aud_offline', 'aud_generating', 'aud_failed', 'aud_gone']) {
      errors.length = 0;
      const ok = commitLipSyncNode({
        workspaceId: 'ws_1',
        imageNodeId: 'img_ready',
        audioNodeId: badAudioId,
        label: '对口型',
        model,
        validatedParams: { duration: 5 },
        noWorkspaceMessage: 'no-ws',
        createFailedMessage: 'failed',
      });
      assert.equal(ok, false, `expected ${badAudioId} to be rejected`);
      assert.equal(mutations.length, 0);
      assert.deepEqual(errors, ['failed']);
    }

    errors.length = 0;
    assert.equal(commitLipSyncNode({
      workspaceId: null,
      imageNodeId: 'img_ready',
      audioNodeId: 'aud_ready',
      label: '对口型',
      model,
      validatedParams: { duration: 5 },
      noWorkspaceMessage: 'no-ws',
      createFailedMessage: 'failed',
    }), false);
    assert.deepEqual(errors, ['no-ws']);

    errors.length = 0;
    assert.equal(commitLipSyncNode({
      workspaceId: 'ws_1',
      imageNodeId: 'img_missing',
      audioNodeId: 'aud_ready',
      label: '对口型',
      model,
      validatedParams: { duration: 5 },
      noWorkspaceMessage: 'no-ws',
      createFailedMessage: 'failed',
    }), false);
    assert.deepEqual(errors, ['failed']);
    assert.equal(mutations.length, 0);

    const allowed = commitLipSyncNode({
      workspaceId: 'ws_1',
      imageNodeId: 'img_ready',
      audioNodeId: 'aud_ready',
      label: '对口型',
      model,
      validatedParams: { duration: 5 },
      noWorkspaceMessage: 'no-ws',
      createFailedMessage: 'failed',
    });
    assert.equal(allowed, true);
    assert.equal(mutations.length, 1);
    assert.equal(mutations[0].opts.undoStep, true);
    assert.equal(mutations[0].m.addNodes[0].data.__workspaceId, 'ws_1');
    assert.equal(mutations[0].m.addNodes[0].data.status, 'empty');
    assert.equal(mutations[0].m.addNodes[0].data.executionStatus, 'idle');
  } finally {
    delete globalThis.__lipSyncTest;
  }
});

test('videoTools.css keeps shared .wf-vlipsync-* footer and button rules consumed by AudioTranslateModal', () => {
  const css = readFileSync(join(pkgRoot, 'src/canvas/theme/videoTools.css'), 'utf8');
  for (const selector of ['.wf-vlipsync-footer', '.wf-vlipsync-actions', '.wf-vlipsync-btn', '.wf-vlipsync-btn--primary']) {
    assert.equal(css.includes(selector), true, `missing shared selector ${selector}`);
  }
  assert.equal(css.includes('.wf-vlipsync-dialog'), false, 'retired modal dialog CSS should stay removed');
});
