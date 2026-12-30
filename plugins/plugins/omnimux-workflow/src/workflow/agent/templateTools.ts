/**
 * Canvas preset & saved template agent tool (`workflow_templates`).
 *
 * Exposes the 10 built-in `PRESET_WORKFLOW_MAP` topologies and persisted user
 * templates from `TemplateStore` through a single action-aggregated tool
 * (`list` / `get` / `instantiate` / `save` / `delete`). Instantiation routes
 * through `mutateWorkspaceGraph` so graph validation and optimistic locking
 * stay identical to interactive canvas edits.
 */

import type { Edge } from '@xyflow/react';
import { PRESET_WORKFLOW_MAP, type BuiltinPresetWorkflow } from '../../client/projects/presetWorkflows.js';
import { rankCatalogItems } from '../../../lib/host-kit.js';
import type { CanvasNode } from '../../shared/graph/canvasInputMutationGateway.ts';
import { mutateWorkspaceGraph } from '../graph/GraphMutator.ts';
import { isValidTemplateId } from '../templates/TemplateStore.ts';
import type { WorkflowTemplate } from '../templates/templateSchema.ts';
import { mutationContext } from './agentMutationContext.ts';
import {
  type AgentToolSpec,
  type WorkflowAgentDeps,
  bindCanvasWorkspaceProject,
  errorBody,
  extractSessionContext,
  jsonOut,
  objectParams,
  readString,
  resolveTargetWorkspaceId,
  withWorkspace,
} from './agentToolShared.ts';

export type WorkflowTemplateSource = 'builtin' | 'user';

export interface WorkflowTemplateSummary {
  id: string;
  source: WorkflowTemplateSource;
  name: string;
  description: string;
  tags: string[];
  nodeCount: number;
  edgeCount: number;
  slotRoles: string[];
  nodeTools: string[];
}

export interface InstantiatedSlotNode {
  id: string;
  slotRole: string;
  label: string;
  materialType: string;
}

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const MAX_TEMPLATE_NAME_LENGTH = 200;

function extractSlotRoles(nodes: readonly Record<string, unknown>[]): string[] {
  const roles: string[] = [];
  const seen = new Set<string>();
  for (const node of nodes) {
    const data = node.data && typeof node.data === 'object' ? (node.data as Record<string, unknown>) : null;
    const role = typeof data?.slotRole === 'string' ? data.slotRole.trim() : '';
    if (role && !seen.has(role)) {
      seen.add(role);
      roles.push(role);
    }
  }
  return roles;
}

function extractNodeTools(nodes: readonly Record<string, unknown>[]): string[] {
  const tools: string[] = [];
  const seen = new Set<string>();
  for (const node of nodes) {
    const data = node.data && typeof node.data === 'object' ? (node.data as Record<string, unknown>) : null;
    const candidate = typeof data?.selectedTool === 'string'
      ? data.selectedTool.trim()
      : (typeof data?.tool === 'string' ? data.tool.trim() : '');
    if (candidate && !seen.has(candidate)) {
      seen.add(candidate);
      tools.push(candidate);
    }
  }
  return tools;
}

function summarizeBuiltin(id: string, preset: BuiltinPresetWorkflow): WorkflowTemplateSummary {
  const slotRoles = extractSlotRoles(preset.nodes);
  const nodeTools = extractNodeTools(preset.nodes);
  return {
    id,
    source: 'builtin',
    name: preset.name,
    description: `Built-in canvas preset (${preset.nodes.length} nodes, ${slotRoles.length} input slots)`,
    tags: id.startsWith('app-creatify-') ? ['builtin', 'creatify'] : ['builtin'],
    nodeCount: preset.nodes.length,
    edgeCount: preset.edges.length,
    slotRoles,
    nodeTools,
  };
}

export function listBuiltinPresets(): WorkflowTemplateSummary[] {
  return Object.entries(PRESET_WORKFLOW_MAP).map(([id, preset]) => summarizeBuiltin(id, preset));
}

