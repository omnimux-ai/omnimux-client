import type { Page } from 'playwright'
import { expect } from 'vitest'
import { hostJson } from './product-plugin-runtime.ts'

const timeout = 20_000
const nodeId = 'golden-text'
const canvas = '[data-omnimux-canvas-tab][data-visible="true"][data-canvas-workspace-id^="ws_"]'

interface Snapshot {
  workspace: { version: number; nodes: Array<{ id: string }>; edges: unknown[] }
}

interface Execution {
  execution: {
    id: string
    status: string
    completedNodes: number
    nodeOutputs: Record<string, { simulated: boolean; text: string }>
  }
}

// Use the actual first canvas created by the project dialog. Only the generation
// provider is a fixture. The graph, optimistic write and scheduler run in the Host.
export async function executeCanvasNode(page: Page): Promise<string> {
  const tab = page.locator(canvas)
  await tab.waitFor({ state: 'visible', timeout })
  const id = await tab.getAttribute('data-canvas-workspace-id')
  if (!id) throw new Error('No canvas workspace is bound to the new project')
  const path = '/omnimux-workflow/api/workspaces/' + encodeURIComponent(id)
  const { workspace } = await hostJson<Snapshot>(page, path)
  const node = {
    id: nodeId,
    type: 'material',
    position: { x: 0, y: 0 },
    data: {
      label: 'Golden text', materialType: 'text', selectedTool: 'text-to-text',
      prompt: 'Write a two-word title', status: 'ready',
    },
  }
  const saved = await hostJson<Snapshot>(page, path, {
    expectedVersion: workspace.version,
    nodes: [...workspace.nodes, node],
    edges: workspace.edges,
  }, 'PUT')
  expect(saved.workspace.version).toBeGreaterThan(workspace.version)
  const { execution } = await hostJson<Execution>(page, path + '/executions', { mode: 'single', nodeIds: [nodeId] })
  const status = () => hostJson<Execution>(page, path + '/executions/' + encodeURIComponent(execution.id))
  await expect.poll(async () => (await status()).execution.status, { timeout }).toBe('completed')
  const completed = (await status()).execution
  expect(completed.completedNodes).toBe(1)
  expect(completed.nodeOutputs[nodeId]).toMatchObject({ simulated: true, text: expect.stringContaining('mock') })
  return id
}

export async function reopenCanvasNode(page: Page, projectName: string, id: string): Promise<void> {
  await page.locator('.omnimux-workflow-library-page').getByText(projectName, { exact: true }).click({ timeout })
  await page.locator('.omnimux-page-card').filter({ hasText: projectName }).locator('.omnimux-page-open').click({ timeout })
  const tab = page.locator(canvas)
  await tab.waitFor({ state: 'visible', timeout })
  expect(await tab.getAttribute('data-canvas-workspace-id')).toBe(id)
  await tab.locator(`.react-flow__node[data-id="${nodeId}"]`).waitFor({ state: 'visible', timeout })
}
