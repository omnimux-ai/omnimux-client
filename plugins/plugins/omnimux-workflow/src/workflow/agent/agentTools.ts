/**
 * Agent tool seats (M5): registers the workflow canvas tools on the cordis
 * `tools` seat plus the `workflow:ops` systemPrompt section, following the
 * proven omnimux-assets plugin pattern (ctx.tools.register + JSON-Schema
 * params + {error, message} error envelopes).
 *
 * Tools use the same Host stores and execution manager as the HTTP routes.
 * Graph mutations share the GraphMutator validation and optimistic locking.
 * The registration list below includes workspace, execution, graph, table,
 * and director tools.
 *
 * Expected failures are RETURNED as { error, message } objects (never thrown)
 * so the wire shape is deterministic regardless of how the host surfaces
 * tool exceptions.
 */

import { createDirectorTools } from './directorTools.ts';
import {
  createCanvasWriteTableNodeTool,
  createCanvasGetTableNodeTool,
} from './tableTools.ts';
import {
  createWorkflowListTool,
  createWorkflowRunTool,
  createWorkflowSnapshotTool,
} from './agentReadTools.ts';
import { createWorkflowPageTool } from './agentPageTools.ts';
import {
  createWorkflowCreateTool,
  createWorkflowNodeAddTool,
  createWorkflowNodeUpdateTool,
  createWorkflowNodeRemoveTool,
  createWorkflowGraphMutateTool,
} from './agentWriteTools.ts';
import {
  createWorkflowConnectTool,
  createWorkflowDisconnectTool,
  createWorkflowExecutionControlTool,
} from './agentControlTools.ts';
import { createWorkflowTemplatesTool } from './templateTools.ts';
import {
  type AgentSeatContext,
  type AgentToolSpec,
  sanitizeLosslessJson,
} from './agentToolShared.ts';
import { createDomainGatedPromptText } from '../../../lib/host-kit.js';
import type { WorkflowAgentDeps } from './agentToolShared.ts';

export type {
  AgentToolSpec,
  ToolsSeat,
  SystemPromptSeat,
  AgentSeatContext,
  WorkflowAgentDeps,
} from './agentToolShared.ts';
export { DEFAULT_RUN_WAIT_TIMEOUT_MS } from './agentToolShared.ts';

const WORKFLOW_PROMPT = `This workspace may mount the OmniMux workflow canvas (omnimux-workflow): a creative canvas where the user builds node DAGs (text/image/video/audio material nodes) and executes them through the OmniMux generation gateway.

Workspace targeting (CRITICAL):
1. Project folders own the list of creation pages; each session independently binds its own creation page.
2. When workspace_id is omitted, tools target this session's Host-bound creation page (falling back to session-scoped ui_context, then project default).
3. Use workflow_page (list / current / switch / create / rename / delete) to inspect or change this session's creation page without disturbing other sessions; delete requires confirm=true and moves the page to Trash (last page cannot be deleted). Check otherSessionIds to avoid editing the same page another active session is working on unless intentional.
4. An explicit workspace_id in the user request overrides the bound page (validated against the current project).
5. Do NOT call workflow_list merely to rediscover the current canvas. Never invent node/edge ids — read workflow_snapshot (include_nodes=true) before editing an existing graph.

Reading: workflow_snapshot returns the workspace graph and can list the published video group choices for one node with node_id. workflow_run starts an execution (full or subset with node_ids). Pass the returned executionId as execution_id to check or wait for the same run. For a wait timeout, keep following that execution_id without starting a new run.
Editing: workflow_create makes a new empty canvas; workflow_graph_mutate atomically applies batches of add/update/remove nodes and edges (use ref_id to wire newly added nodes in one commit, operation_id for safe retries, expected_node_hashes for entity conflict checks, and server-side collision-free placement). Single-entity tools: workflow_node_add, workflow_node_update (merges partial params; pass null to delete a key; set_media/relink on media nodes), workflow_node_remove (edges cascade), workflow_connect / workflow_disconnect. Multiple agents and the open UI can safely edit the same canvas concurrently via entity-level merge and live SSE updates; always use workflow tools rather than editing canvas JSON files directly. Write tools fail with a structured error (invalid-args / no-current-workspace / node-not-found / entity_conflict / operation_id_conflict / mutation-rejected with reasonCode like cycle or type_contract) — fix the arguments and retry.
To change the start image in an ordered reference slot, read workflow_snapshot with include_nodes=true. In workflow_node_update, send patch.swap_reference_images alone with the slot name, the current start image edge as first_edge_id, and the image to move to the start as second_edge_id. Refresh the snapshot on input_changed before deciding whether to swap.
Control: workflow_execution_control pauses / resumes / cancels a live execution by executionId (from workflow_run).
Templates: use workflow_templates (list / get / instantiate / save / delete) to search the 10 built-in DAG presets and user-saved canvas templates or instantiate one directly onto a canvas; delete requires confirm=true.
When the user mentions a canvas, a workflow, nodes, or asks to run/analyze/modify their graph, use these tools instead of guessing. Executions stream live progress on the canvas (SSE, pause/resume/cancel available there). Generation goes through the OmniMux hub seams when available (mock gateway offline) — never invent results: report what the tools return, including per-node errors like [omnimux:<code>].`;

