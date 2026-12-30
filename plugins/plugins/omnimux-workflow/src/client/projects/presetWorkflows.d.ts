export interface BuiltinPresetWorkflow {
  name: string;
  nodes: Array<Record<string, unknown>>;
  edges: Array<Record<string, unknown>>;
}

export const PRESET_WORKFLOW_MAP: Readonly<Record<string, BuiltinPresetWorkflow>>;
