/**
 * Pure deterministic graph validator for workflow canvas snapshots.
 * Performs zero LLM calls and zero filesystem/network I/O.
 */

import { MATERIAL_TYPES, resolveNodeKind } from '../../shared/graph/materialNode.ts';
import type { CanvasWorkspaceSnapshot } from '../../shared/canvasTypes.ts';

const MATERIAL_TYPE_SET = new Set<string>(MATERIAL_TYPES);

export interface WorkflowDiagnosticIssue {
  severity: 'error' | 'warning';
  code:
    | 'duplicate-node-id'
    | 'invalid-edge-reference'
    | 'dangling-edge-source'
    | 'dangling-edge-target'
    | 'graph-cycle'
    | 'orphan-node'
    | 'missing-generation-input'
    | 'missing-generation-model';
  nodeId?: string;
  edgeId?: string;
  message: string;
  remediation: string;
}

export interface WorkflowDiagnosticsReport {
  ok: boolean;
  issueCount: number;
  errorCount: number;
  warningCount: number;
  issues: WorkflowDiagnosticIssue[];
}

function readTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function hasGenerationInput(data: Record<string, unknown>, incomingCount: number): boolean {
  if (incomingCount > 0) return true;
  for (const key of ['prompt', 'content', 'text', 'instruction', 'script']) {
    if (readTrimmedString(data[key])) return true;
  }
  const params = data.params && typeof data.params === 'object' ? (data.params as Record<string, unknown>) : null;
  if (params) {
    for (const key of ['prompt', 'content', 'text', 'speech']) {
      if (readTrimmedString(params[key])) return true;
    }
  }
  return false;
}

function hasGenerationModel(data: Record<string, unknown>): boolean {
  if (readTrimmedString(data.model) || readTrimmedString(data.modelId)) return true;
  const params = data.params && typeof data.params === 'object' ? (data.params as Record<string, unknown>) : null;
  if (params && (readTrimmedString(params.model) || readTrimmedString(params.modelId))) return true;
  return false;
}

