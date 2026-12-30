import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createWorkspaceStore } from './workspace/WorkspaceStore.ts';
import { createWorkflowRewindProvider } from './rewindProvider.ts';
import { sessionToWorkspaceId } from '../shared/sessionWorkspaceId.ts';

describe('workflow rewind provider', () => {
  it('captures session canvas, reports diff, handles missing canvas, and restores monotonically with hubEvent', () => {
    const dir = mkdtempSync(join(tmpdir(), 'omx-wf-rewind-'));
    try {
      const store = createWorkspaceStore({ workspacesDir: dir });
      const wsId = sessionToWorkspaceId('session-wf-1');
      const emitted = [];
      store.create('Promo Canvas', wsId);
      const initial = store.save(wsId, {
        expectedVersion: 0,
        nodes: [{ id: 'n1', type: 'text', position: { x: 0, y: 0 }, data: { label: 'Hook' } }],
        edges: [],
      }).snapshot;

      const provider = createWorkflowRewindProvider({
        store,
        projectStore: { findByRoot: () => null },
        getHubEvents: () => ({ emit: (ev) => emitted.push(ev) }),
      });

      const captured = provider.capture({ sessionId: 'session-wf-1' });
      assert.equal(captured.length, 1);
      assert.equal(captured[0].artifactId, wsId);
      assert.equal(captured[0].meta.version, initial.version);
      assert.equal(captured[0].meta.sessionHashed, true);

      const unchanged = provider.describeDiff(captured[0]);
      assert.equal(unchanged.available, true);
      assert.equal(unchanged.changed, false);

      store.save(wsId, {
        expectedVersion: initial.version,
        nodes: [
          { id: 'n1', type: 'text', position: { x: 0, y: 0 }, data: { label: 'Hook' } },
          { id: 'n2', type: 'text', position: { x: 200, y: 0 }, data: { label: 'Body' } },
          { id: 'n3', type: 'text', position: { x: 400, y: 0 }, data: { label: 'CTA' } },
        ],
        edges: [],
      });

      const changed = provider.describeDiff(captured[0]);
      assert.equal(changed.available, true);
      assert.equal(changed.changed, true);
      assert.equal(changed.fromVersion, 2);
      assert.equal(changed.toVersion, 1);
      assert.equal(changed.nodeDelta, 2);

      const restored = provider.restore(captured[0], { sessionId: 'session-wf-1', childSessionId: 'session-wf-2' });
      assert.equal(restored.newVersion, 3);
      assert.equal(store.get(wsId).nodes.length, 1);
      assert.equal(emitted.length, 1);
      assert.equal(emitted[0].type, 'omnimux:workflow:workspace-restored');
      assert.equal(emitted[0].payload.version, 3);
      assert.equal(emitted[0].payload.sessionId, 'session-wf-2');

      store.remove(wsId);
      const missing = provider.describeDiff(captured[0]);
      assert.equal(missing.available, false);
      assert.equal(missing.changed, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