/**
 * Register the canvas tools and workflow:ops system prompt. The Host always
 * supplies directorHost. Standalone callers may omit it to exclude the
 * director tool. Returns a disposer for the registered seats.
 */
export function registerWorkflowAgentSeats(
  ctx: AgentSeatContext,
  deps: WorkflowAgentDeps,
): () => void {
  const disposers: Array<() => void> = [];

  const tools = ctx.tools;
  if (tools && typeof tools.register === 'function') {
    const specs = [
      createWorkflowListTool(deps),
      createWorkflowPageTool(deps),
      createWorkflowRunTool(deps),
      createWorkflowSnapshotTool(deps),
      createWorkflowCreateTool(deps),
      createWorkflowNodeAddTool(deps),
      createWorkflowNodeUpdateTool(deps),
      createWorkflowNodeRemoveTool(deps),
      createWorkflowGraphMutateTool(deps),
      createWorkflowConnectTool(deps),
      createWorkflowDisconnectTool(deps),
      createWorkflowExecutionControlTool(deps),
      createWorkflowTemplatesTool(deps),
      createCanvasWriteTableNodeTool(deps),
      createCanvasGetTableNodeTool(deps),
      ...(deps.directorHost ? createDirectorTools({ ...deps, host: deps.directorHost, operations: deps.directorOperations }) : []),
    ];
    for (const spec of specs) {
      const origExecute = spec.execute;
      const wrappedSpec: AgentToolSpec = {
        ...spec,
        async execute(args: Record<string, unknown>, exec?: unknown) {
          const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
          const result = await origExecute(safeArgs, exec);
          return sanitizeLosslessJson(result);
        },
      };
      const dispose = tools.register(wrappedSpec);
      if (typeof dispose === 'function') disposers.push(dispose as () => void);
    }
  }

  const systemPrompt = ctx.systemPrompt;
  if (systemPrompt && typeof systemPrompt.section === 'function') {
    // order 60: after the assets plugin's assets:ops (50) — canvas tools
    // complement, never collide with, the assets seats.
    const dispose = systemPrompt.section({
      name: 'workflow:ops',
      order: 60,
      text: createDomainGatedPromptText(ctx as { get?: (name: string) => unknown }, 'workflow', WORKFLOW_PROMPT),
    });
    if (typeof dispose === 'function') disposers.push(dispose as () => void);
  }

  return () => {
    for (const dispose of disposers) dispose();
  };
}

/** Exposed for tests: the prompt section name/order (assertion targets). */
export const WORKFLOW_PROMPT_SECTION = { name: 'workflow:ops', order: 60 } as const;
