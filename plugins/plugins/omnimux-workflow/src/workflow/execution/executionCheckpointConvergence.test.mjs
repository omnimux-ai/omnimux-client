import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { test } from 'node:test';
import { catalogFor, operation } from '../seam/submissionFixtures.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const digestGate = Symbol.for('workflow-checkpoint-after-digest');
const bundle = await build({
  stdin: {
    contents: [
      "export { createExecutionManager } from './ExecutionManager.ts';",
      "export { loadDagState, loadExecutionRecord, saveDagState, saveExecutionRecord } from './executionStore.ts';",
      "export { persistGeneratedArtifact } from './persistGeneratedArtifact.ts';",
      "export { createProjectAssetsStore } from '../workspace/ProjectAssetsStore.ts';",
    ].join('\n'),
    resolveDir: here,
  },
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  plugins: [{
    name: 'pause-after-real-artifact-digest',
    setup(builder) {
      builder.onResolve({ filter: /projects\/mediaRevision\.ts$/ }, (args) => {
        if (args.importer.endsWith('/persistGeneratedArtifact.ts')) return { path: 'digest', namespace: 'checkpoint-fixture' };
      });
      builder.onLoad({ filter: /.*/, namespace: 'checkpoint-fixture' }, () => ({
        resolveDir: here,
        contents: `
          import { readMediaContentDigest as realDigest } from '../../projects/mediaRevision.ts';
          export async function readMediaContentDigest(...args) {
            const digest = await realDigest(...args);
            await globalThis[Symbol.for('workflow-checkpoint-after-digest')]?.(args[0]);
            return digest;
          }
        `,
      }));
    },
  }],
});
const {
  createExecutionManager, loadDagState, loadExecutionRecord, saveDagState, saveExecutionRecord,
  persistGeneratedArtifact, createProjectAssetsStore,
} = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`
);

const catalog = catalogFor('video', 'fixture-model', [operation('text_to_video', 'video')]);
const node = (id, failStrategy) => ({
  id,
  type: 'material',
  data: { prompt: id, materialType: 'video', params: { operation: 'text_to_video' }, failStrategy },
});

function harness(t, beforeSubmit, persistGenerated) {
  const root = mkdtempSync(join(tmpdir(), 'omnimux-execution-checkpoint-'));
  const managers = [];
  const submissions = [];
  const polled = new Map();
  const reconciled = [];
  const persisted = [];
  const output = (dest) => ({ url: dest, type: 'video', mimeType: 'video/mp4' });
  const gateway = {
    async capabilities() { return catalog; },
    async submit(request) {
      const taskId = request.prompt;
      submissions.push(taskId);
      await beforeSubmit?.(taskId);
      return { taskId, taskRef: `fixture-${taskId}`, mode: 'submitted', owner: 'omnimux' };
    },
    async awaitTask(taskId, dest, signal) {
      // A response can arrive after local abort. Control both outcomes independently.
      return new Promise((resolve, reject) => {
        polled.set(taskId, { signal, resolve: () => resolve(output(dest)), reject });
      });
    },
    async reconcileTask(ref, dest) {
      reconciled.push(ref);
      return output(dest);
    },
  };
  const create = (directory) => {
    const executionsDir = join(root, directory);
    const manager = createExecutionManager({
      executionsDir,
      mediaDir: root,
      gateway,
      persistGenerated: persistGenerated ?? (async ({ nodeId }) => {
        persisted.push(nodeId);
        return { url: `fixture://${nodeId}.mp4`, relativePath: `${nodeId}.mp4`, assetId: nodeId };
      }),
    });
    managers.push(manager);
    return { manager, executionsDir };
  };
  t.after(async () => {
    for (const manager of managers) {
      for (const { id, status } of manager.listExecutions()) {
        if (status === 'running' || status === 'paused') await manager.cancelExecution(id);
      }
    }
    for (const { resolve } of polled.values()) resolve();
    await setImmediate();
    for (const manager of managers) manager.disposeAll();
    rmSync(root, { recursive: true, force: true });
  });
  return { create, submissions, polled, reconciled, persisted };
}

