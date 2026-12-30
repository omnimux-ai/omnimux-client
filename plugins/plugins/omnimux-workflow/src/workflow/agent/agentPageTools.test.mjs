import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createWorkspaceStore } from '../workspace/WorkspaceStore.ts';
import { createProjectStore } from '../../projects/ProjectStore.ts';
import { createSessionPageStore } from '../../projects/SessionPageStore.ts';
import { createWorkflowPageTool } from './agentPageTools.ts';
import { createWorkflowListTool } from './agentReadTools.ts';
import { createWorkflowCreateTool, createWorkflowNodeAddTool } from './agentWriteTools.ts';

function makeHarness() {
  const dir = mkdtempSync(join(tmpdir(), 'omnimux-agent-pages-'));
  const libraryRoot = join(dir, 'library');
  const projectDir = join(libraryRoot, 'shared-project');
  const workspacesDir = join(dir, 'workspaces');
  mkdirSync(projectDir, { recursive: true });
  mkdirSync(workspacesDir, { recursive: true });

  const projectStore = createProjectStore({ libraryRoot });
  const wsStore = createWorkspaceStore({
    workspacesDir,
    resolveProjectRoot: (id) => projectStore.findByCanvasWorkspaceId(id),
  });
  const ws1 = wsStore.create('创作页 1');
  const ws2 = wsStore.create('创作页 2');
  const project = projectStore.create('共享项目', {
    projectRoot: projectDir,
    canvasWorkspaceIds: [ws1.id],
  });
  const projectAfterPage2 = projectStore.addPage(project.id, '创作页 2', { canvasWorkspaceId: ws2.id });
  const page1 = projectAfterPage2.pages[0];
  const page2 = projectAfterPage2.pages[1];

  const otherProjectDir = join(libraryRoot, 'other-project');
  mkdirSync(otherProjectDir, { recursive: true });
  const wsOther = wsStore.create('其他项目画布');
  projectStore.create('其他项目', { projectRoot: otherProjectDir, canvasWorkspaceIds: [wsOther.id] });

  const sessionPageStore = createSessionPageStore({ filePath: join(dir, 'session-pages.json') });
  const events = [];
  const viewports = new Map();
  const deps = {
    store: wsStore,
    projectStore,
    sessionPageStore,
    emitHubEvent: (ev) => events.push(ev),
    resolveSessionWorkspaceDir: (sid) => (sid.startsWith('sess-') ? projectDir : undefined),
    getActiveView: (sid) => {
      if (sid) {
        const uiContext = viewports.get(sid) ?? null;
        return { ok: true, stale: false, sessionId: sid, uiContext };
      }
      const first = [...viewports.entries()][0];
      return { ok: true, stale: false, sessionId: first?.[0] ?? null, uiContext: first?.[1] ?? null };
    },
    executionManager: { listExecutions: () => [] },
    mediaDir: join(dir, 'media'),
    bindWorkspaceProject: async ({ canvasWorkspaceId, workspaceDir, title }) => {
      const target = workspaceDir ? projectStore.findByRoot(workspaceDir) : null;
      if (!target) return null;
      if (target.pages.some((p) => p.canvasWorkspaceId === canvasWorkspaceId)) return target;
      return projectStore.addPage(target.id, title || '新建创作页', { canvasWorkspaceId, activate: false });
    },
  };

  return {
    dir,
    projectDir,
    projectStore,
    sessionPageStore,
    wsStore,
    ws1,
    ws2,
    wsOther,
    page1,
    page2,
    project: projectAfterPage2,
    events,
    viewports,
    deps,
    execFor: (sessionId) => ({ agent: { session: { id: sessionId, header: { cwd: projectDir } } } }),
  };
}