export function diagnoseWorkflowWorkspace(workspace: Pick<CanvasWorkspaceSnapshot, 'nodes' | 'edges'>): WorkflowDiagnosticsReport {
  const issues: WorkflowDiagnosticIssue[] = [];
  const nodes = Array.isArray(workspace.nodes) ? workspace.nodes : [];
  const edges = Array.isArray(workspace.edges) ? workspace.edges : [];

  const nodeIds = new Set<string>();
  const duplicateIds = new Set<string>();
  for (const node of nodes) {
    const id = readTrimmedString(node?.id);
    if (!id) continue;
    if (nodeIds.has(id)) {
      if (!duplicateIds.has(id)) {
        duplicateIds.add(id);
        issues.push({
          severity: 'error',
          code: 'duplicate-node-id',
          nodeId: id,
          message: `Duplicate node ID "${id}" detected`,
          remediation: 'Remove or recreate the duplicate node so every node has a unique ID.',
        });
      }
      continue;
    }
    nodeIds.add(id);
  }

  const incoming = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  for (const id of nodeIds) {
    incoming.set(id, 0);
    outgoing.set(id, []);
  }

  for (const edge of edges) {
    const edgeId = readTrimmedString(edge?.id) || undefined;
    const source = readTrimmedString(edge?.source);
    const target = readTrimmedString(edge?.target);
    if (!source || !target) {
      issues.push({
        severity: 'error',
        code: 'invalid-edge-reference',
        ...(edgeId ? { edgeId } : {}),
        message: `Edge ${edgeId ?? '(unnamed)'} has an empty source or target reference`,
        remediation: 'Reconnect or delete this edge via workflow_disconnect.',
      });
      continue;
    }
    const hasSource = nodeIds.has(source);
    const hasTarget = nodeIds.has(target);
    if (!hasSource) {
      issues.push({
        severity: 'error',
        code: 'dangling-edge-source',
        ...(edgeId ? { edgeId } : {}),
        nodeId: source,
        message: `Edge ${edgeId ?? `${source}->${target}`} references missing source node "${source}"`,
        remediation: 'Remove the dangling edge or restore the missing source node.',
      });
    }
    if (!hasTarget) {
      issues.push({
        severity: 'error',
        code: 'dangling-edge-target',
        ...(edgeId ? { edgeId } : {}),
        nodeId: target,
        message: `Edge ${edgeId ?? `${source}->${target}`} references missing target node "${target}"`,
        remediation: 'Remove the dangling edge or restore the missing target node.',
      });
    }
    if (hasSource && hasTarget) {
      outgoing.get(source)!.push(target);
      incoming.set(target, (incoming.get(target) ?? 0) + 1);
    }
  }

  // Kahn's topological sort for deterministic directed cycle detection.
  const inDegree = new Map(incoming);
  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }
  let visited = 0;
  while (queue.length > 0) {
    const current = queue.shift()!;
    visited += 1;
    for (const next of outgoing.get(current) ?? []) {
      const updated = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, updated);
      if (updated === 0) queue.push(next);
    }
  }
  if (visited < nodeIds.size) {
    const cyclic = [...inDegree.entries()].filter(([, deg]) => deg > 0).map(([id]) => id).sort();
    issues.push({
      severity: 'error',
      code: 'graph-cycle',
      message: `Directed cycle detected involving node(s): ${cyclic.join(', ')}`,
      remediation: 'Break the feedback edge with workflow_disconnect so the execution graph is a DAG.',
    });
  }

  const seenForDiagnostics = new Set<string>();
  for (const node of nodes) {
    const id = readTrimmedString(node?.id);
    if (!id || !nodeIds.has(id) || seenForDiagnostics.has(id)) continue;
    seenForDiagnostics.add(id);
    const data = (node.data && typeof node.data === 'object' ? node.data : {}) as Record<string, unknown>;
    const inCount = incoming.get(id) ?? 0;
    const outCount = (outgoing.get(id) ?? []).length;
    const nodeType = readTrimmedString(node?.type);
    const materialType = readTrimmedString(data.materialType);
    // Only material nodes (or legacy untyped nodes carrying a known materialType)
    // participate in generate-node diagnostics; table/director/group/note/comment do not.
    const isMaterialNode = nodeType === 'material' || (nodeType === '' && MATERIAL_TYPE_SET.has(materialType));
    const isGenerate = isMaterialNode && resolveNodeKind(data) === 'generate';
    const isOutput = nodeType === 'output' || ((nodeType === '' || nodeType === 'material') && materialType === 'output');

    if ((isGenerate || isOutput) && inCount === 0 && outCount === 0 && nodeIds.size > 1) {
      issues.push({
        severity: 'warning',
        code: 'orphan-node',
        nodeId: id,
        message: `Node "${id}" is disconnected from all other nodes`,
        remediation: 'Connect it to upstream/downstream nodes or remove unused nodes before running.',
      });
    }
    if (isGenerate) {
      if (!hasGenerationInput(data, inCount)) {
        issues.push({
          severity: 'warning',
          code: 'missing-generation-input',
          nodeId: id,
          message: `Generate node "${id}" has no prompt text and no incoming edge`,
          remediation: 'Set a prompt on the node or connect an upstream text/reference node.',
        });
      }
      if (!hasGenerationModel(data)) {
        const isVideo = data.materialType === 'video';
        issues.push({
          severity: 'warning',
          code: 'missing-generation-model',
          nodeId: id,
          message: `Generate node "${id}" has no explicit model configured`,
          remediation: isVideo
            ? 'Specify a valid video model from workflow_snapshot(node_id=...) before running.'
            : 'Specify a valid model from omnimux_models_list before running.',
        });
      }
    }
  }

  const errorCount = issues.filter((item) => item.severity === 'error').length;
  const warningCount = issues.filter((item) => item.severity === 'warning').length;
  return {
    ok: errorCount === 0,
    issueCount: issues.length,
    errorCount,
    warningCount,
    issues,
  };
}