async function waitFor(predicate, message) {
  const deadline = Date.now() + 2_000;
  while (!predicate() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.ok(predicate(), message);
}

test('the initial DAG is on disk before the first upstream submit', async (t) => {
  let checkpoint;
  const { create, polled } = harness(t, () => {
    checkpoint = loadDagState(executionsDir, entry.context.id);
  });
  const { manager, executionsDir } = create('first-start');
  const entry = manager.createExecution({ workspaceId: 'w', nodes: [node('first')], edges: [] });
  await waitFor(() => polled.has('first'), 'first task is accepted');
  const record = loadExecutionRecord(executionsDir, entry.context.id);
  assert.equal(record.nodeStates.first.upstreamTask.taskRef, 'fixture-first');
  assert.deepEqual(checkpoint?.pendingNodes, ['first']);
  polled.get('first').resolve();
  await waitFor(() => !entry.loopRunning, 'initial run settles');
});

test('a legacy running record with an upstream reference and no DAG collects the accepted task', async (t) => {
  const { create, submissions, polled, reconciled, persisted } = harness(t);
  const live = create('live');
  const entry = live.manager.createExecution({ workspaceId: 'w', nodes: [node('first')], edges: [] });
  await waitFor(() => polled.has('first'), 'legacy task is accepted');
  const record = loadExecutionRecord(live.executionsDir, entry.context.id);
  assert.equal(record.status, 'running');
  assert.equal(record.nodeStates.first.upstreamTask.taskRef, 'fixture-first');

  const restarted = create('restarted');
  saveExecutionRecord(restarted.executionsDir, record);
  assert.equal(loadDagState(restarted.executionsDir, record.id), null);
  await restarted.manager.recoverAll();
  const recovered = restarted.manager.getEntry(record.id);
  await waitFor(() => !recovered.loopRunning, 'recovered run settles');
  const result = restarted.manager.getSnapshot(record.id);
  assert.equal(result.status, 'completed', result.error);
  assert.equal(result.nodeOutputs.first.assetId, 'first');
  assert.deepEqual(submissions, ['first']);
  assert.deepEqual(reconciled.map(({ taskId, taskRef }) => [taskId, taskRef]), [['first', 'fixture-first']]);
  assert.deepEqual(persisted, ['first']);
});

test('a newer execution record prevents resubmitting a completed node in the older DAG queue', async (t) => {
  let initialDag;
  const siblingReply = Promise.withResolvers();
  const { create, polled, submissions, reconciled } = harness(t, (taskId) => {
    if (taskId === 'sibling') return siblingReply.promise;
    if (initialDag) throw new Error('completed upstream task was submitted again');
    initialDag = loadDagState(live.executionsDir, entry.context.id);
  });
  const live = create('live');
  const entry = live.manager.createExecution({
    workspaceId: 'w', nodes: [node('first'), node('sibling')], edges: [], maxParallel: 2,
  });
  const { id } = entry.context;
  await waitFor(() => polled.has('first'), 'first task is accepted');
  polled.get('first').resolve();
  await waitFor(() => entry.context.nodeStates.get('first').status === 'completed', 'first output is available');
  const completion = loadExecutionRecord(live.executionsDir, id);
  assert.equal(completion.nodeOutputs.first.assetId, 'first');
  assert.equal(completion.nodeStates.first.upstreamTask, undefined);
  siblingReply.resolve();
  await waitFor(() => polled.has('sibling'), 'sibling receipt is saved');

  const record = loadExecutionRecord(live.executionsDir, id);
  assert.equal(record.nodeOutputs.first.assetId, 'first');
  assert.equal(record.nodeStates.sibling.upstreamTask.taskRef, 'fixture-sibling');
  assert.deepEqual(initialDag.pendingNodes, ['first', 'sibling']);
  const restarted = create('restart');
  saveExecutionRecord(restarted.executionsDir, record);
  saveDagState(restarted.executionsDir, id, initialDag);
  await restarted.manager.recoverAll();
  await waitFor(() => !restarted.manager.getEntry(id).loopRunning, 'recovered run settles');
  const result = restarted.manager.getSnapshot(id);
  assert.equal(result.status, 'completed', result.error);
  assert.equal(result.completedNodes, 2);
  assert.equal(result.nodeOutputs.first.assetId, 'first');
  assert.deepEqual(submissions, ['first', 'sibling']);
  assert.deepEqual(reconciled.map(({ taskId }) => taskId), ['sibling']);
});

for (const receiptWasSaved of [true, false]) {
  test(`a newer DAG cannot stand in for a missing output ${receiptWasSaved ? 'with' : 'without'} a task receipt`, async (t) => {
    const { create, polled, submissions, reconciled } = harness(t);
    const live = create('live');
    const entry = live.manager.createExecution({
      workspaceId: 'w', nodes: [node('first'), node('sibling')], edges: [], maxParallel: 2,
    });
    const { id } = entry.context;
    await waitFor(() => polled.size === 2, 'both original submits are accepted');
    const record = loadExecutionRecord(live.executionsDir, id);
    assert.equal(record.nodeOutputs.first, undefined);
    if (!receiptWasSaved) {
      // Old generation could checkpoint the receipt deletion before saving the output.
      delete record.nodeStates.first.upstreamTask;
    }
    polled.get('first').resolve();
    await waitFor(() => entry.context.nodeStates.get('first').status === 'completed', 'first output is available in memory');
    const dag = entry.scheduler.getDagState();
    assert.deepEqual(dag.completedNodes, ['first']);
    assert.deepEqual(dag.runningNodes, ['sibling']);

    const restarted = create('restart');
    saveExecutionRecord(restarted.executionsDir, record);
    saveDagState(restarted.executionsDir, id, dag);
    await restarted.manager.recoverAll();
    await waitFor(() => !restarted.manager.getEntry(id).loopRunning, 'recovered run settles');
    const result = restarted.manager.getSnapshot(id);
    assert.deepEqual(submissions, ['first', 'sibling']);
    assert.equal(result.nodeOutputs.sibling.assetId, 'sibling');
    if (receiptWasSaved) {
      assert.equal(result.status, 'completed', result.error);
      assert.equal(result.completedNodes, 2);
      assert.equal(result.nodeOutputs.first.assetId, 'first');
      assert.deepEqual(reconciled.map(({ taskId }) => taskId), ['first', 'sibling']);
    } else {
      assert.equal(result.status, 'error');
      assert.equal(result.nodeStates.first.status, 'error');
      assert.match(result.nodeStates.first.error, /结果未保存/);
      assert.equal(result.completedNodes, 1);
      assert.deepEqual(reconciled.map(({ taskId }) => taskId), ['sibling']);
    }
  });
}

test('recovery does not submit queued work after a persisted abort-strategy failure', async (t) => {
  const { create, polled, submissions } = harness(t);
  const live = create('live');
  const entry = live.manager.createExecution({
    workspaceId: 'w', nodes: [node('first'), node('queued')], edges: [], maxParallel: 1,
  });
  const { id } = entry.context;
  let failedCheckpoint;
  entry.context.events.on('node_error', () => {
    failedCheckpoint = loadExecutionRecord(live.executionsDir, id);
  });
  await waitFor(() => polled.has('first'), 'first submit is accepted');
  polled.get('first').reject(new Error('original failure'));
  await waitFor(() => !entry.loopRunning, 'original run settles');
  assert.equal(failedCheckpoint.status, 'running');
  assert.equal(failedCheckpoint.nodeStates.first.error, 'original failure');

  const restarted = create('restart');
  saveExecutionRecord(restarted.executionsDir, failedCheckpoint);
  await restarted.manager.recoverAll();
  const result = restarted.manager.getSnapshot(id);
  assert.equal(result.status, 'error');
  assert.equal(result.error, 'original failure');
  assert.deepEqual(submissions, ['first']);
});

test('default abort settles parallel siblings and rejects their late results', async (t) => {
  const { create, polled, persisted } = harness(t);
  const { manager, executionsDir } = create('parallel');
  const entry = manager.createExecution({
    workspaceId: 'w',
    nodes: [node('original-failure'), node('late-success'), node('late-error')],
    edges: [],
    maxParallel: 3,
  });
  await waitFor(() => polled.size === 3, 'all three nodes are waiting on accepted tasks');
  polled.get('original-failure').reject(new Error('original failure'));
  await waitFor(() => !entry.loopRunning, 'default abort settles the run');
  polled.get('late-success').resolve();
  polled.get('late-error').reject(Object.assign(new Error('late error'), { code: 'omnimux-failed' }));
  await setImmediate();

  const live = manager.getSnapshot(entry.context.id);
  const disk = loadExecutionRecord(executionsDir, entry.context.id);
  assert.equal(live.status, 'error');
  assert.equal(live.error, 'original failure');
  assert.equal(live.nodeStates['late-success'].status, 'error');
  assert.equal(live.nodeStates['late-error'].error, 'original failure');
  assert.equal(live.progress.running, 0);
  assert.deepEqual(live.nodeStates, disk.nodeStates);
  assert.deepEqual(live.nodeOutputs, disk.nodeOutputs);
  assert.deepEqual(persisted, []);
  assert.deepEqual(live.mediaAssets, {});
  for (const sibling of ['late-success', 'late-error']) {
    assert.equal(polled.get(sibling).signal.aborted, true);
    assert.equal(disk.nodeStates[sibling].upstreamTask.taskRef, `fixture-${sibling}`);
  }
  const outcomes = (log) => log.filter(({ event }) => ['node_complete', 'node_error', 'execution_error'].includes(event))
    .map(({ event, payload }) => [event, payload.nodeId ?? payload.failedNode]);
  const expected = [['node_error', 'original-failure'], ['execution_error', 'original-failure']];
  assert.deepEqual(outcomes(entry.eventLog), expected);
  assert.deepEqual(outcomes(disk.eventLog), expected);
});

test('abort while paused keeps a late submit receipt available for retry', async (t) => {
  const reply = Promise.withResolvers();
  const { create, submissions, polled } = harness(t, (taskId) => {
    if (taskId === 'slow-receipt') return reply.promise;
  });
  const { manager, executionsDir } = create('paused');
  const entry = manager.createExecution({
    workspaceId: 'w',
    nodes: [node('original-failure'), node('slow-receipt')],
    edges: [],
    maxParallel: 2,
  });
  const { id } = entry.context;
  await waitFor(() => polled.has('original-failure') && submissions.includes('slow-receipt'), 'both submits started');
  assert.equal((await manager.pauseExecution(id)).ok, true);
  polled.get('original-failure').reject(new Error('original failure'));
  await waitFor(() => !entry.loopRunning, 'abort wakes the paused scheduler');

  reply.resolve();
  await setImmediate();
  const record = loadExecutionRecord(executionsDir, id);
  assert.equal(record.status, 'error');
  assert.equal(record.nodeStates['slow-receipt'].status, 'error');
  assert.equal(record.nodeStates['slow-receipt'].upstreamTask.taskRef, 'fixture-slow-receipt');
  assert.equal(polled.has('slow-receipt'), false);
  assert.equal(record.eventLog.some(({ event }) => event === 'execution_resumed'), false);
});

test('an abort after artifact bytes are staged stops the asset ledger commit', { timeout: 10_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'omnimux-paused-commit-'));
  const staged = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const finished = Promise.withResolvers();
  t.after(() => {
    delete globalThis[digestGate];
    resume.resolve();
    rmSync(root, { recursive: true, force: true });
  });
  const workspaceId = 'ws_abort_assets';
  const workspacesDir = join(root, 'workspaces');
  const projectRoot = join(root, 'project');
  mkdirSync(join(workspacesDir, workspaceId), { recursive: true });
  writeFileSync(join(workspacesDir, workspaceId, 'canvas.json'), '{"id":"ws_abort_assets"}\n');
  mkdirSync(join(projectRoot, '.omnimux'), { recursive: true });
  const resolveProjectRoot = () => ({ path: projectRoot });
  const assets = createProjectAssetsStore({ workspacesDir, resolveProjectRoot });
  const registerGenerated = (id, payload) => assets.registerGenerated(id, payload);
  const fixture = Buffer.from('generated-video-fixture');
  const existingPath = join(root, 'existing.mp4');
  writeFileSync(existingPath, fixture);
  const original = await persistGeneratedArtifact({
    workspaceId, nodeId: 'existing', nodeType: 'material', tmpAbs: existingPath,
    materialType: 'video', resolveProjectRoot, registerGenerated,
  });

  globalThis[digestGate] = (path) => {
    staged.resolve(path);
    return resume.promise;
  };
  const { create, polled } = harness(t, undefined, async (input) => {
    mkdirSync(dirname(input.tmpAbs), { recursive: true });
    writeFileSync(input.tmpAbs, fixture);
    try {
      return await persistGeneratedArtifact({ ...input, resolveProjectRoot, registerGenerated });
    } finally {
      finished.resolve();
    }
  });
  const { manager } = create('asset-commit');
  const entry = manager.createExecution({
    workspaceId, nodes: [node('failed'), node('staged')], edges: [], maxParallel: 2,
  });
  await waitFor(() => polled.size === 2, 'both tasks were accepted');
  polled.get('staged').resolve();
  const stagedPath = await staged.promise;
  assert.deepEqual(readFileSync(stagedPath), fixture);
  polled.get('failed').reject(new Error('abort sibling before ledger commit'));
  await waitFor(() => !entry.loopRunning, 'running execution has been aborted');
  resume.resolve();
  await finished.promise;

  assert.equal(manager.getSnapshot(entry.context.id).nodeStates.staged.status, 'error');
  assert.equal(entry.context.readNodeUpstreamTask('staged')?.taskRef, 'fixture-staged');
  const ledger = JSON.parse(readFileSync(join(projectRoot, '.omnimux', 'assets.json'), 'utf8'));
  assert.deepEqual(ledger.items.map(({ id }) => id), [original.assetId]);
  assert.deepEqual(readdirSync(join(projectRoot, 'artifacts')), [original.name]);
  assert.deepEqual(readFileSync(original.destAbs), fixture);
  assert.equal(existsSync(stagedPath), false);
});

test('skip on error continues parallel and dependent work', async (t) => {
  const { create, polled } = harness(t);
  const { manager } = create('skip');
  const entry = manager.createExecution({
    workspaceId: 'w',
    nodes: [node('skip-me', 'skip'), node('sibling'), node('dependent')],
    edges: [{ source: 'skip-me', target: 'dependent' }],
    maxParallel: 2,
  });
  await waitFor(() => polled.size === 2, 'the dependency and its sibling run first');
  polled.get('skip-me').reject(new Error('skippable failure'));
  await waitFor(() => polled.has('dependent'), 'the dependent starts after skip');
  assert.equal(entry.abortController.signal.aborted, false);
  polled.get('sibling').resolve();
  polled.get('dependent').resolve();
  await waitFor(() => !entry.loopRunning, 'skip run settles');
  const result = manager.getSnapshot(entry.context.id);
  assert.equal(result.status, 'completed');
  assert.equal(result.nodeStates['skip-me'].status, 'error');
  assert.equal(result.nodeStates.sibling.status, 'completed');
  assert.equal(result.nodeStates.dependent.status, 'completed');
});
