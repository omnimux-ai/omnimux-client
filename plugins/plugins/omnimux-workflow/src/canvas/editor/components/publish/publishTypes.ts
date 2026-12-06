/**
 * plugins/omnimux-workflow/src/canvas/editor/components/publish/publishTypes.ts
 *
 * Types for the Workflow-to-App publishing wizard and topology analysis.
 * Aligned with docs/contracts/workflow-app-boundary.md & ai-app-ui-spec.md
 */

/** Top-level category for OmniMux AI applications: strictly video | image | audio */
export type ApplicationCategory = 'video' | 'image' | 'audio';

/** 9 Standard Universal Form Widgets */
export type FormWidgetType =
  | 'media-extractor'   // Compound social media video/link extractor + drag-and-drop
  | 'media-uploader'    // Pure media asset drag-and-drop uploader
  | 'input-text'        // 40px Single-line text input
  | 'textarea'          // 80px Multi-line text area (fixed height, resize: none)
  | 'select-single'     // 398px Full-width single-column dropdown (no native select)
  | 'select-grid-pair'  // Dual-column dropdown pair (195px + 8px gap + 195px = 398px)
  | 'ratio-cards'       // Aspect ratio option cards (9:16, 16:9, 1:1, 4:3)
  | 'slider-range'      // Numeric range slider with dual cursor support
  | 'switch-boolean';   // Boolean toggle switch

/** Mapping type between form field and workflow execution slot / parameter */
export type FieldMappingType = 'text' | 'param' | 'slot' | 'media';

/**
 * Wizard grouping for a publishing candidate.
 * `asset` / `text` are user-provided content; `config` is a generation parameter
 * the publisher either opens up or keeps fixed.
 */
export type InputGroupId = 'asset' | 'text' | 'config';

/** A field the publisher kept fixed: executed with the author value, hidden from consumers */
export interface FixedFieldSummaryEntry {
  key: string;
  nodeId: string;
  label: string;
  value: string;
  group: InputGroupId;
}

/** Field mapping descriptor for binding form schema keys to workflow nodes */
export interface FieldMappingEntry {
  nodeId: string;
  targetField: string; // e.g. 'prompt', 'content', 'mediaUrl', 'params.aspectRatio', 'slot:prompt'
  mappingType: FieldMappingType;
  widget: FormWidgetType;
  label?: string;
  required?: boolean;
  defaultValue?: unknown;
  description?: string;
  options?: Array<{ label: string; value: unknown }>;
}

/** Supported JSON Schema primitive types */
export type JsonSchemaPrimitiveType = 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object';

/** Property definition within Restricted JSON Schema Draft-07 subset */
export interface FormPropertySchema {
  type: JsonSchemaPrimitiveType;
  title?: string;
  description?: string;
  default?: unknown;
  enum?: (string | number | boolean)[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  items?: FormPropertySchema;
  minItems?: number;
  maxItems?: number;
  properties?: Record<string, FormPropertySchema>;
  required?: string[];
  additionalProperties?: false;
  // UI widget hint
  widget?: FormWidgetType;
  placeholder?: string;
  options?: Array<{ label: string; value: unknown }>;
}

/** Restricted JSON Schema Draft-07 root schema */
export interface RestrictedJsonSchema {
  type: 'object';
  properties: Record<string, FormPropertySchema>;
  required: string[];
  additionalProperties: false;
}

/** Showcase display mode */
export type ShowcaseMode = 'carousel' | 'gallery' | 'comparison';

/** Single asset displayed in the showcase */
export interface ShowcaseItem {
  id: string;
  title?: string;
  mediaType: ApplicationCategory;
  mediaUrl: string;
  posterUrl?: string;
  aspectRatio?: string;
  durationSeconds?: number;
}

/** Showcase configuration */
export interface ShowcaseConfig {
  mode: ShowcaseMode;
  items: ShowcaseItem[];
}

/** Application metadata */
export interface ApplicationMetadata {
  name: string;
  category: ApplicationCategory;
  description?: string;
  iconSvg: string;
  coverUrl?: string;
}

/** Workflow binding specification */
export interface WorkflowBinding {
  workspaceId: string;
  workflowHash: string;
  snapshot: {
    nodes: unknown[];
    edges: unknown[];
  };
  /**
   * 发布时画布所属项目 id（项目页「AI应用」卡片的「编辑」定位依据）。
   * 旧记录可能没有该字段，消费端按 workspaceId 反查兜底。
   */
  projectId?: string;
  /**
   * 发布时被收敛的工作流组节点 id。snapshot 只含组内子节点（组节点被
   * childIdsOfGroup 排除），组身份只能靠这里显式落盘。
   */
  sourceGroupId?: string;
}

/**
 * Universal Application Manifest (v1.0)
 *
 * Defines the immutable contract for an AI Application published from an OmniMux Workflow.
 */
export interface ApplicationManifest {
  appId: string;
  version: string;
  /** v1.0 remains readable; new publishes write v1.1 with publishPlan/verification. */
  schemaVersion: '1.0' | '1.1';
  createdAt: string;
  metadata: ApplicationMetadata;
  workflowBinding: WorkflowBinding;
  formSchema: RestrictedJsonSchema;
  fieldMappings: Record<string, FieldMappingEntry>;
  showcase: ShowcaseConfig;
  demoSnapshot: Record<string, unknown>;
  /** Optional author-fixed field summary; absent on manifests published before this field existed */
  fixedFields?: FixedFieldSummaryEntry[];
  /** v1.1: auto-derived publish contract. */
  publishPlan?: PublishPlan;
  /** v1.1: last successful group execution used to publish. */
  verification?: PublishVerification;
}

/** Output type declared by a node capability. */
export type PublishOutputType = 'text' | 'image' | 'video' | 'audio' | 'table';

export interface PublishWorkflow {
  workflowId: string;
  nodeIds: string[];
  entryNodeIds: string[];
  outputNodeIds: string[];
}

export interface PublishInput {
  key: string;
  workflowId: string;
  nodeId: string;
  capabilityId: string;
  slotId: string;
  widget: FormWidgetType;
  required: boolean;
  label: string;
  sampleValue?: unknown;
}

export interface PublishOutput {
  workflowId: string;
  nodeId: string;
  capabilityId: string;
  outputType: PublishOutputType;
  artifact?: {
    url?: string;
    text?: string;
    mimeType?: string;
    durationSec?: number;
  };
}

export interface PublishPlan {
  groupId: string;
  workflows: PublishWorkflow[];
  inputs: PublishInput[];
  outputs: PublishOutput[];
  graphHash: string;
}

export interface PublishVerification {
  executionId: string;
  graphHash: string;
  completedAt: string;
  nodeStatuses: Record<string, 'completed'>;
  outputs: PublishOutput[];
  simulated: false;
}

/** Minimal interface representing a canvas node */
export interface FlowNodeLike {
  id: string;
  type?: string;
  data?: Record<string, unknown>;
}
