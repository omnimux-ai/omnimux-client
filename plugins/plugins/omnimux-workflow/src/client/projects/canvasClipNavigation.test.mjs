import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claimCanvasClipNavigation, readCanvasClipNavigation } from './canvasClipNavigation.js';

const binding = { workspaceId: 'ws_target', nodeId: 'node_a', projectId: 'clip_node_a' };
const clip = { mode: 'canvas', ...binding };
const tabId = 'tab-canvas-1';

function sidebarWith(meta) {
  let overlayMeta = undefined;
  const seenSessions = [];
  const sidebarRight = { mounted: { getSnapshot: () => 'session_a' } };
  const workbench = {
    getTabOverlay: (id, sessionId) => {
      seenSessions.push(['get', sessionId]);
      return id === tabId && sessionId === 'session_a' && overlayMeta ? { meta: overlayMeta } : undefined;
    },
    updateTab(id, patch, sessionId) {
      assert.equal(id, tabId);
      seenSessions.push(['update', sessionId]);
      assert.equal(sessionId, 'session_a');
      overlayMeta = { ...(overlayMeta || {}), ...(patch.meta || {}) };
      return true;
    },
  };
  return {
    sidebarRight,
    workbench,
    seenSessions,
    tab: { get meta() { return { ...meta, ...(overlayMeta || {}) }; } },
  };
}

test('workbench direct Clip intent is consumed once and retains the correct page', () => {
  const meta = { workspaceId: binding.workspaceId, clip };
  const initialMeta = { ...meta, focusGroupId: 'group_a' };
  const sidebar = sidebarWith({ ...meta, focusGroupId: 'group_a' });
  assert.deepEqual(readCanvasClipNavigation(sidebar.tab.meta), binding);
  const options = {
    sessionId: 'session_a',
    tabId,
    binding,
    pageId: 'page_target',
    currentMeta: initialMeta,
    sidebarRight: sidebar.sidebarRight,
    workbench: sidebar.workbench,
  };
  assert.equal(claimCanvasClipNavigation(options), true);
  assert.equal(sidebar.tab.meta.pageId, 'page_target');
  assert.equal(sidebar.tab.meta.focusGroupId, 'group_a');
  assert.equal(readCanvasClipNavigation(sidebar.tab.meta), undefined);
  assert.equal(claimCanvasClipNavigation(options), false);
});

test('workbench nested Clip intent is consumed once and retains the correct page', () => {
  const meta = { extra: { workspaceId: binding.workspaceId, clip } };
  const initialMeta = { ...meta, focusGroupId: 'group_a' };
  const sidebar = sidebarWith({ ...meta, focusGroupId: 'group_a' });
  assert.deepEqual(readCanvasClipNavigation(sidebar.tab.meta), binding);
  const options = {
    sessionId: 'session_a',
    tabId,
    binding,
    pageId: 'page_target',
    currentMeta: initialMeta,
    sidebarRight: sidebar.sidebarRight,
    workbench: sidebar.workbench,
  };
  assert.equal(claimCanvasClipNavigation(options), true);
  assert.equal(sidebar.tab.meta.pageId, 'page_target');
  assert.equal(sidebar.tab.meta.focusGroupId, 'group_a');
  assert.equal(readCanvasClipNavigation(sidebar.tab.meta), undefined);
  assert.equal(claimCanvasClipNavigation(options), false);
});

test('stale session, invalid scope and mismatched request cannot claim the active canvas', () => {
  assert.equal(readCanvasClipNavigation({ workspaceId: 'ws_other', clip }), undefined);
  assert.equal(readCanvasClipNavigation({ clip, extra: { clip: { ...clip, nodeId: 'other' } } }), undefined);
  assert.equal(readCanvasClipNavigation({ clip: { ...clip, mode: 'standalone' } }), undefined);
  const sidebar = sidebarWith({ clip });
  assert.equal(claimCanvasClipNavigation({
    sessionId: 'session_stale',
    tabId,
    binding,
    currentMeta: { clip },
    sidebarRight: sidebar.sidebarRight,
    workbench: sidebar.workbench,
  }), false);
  assert.equal(claimCanvasClipNavigation({
    sessionId: 'session_a',
    tabId,
    binding: { ...binding, projectId: 'other' },
    currentMeta: { clip },
    sidebarRight: sidebar.sidebarRight,
    workbench: sidebar.workbench,
  }), false);
  assert.deepEqual(readCanvasClipNavigation(sidebar.tab.meta), binding);
});