test('workflow_page schema stays compact under 2000 chars', () => {
  const h = makeHarness();
  try {
    const tool = createWorkflowPageTool(h.deps);
    const size = JSON.stringify({ name: tool.name, description: tool.description, parameters: tool.parameters }).length;
    assert.ok(size <= 2000, `workflow_page schema too large: ${size} chars`);
  } finally {
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test('sessions A and B independently switch pages, expose soft occupancy, and never mutate project.activePageId', async () => {
  const h = makeHarness();
  try {
    const pageTool = createWorkflowPageTool(h.deps);
    const listTool = createWorkflowListTool(h.deps);
    const nodeAddTool = createWorkflowNodeAddTool(h.deps);

    const switchA = await pageTool.execute({ action: 'switch', page_id: h.page1.id }, h.execFor('sess-a'));
    assert.equal(switchA.ok, true);
    assert.equal(switchA.page.workspaceId, h.ws1.id);
    assert.equal(switchA.page.otherSessionCount, 0);

    // Session B switches to page 2 while UI viewport for B is still stale on page 1.
    h.viewports.set('sess-a', { view: { kind: 'canvas', extra: { workspaceId: h.ws1.id } } });
    h.viewports.set('sess-b', { view: { kind: 'canvas', extra: { workspaceId: h.ws1.id } } });
    const switchB = await pageTool.execute({ action: 'switch', page_id: h.page2.id }, h.execFor('sess-b'));
    assert.equal(switchB.ok, true);
    assert.equal(switchB.page.workspaceId, h.ws2.id);

    // Shared project.json activePageId must remain page 1.
    const rawProject = JSON.parse(readFileSync(join(h.projectDir, '.omnimux', 'project.json'), 'utf8'));
    assert.equal(rawProject.activePageId, h.page1.id);

    // Immediate workflow_node_add on session B MUST follow Host binding (ws2), not stale viewport (ws1).
    const addedB = await nodeAddTool.execute(
      { material_type: 'text', content: '来自会话 B 的节点' },
      h.execFor('sess-b'),
    );
    assert.equal(addedB.workspace.id, h.ws2.id);
    assert.equal(addedB.workspaceSource, 'session-binding');

    // Session A list shows B occupying page 2, and A still bound to page 1.
    const listA = await listTool.execute({}, h.execFor('sess-a'));
    assert.equal(listA.currentSessionPage.workspaceId, h.ws1.id);
    const p2Row = listA.workspaces.find((w) => w.id === h.ws2.id);
    assert.deepEqual(p2Row.otherSessionIds, ['sess-b']);
    assert.equal(p2Row.otherSessionCount, 1);

    // Session A node add still lands on ws1.
    const addedA = await nodeAddTool.execute(
      { material_type: 'text', content: '来自会话 A 的节点' },
      h.execFor('sess-a'),
    );
    assert.equal(addedA.workspace.id, h.ws1.id);

    await h.sessionPageStore.flush();
    assert.equal(h.events.length, 2);
    assert.equal(h.events[1].type, 'omnimux:workflow:session-page-changed');
    assert.equal(h.events[1].payload.sessionId, 'sess-b');
  } finally {
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test('workflow_page create, rename, and workflow_create bind only the calling session and guard boundaries', async () => {
  const h = makeHarness();
  try {
    const pageTool = createWorkflowPageTool(h.deps);
    const createTool = createWorkflowCreateTool(h.deps);

    await pageTool.execute({ action: 'switch', page_id: h.page1.id }, h.execFor('sess-a'));
    const created = await pageTool.execute(
      { action: 'create', title: '分镜实验', open_canvas: false },
      h.execFor('sess-b'),
    );
    assert.equal(created.ok, true);
    assert.equal(created.boundToSession, true);
    assert.equal(created.page.title, '分镜实验');
    assert.equal(h.projectStore.get(h.project.id).activePageId, h.page1.id);
    assert.equal(h.sessionPageStore.get('sess-a').canvasWorkspaceId, h.ws1.id);
    assert.equal(h.sessionPageStore.get('sess-b').canvasWorkspaceId, created.page.workspaceId);

    const renamed = await pageTool.execute(
      { action: 'rename', page_id: created.page.pageId, title: '分镜终稿' },
      h.execFor('sess-b'),
    );
    assert.equal(renamed.ok, true);
    assert.equal(renamed.page.title, '分镜终稿');

    const renameMismatch = await pageTool.execute(
      { action: 'rename', page_id: created.page.pageId, workspace_id: h.wsOther.id, title: '越界改名' },
      h.execFor('sess-b'),
    );
    assert.equal(renameMismatch.error, 'outside-project-boundary');

    const invalidSwitch = await pageTool.execute(
      { action: 'switch', page_id: h.page1.id },
      h.execFor('default'),
    );
    assert.equal(invalidSwitch.error, 'session-required');

    const invalidCreate = await pageTool.execute(
      { action: 'create', title: '无会话页', open_canvas: false },
      h.execFor('default'),
    );
    assert.equal(invalidCreate.ok, true);
    assert.equal(invalidCreate.boundToSession, false);

    const crossBoundary = await pageTool.execute(
      { action: 'switch', workspace_id: h.wsOther.id },
      h.execFor('sess-b'),
    );
    assert.equal(crossBoundary.error, 'outside-project-boundary');

    const createdViaTool = await createTool.execute(
      { name: '第三页', open_canvas: false },
      h.execFor('sess-b'),
    );
    assert.equal(createdViaTool.boundToSession, true);
    assert.equal(h.sessionPageStore.get('sess-a').canvasWorkspaceId, h.ws1.id);
    assert.equal(h.sessionPageStore.get('sess-b').canvasWorkspaceId, createdViaTool.workspace.id);

    // Deleting session B's currently bound page falls back safely to project default without crashing.
    const pageToDelete = h.projectStore
      .get(h.project.id)
      .pages.find((page) => page.canvasWorkspaceId === createdViaTool.workspace.id);
    assert.ok(pageToDelete, 'should locate page created via workflow_create');
    h.projectStore.removePage(h.project.id, pageToDelete.id);
    h.sessionPageStore.removeByCanvasWorkspaceId(createdViaTool.workspace.id);
    assert.equal(h.sessionPageStore.get('sess-b'), null);
    const currentAfterDelete = await pageTool.execute({ action: 'current' }, h.execFor('sess-b'));
    assert.equal(currentAfterDelete.ok, true);
    assert.equal(currentAfterDelete.source, 'project-default');

    await h.sessionPageStore.flush();
  } finally {
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test('workflow_page delete enforces confirm, moves to trash, rebinds calling session, and blocks last page', async () => {
  const h = makeHarness();
  const trashed = [];
  h.deps.getAssetTrash = () => ({
    async moveToTrash(input) {
      const id = `tr_page_${trashed.length + 1}`;
      trashed.push({ id, ...input });
      return { item: { id } };
    },
  });
  try {
    const pageTool = createWorkflowPageTool(h.deps);
    await pageTool.execute({ action: 'switch', page_id: h.page2.id }, h.execFor('sess-b'));
    h.events.length = 0;

    const noConfirm = await pageTool.execute({ action: 'delete', page_id: h.page2.id }, h.execFor('sess-b'));
    assert.equal(noConfirm.error, 'confirmation-required');
    assert.equal(trashed.length, 0);

    const deleted = await pageTool.execute(
      { action: 'delete', page_id: h.page2.id, confirm: true },
      h.execFor('sess-b'),
    );
    assert.equal(deleted.ok, true);
    assert.equal(deleted.action, 'delete');
    assert.equal(deleted.trashedId, 'tr_page_1');
    assert.equal(trashed.length, 1);
    assert.equal(trashed[0].kind, 'creation_page');
    assert.equal(trashed[0].payload.page.id, h.page2.id);
    assert.equal(deleted.nextPage.pageId, h.page1.id);
    assert.equal(h.sessionPageStore.get('sess-b').canvasWorkspaceId, h.ws1.id);
    assert.equal(h.events.length, 1);
    assert.equal(h.events[0].type, 'omnimux:workflow:session-page-changed');
    assert.equal(h.events[0].payload.canvasWorkspaceId, h.ws1.id);

    const lastPageAttempt = await pageTool.execute(
      { action: 'delete', page_id: h.page1.id, confirm: true },
      h.execFor('sess-b'),
    );
    assert.equal(lastPageAttempt.error, 'cannot-delete-last-page');
    assert.equal(h.projectStore.get(h.project.id).pages.length, 1);
    assert.equal(trashed.length, 1);
    await h.sessionPageStore.flush();
  } finally {
    rmSync(h.dir, { recursive: true, force: true });
  }
});