export function summarizeUserTemplate(template: WorkflowTemplate): WorkflowTemplateSummary {
  const nodes = template.nodes as unknown as Array<Record<string, unknown>>;
  return {
    id: template.id,
    source: 'user',
    name: template.name,
    description: template.description || '',
    tags: Array.isArray(template.tags) ? template.tags : [],
    nodeCount: nodes.length,
    edgeCount: template.edges.length,
    slotRoles: extractSlotRoles(nodes),
    nodeTools: extractNodeTools(nodes),
  };
}

function makeRemappedId(oldId: string): string {
  return `${oldId}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function readOrigin(args: Record<string, unknown>): { x: number; y: number } | undefined | null {
  if (args.origin === undefined) return undefined;
  if (!args.origin || typeof args.origin !== 'object' || Array.isArray(args.origin)) return null;
  const raw = args.origin as Record<string, unknown>;
  if (typeof raw.x !== 'number' || !Number.isFinite(raw.x) || typeof raw.y !== 'number' || !Number.isFinite(raw.y)) {
    return null;
  }
  return { x: raw.x, y: raw.y };
}

function resolveTemplateById(
  deps: Pick<WorkflowAgentDeps, 'templates'>,
  id: string,
): { source: WorkflowTemplateSource; name: string; description: string; tags: string[]; nodes: Array<Record<string, unknown>>; edges: Array<Record<string, unknown>> } | null {
  if (Object.hasOwn(PRESET_WORKFLOW_MAP, id)) {
    const preset = PRESET_WORKFLOW_MAP[id];
    if (!preset) return null;
    return {
      source: 'builtin',
      name: preset.name,
      description: `Built-in canvas preset (${preset.nodes.length} nodes)`,
      tags: id.startsWith('app-creatify-') ? ['builtin', 'creatify'] : ['builtin'],
      nodes: cloneJson(preset.nodes),
      edges: cloneJson(preset.edges),
    };
  }
  const user = deps.templates?.get(id) ?? null;
  if (!user) return null;
  return {
    source: 'user',
    name: user.name,
    description: user.description || '',
    tags: Array.isArray(user.tags) ? [...user.tags] : [],
    nodes: cloneJson(user.nodes as unknown as Array<Record<string, unknown>>),
    edges: cloneJson(user.edges as unknown as Array<Record<string, unknown>>),
  };
}

/**
 * Remap node IDs, edge endpoints, and `data.upstreamBindings` while normalizing
 * template coordinates to either the caller's origin or clear space to the right
 * of existing canvas nodes.
 */
export function planHostInstantiateTemplate(
  template: { nodes: readonly Record<string, unknown>[]; edges: readonly Record<string, unknown>[] },
  existingNodes: readonly { position?: { x?: number; y?: number } }[],
  explicitOrigin?: { x: number; y: number },
): {
  nodes: CanvasNode[];
  edges: Edge[];
  slotNodes: InstantiatedSlotNode[];
} {
  const sourceNodes = cloneJson(template.nodes as Array<Record<string, unknown>>);
  const sourceEdges = cloneJson(template.edges as Array<Record<string, unknown>>);

  let minTemplateX = Infinity;
  let minTemplateY = Infinity;
  for (const node of sourceNodes) {
    const pos = node.position as { x?: number; y?: number } | undefined;
    const x = typeof pos?.x === 'number' && Number.isFinite(pos.x) ? pos.x : 0;
    const y = typeof pos?.y === 'number' && Number.isFinite(pos.y) ? pos.y : 0;
    if (x < minTemplateX) minTemplateX = x;
    if (y < minTemplateY) minTemplateY = y;
  }
  if (!Number.isFinite(minTemplateX)) minTemplateX = 0;
  if (!Number.isFinite(minTemplateY)) minTemplateY = 0;

  let origin: { x: number; y: number };
  if (explicitOrigin) {
    origin = explicitOrigin;
  } else if (existingNodes.length > 0) {
    let maxExistingX = -Infinity;
    let minExistingY = Infinity;
    for (const node of existingNodes) {
      const x = typeof node.position?.x === 'number' && Number.isFinite(node.position.x) ? node.position.x : 0;
      const y = typeof node.position?.y === 'number' && Number.isFinite(node.position.y) ? node.position.y : 0;
      if (x > maxExistingX) maxExistingX = x;
      if (y < minExistingY) minExistingY = y;
    }
    origin = {
      x: (Number.isFinite(maxExistingX) ? maxExistingX : 0) + 360,
      y: Number.isFinite(minExistingY) ? minExistingY : 80,
    };
  } else {
    origin = { x: 80, y: 80 };
  }

  const idMap = new Map<string, string>();
  for (const node of sourceNodes) {
    const oldId = typeof node.id === 'string' && node.id.trim() ? node.id : 'node';
    idMap.set(oldId, makeRemappedId(oldId));
  }

  const slotNodes: InstantiatedSlotNode[] = [];
  const nodes: CanvasNode[] = sourceNodes.map((rawNode) => {
    const { parentId: _parentId, extent: _extent, selected: _selected, ...rest } = rawNode;
    const oldId = typeof rawNode.id === 'string' && rawNode.id.trim() ? rawNode.id : 'node';
    const newId = idMap.get(oldId) ?? makeRemappedId(oldId);
    const pos = rawNode.position as { x?: number; y?: number } | undefined;
    const rawX = typeof pos?.x === 'number' && Number.isFinite(pos.x) ? pos.x : 0;
    const rawY = typeof pos?.y === 'number' && Number.isFinite(pos.y) ? pos.y : 0;

    const rawData = rawNode.data && typeof rawNode.data === 'object' && !Array.isArray(rawNode.data)
      ? ({ ...(rawNode.data as Record<string, unknown>) })
      : {};

    if (rawData.upstreamBindings && typeof rawData.upstreamBindings === 'object' && !Array.isArray(rawData.upstreamBindings)) {
      const remappedBindings: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(rawData.upstreamBindings as Record<string, unknown>)) {
        remappedBindings[k] = typeof v === 'string' && idMap.has(v) ? idMap.get(v) : v;
      }
      rawData.upstreamBindings = remappedBindings;
    }

    if (rawData.isSlot === true) {
      slotNodes.push({
        id: newId,
        slotRole: typeof rawData.slotRole === 'string' ? rawData.slotRole : '',
        label: typeof rawData.label === 'string' ? rawData.label : newId,
        materialType: typeof rawData.materialType === 'string' ? rawData.materialType : (typeof rawData.type === 'string' ? rawData.type : 'unknown'),
      });
    }

    return {
      ...rest,
      id: newId,
      type: typeof rest.type === 'string' ? rest.type : 'material',
      selected: false,
      position: {
        x: origin.x + (rawX - minTemplateX),
        y: origin.y + (rawY - minTemplateY),
      },
      data: rawData,
    } as CanvasNode;
  });

  const edges: Edge[] = [];
  for (const rawEdge of sourceEdges) {
    const oldSource = typeof rawEdge.source === 'string' ? rawEdge.source : '';
    const oldTarget = typeof rawEdge.target === 'string' ? rawEdge.target : '';
    const source = idMap.get(oldSource);
    const target = idMap.get(oldTarget);
    if (!source || !target) continue;
    const oldEdgeId = typeof rawEdge.id === 'string' && rawEdge.id.trim() ? rawEdge.id : `${source}_${target}`;
    edges.push({
      ...rawEdge,
      id: makeRemappedId(oldEdgeId),
      source,
      target,
    } as Edge);
  }

  return { nodes, edges, slotNodes };
}

export function createWorkflowTemplatesTool(deps: WorkflowAgentDeps): AgentToolSpec {
  return {
    name: 'workflow_templates',
    description: 'Manage 10 built-in DAG presets and saved canvas templates (delete needs confirm=true).',
    parameters: objectParams({
      action: { type: 'string', enum: ['list', 'get', 'instantiate', 'save', 'delete'], description: 'Default list' },
      source: { type: 'string', enum: ['all', 'builtin', 'user'], description: 'List filter' },
      query: { type: 'string', description: 'Search keyword' },
      limit: { type: 'integer', description: '1-50' },
      template_id: { type: 'string', description: 'Template id' },
      workspace_id: { type: 'string', description: 'Canvas id' },
      create_workspace: { type: 'boolean', description: 'New canvas' },
      workspace_name: { type: 'string', description: 'Canvas name' },
      origin: {
        type: 'object',
        description: '{x,y}',
        properties: { x: { type: 'number' }, y: { type: 'number' } },
        required: ['x', 'y'],
        additionalProperties: false,
      },
      name: { type: 'string', description: 'Save name' },
      description: { type: 'string', description: 'Save note' },
      tags: { type: 'array', items: { type: 'string' }, description: 'Save tags' },
      node_ids: { type: 'array', items: { type: 'string' }, description: 'Save subset' },
      confirm: { type: 'boolean', description: 'Delete guard' },
    }),
    output: jsonOut,
    async execute(args, exec) {
      const action = readString(args, 'action') ?? 'list';
      const sessionContext = extractSessionContext(exec);
      const resolveOpts = {
        getActiveView: deps.getActiveView,
        projectStore: deps.projectStore,
        sessionPageStore: deps.sessionPageStore,
        assetsStore: deps.assetsStore,
        fetchLibraryDetail: deps.fetchLibraryDetail,
        resolveSessionWorkspaceDir: deps.resolveSessionWorkspaceDir,
        sessionContext,
      };

      if (action === 'list') {
        const source = readString(args, 'source') ?? 'all';
        if (source !== 'all' && source !== 'builtin' && source !== 'user') {
          return errorBody('invalid-args', 'source must be all, builtin, or user');
        }
        if (args.limit !== undefined && (!Number.isInteger(args.limit) || (args.limit as number) < 1 || (args.limit as number) > MAX_LIMIT)) {
          return errorBody('invalid-limit', `limit must be an integer between 1 and ${MAX_LIMIT}`);
        }
        const limit = (args.limit as number | undefined) ?? DEFAULT_LIMIT;
        const builtins = listBuiltinPresets();
        const users = (deps.templates?.list() ?? []).map(summarizeUserTemplate);
        const pool = source === 'builtin'
          ? builtins
          : (source === 'user' ? users : [...builtins, ...users]);
        const query = readString(args, 'query') ?? '';
        const ranked = query
          ? rankCatalogItems(pool, query, {
              getFields: (item) => [
                { text: item.name, weight: 6 },
                { text: item.id, weight: 4 },
                { text: item.tags.join(' '), weight: 4 },
                { text: item.slotRoles.join(' '), weight: 3 },
                { text: item.nodeTools.join(' '), weight: 2.5 },
                { text: item.description, weight: 2 },
              ],
            }).map((entry) => entry.item)
          : pool;
        const items = ranked.slice(0, limit);
        return {
          ok: true,
          action: 'list',
          total: ranked.length,
          items,
          ...(ranked.length === 0
            ? {
                facets: {
                  sources: [
                    { id: 'builtin', count: builtins.length },
                    { id: 'user', count: users.length },
                  ],
                },
              }
            : {}),
        };
      }

      if (action === 'get') {
        const templateId = readString(args, 'template_id');
        if (!templateId || !isValidTemplateId(templateId)) {
          return errorBody('invalid-template-id', 'template_id must be a valid alphanumeric identifier');
        }
        const found = resolveTemplateById(deps, templateId);
        if (!found) {
          return errorBody('template-not-found', `workflow template "${templateId}" not found`);
        }
        return {
          ok: true,
          action: 'get',
          template: {
            id: templateId,
            source: found.source,
            name: found.name,
            description: found.description,
            tags: found.tags,
            nodeCount: found.nodes.length,
            edgeCount: found.edges.length,
            slotRoles: extractSlotRoles(found.nodes),
            nodes: found.nodes,
            edges: found.edges,
          },
        };
      }

      if (action === 'instantiate') {
        const templateId = readString(args, 'template_id');
        if (!templateId || !isValidTemplateId(templateId)) {
          return errorBody('invalid-template-id', 'template_id must be a valid alphanumeric identifier');
        }
        const origin = readOrigin(args);
        if (origin === null) {
          return errorBody('invalid-args', 'origin must be an object with finite numeric x and y');
        }
        const found = resolveTemplateById(deps, templateId);
        if (!found) {
          return errorBody('template-not-found', `workflow template "${templateId}" not found`);
        }

        let workspaceId: string;
        let createdWorkspace = false;
        let createdWorkspaceName: string | undefined;
        let existingNodes: readonly { position?: { x?: number; y?: number } }[] = [];
        if (args.create_workspace === true) {
          const wsName = readString(args, 'workspace_name') ?? found.name;
          if (wsName.length > MAX_TEMPLATE_NAME_LENGTH) {
            return errorBody('invalid-args', `workspace_name must be at most ${MAX_TEMPLATE_NAME_LENGTH} characters`);
          }
          try {
            const created = deps.store.create(wsName);
            workspaceId = created.id;
            createdWorkspace = true;
            createdWorkspaceName = created.name;
            existingNodes = created.nodes;
          } catch (err) {
            return errorBody('workspace-create-failed', err instanceof Error ? err.message : String(err));
          }
        } else {
          const target = resolveTargetWorkspaceId(deps.store, args, resolveOpts);
          if ('error' in target) return target;
          workspaceId = target.workspaceId;
          const snap = withWorkspace(deps.store, workspaceId, (s) => s);
          if ('error' in snap) return snap;
          existingNodes = snap.nodes;
        }

        const planned = planHostInstantiateTemplate(found, existingNodes, origin);
        const mutation = mutateWorkspaceGraph(
          deps.store,
          workspaceId,
          { addNodes: planned.nodes, addEdges: planned.edges },
          mutationContext(deps),
        );
        if (!mutation.ok) {
          if (createdWorkspace) {
            try {
              deps.store.remove(workspaceId);
            } catch (err) {
              console.debug('[omnimux-workflow] failed to rollback orphan workspace:', workspaceId, err instanceof Error ? err.message : String(err));
            }
          }
          return {
            error: mutation.error,
            message: mutation.message,
            ...(mutation.reasonCode ? { reasonCode: mutation.reasonCode } : {}),
          };
        }

        if (createdWorkspace) {
          await bindCanvasWorkspaceProject(deps, workspaceId, createdWorkspaceName, sessionContext);
        }

        return {
          ok: true,
          action: 'instantiate',
          templateId,
          source: found.source,
          workspaceId,
          version: mutation.snapshot.version,
          addedNodeIds: planned.nodes.map((n) => n.id),
          addedEdgeIds: planned.edges.map((e) => e.id),
          slotNodes: planned.slotNodes,
          next_steps: planned.slotNodes.length > 0
            ? ['Populate input slot nodes via workflow_node_update before calling workflow_run.']
            : ['Review graph via workflow_snapshot and execute with workflow_run when ready.'],
        };
      }

      if (action === 'save') {
        if (!deps.templates) {
          return errorBody('templates-unavailable', 'TemplateStore is not mounted');
        }
        const name = readString(args, 'name');
        if (!name || name.length > MAX_TEMPLATE_NAME_LENGTH) {
          return errorBody('invalid-args', `name is required and must be at most ${MAX_TEMPLATE_NAME_LENGTH} characters`);
        }
        const target = resolveTargetWorkspaceId(deps.store, args, resolveOpts);
        if ('error' in target) return target;
        const snapshot = withWorkspace(deps.store, target.workspaceId, (s) => s);
        if ('error' in snapshot) return snapshot;

        let selectedNodes = snapshot.nodes;
        if (args.node_ids !== undefined) {
          if (!Array.isArray(args.node_ids) || args.node_ids.some((id) => typeof id !== 'string' || !id.trim())) {
            return errorBody('invalid-args', 'node_ids must be an array of non-empty node id strings');
          }
          const wanted = new Set(args.node_ids.map((id) => (id as string).trim()));
          const byId = new Map(snapshot.nodes.map((n) => [n.id, n]));
          for (const id of wanted) {
            if (!byId.has(id)) {
              return errorBody('node-not-found', `node "${id}" not found in workspace "${target.workspaceId}"`);
            }
          }
          selectedNodes = snapshot.nodes.filter((n) => wanted.has(n.id));
        }

        if (selectedNodes.length < 2) {
          return errorBody('invalid-template', '模板至少需要 2 个节点');
        }
        const nodeIdSet = new Set(selectedNodes.map((n) => n.id));
        const selectedEdges = snapshot.edges.filter((e) => nodeIdSet.has(e.source) && nodeIdSet.has(e.target));
        const cleanedNodes = cloneJson(selectedNodes).map((node) => {
          const rawData = node.data && typeof node.data === 'object' && !Array.isArray(node.data)
            ? ({ ...(node.data as Record<string, unknown>) })
            : null;
          if (!rawData?.upstreamBindings || typeof rawData.upstreamBindings !== 'object' || Array.isArray(rawData.upstreamBindings)) {
            return node;
          }
          const keptBindings: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(rawData.upstreamBindings as Record<string, unknown>)) {
            if (typeof v !== 'string' || nodeIdSet.has(v)) keptBindings[k] = v;
          }
          if (Object.keys(keptBindings).length > 0) {
            rawData.upstreamBindings = keptBindings;
          } else {
            delete rawData.upstreamBindings;
          }
          return { ...node, data: rawData };
        });
        const tags = Array.isArray(args.tags)
          ? args.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0).map((t) => t.trim())
          : undefined;
        const description = readString(args, 'description') ?? '';
        const saved = deps.templates.save({
          name,
          description,
          ...(tags ? { tags } : {}),
          nodes: cleanedNodes as unknown as WorkflowTemplate['nodes'],
          edges: cloneJson(selectedEdges) as unknown as WorkflowTemplate['edges'],
        });
        return {
          ok: true,
          action: 'save',
          template: summarizeUserTemplate(saved),
        };
      }

      if (action === 'delete') {
        const templateId = readString(args, 'template_id');
        if (!templateId || !isValidTemplateId(templateId)) {
          return errorBody('invalid-template-id', 'template_id must be a valid alphanumeric identifier');
        }
        if (Object.hasOwn(PRESET_WORKFLOW_MAP, templateId)) {
          return errorBody('cannot-delete-builtin', 'Built-in workflow presets cannot be deleted.');
        }
        if (args.confirm !== true) {
          return errorBody('confirmation-required', 'Deleting a saved workflow template requires confirm: true.');
        }
        if (!deps.templates) {
          return errorBody('templates-unavailable', 'TemplateStore is not mounted');
        }
        const deleted = deps.templates.delete(templateId);
        if (!deleted) {
          return errorBody('template-not-found', `workflow template "${templateId}" not found`);
        }
        return { ok: true, action: 'delete', templateId };
      }

      return errorBody('invalid-args', 'action must be list, get, instantiate, save, or delete');
    },
  };
}
