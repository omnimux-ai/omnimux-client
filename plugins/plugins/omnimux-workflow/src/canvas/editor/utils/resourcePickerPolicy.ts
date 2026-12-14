/**
 * ResourcePicker 纯策略入口：统一重导出画布资源列举、过滤、MIME 映射与提交计划（L4 外观）。
 * 无 React 依赖，供 node:test 直接断言；本地文件导入字段构建委托给 resourcePickerImport（内部调用 buildImportedMediaData）。
 *
 * 提交计划必须只包含 gateway 能一次放行的 mutation（全有或全无），
 * 因此非法连线 / 已连接节点在子模块预筛，避免整批被拒。
 */

export {
  canvasResourceDisplayName,
  evaluateResourcePickerAvailability,
  filterCanvasResources,
  formatFileSize,
  mimeToMaterialType,
  pickerCandidateAvailability,
  pickerReasonKey,
  updatePickerLocalDrafts,
  type CanvasResourceItem,
  type ImportFileDraft,
  type LocalFileDraft,
  type ProjectFileDraft,
  type ResourcePickerCommitInput,
  type ResourcePickerCommitPlan,
  type ResourcePickerMode,
  type ResourcePickerRejection,
  type ResourcePickerReplaceCommitInput,
  type ResourcePickerTab,
  type ResourcePickerView,
  type ResourceTypeFilter,
} from './resourcePickerShared.ts';
export {
  planImportNodeFill,
  planStandaloneImportNodes,
} from './resourcePickerImport.ts';
export {
  acceptsPickerFile,
  resourcePickerContextKey,
  resourcePickerReferenceGroup,
  resourcePickerSlot,
  routePickerReferences,
  usesQualifiedResourcePicker,
  validatesNamedPickerSelection,
} from './resourcePickerLayout.ts';
export {
  checkNamedPickerSelection,
  namedPickerState,
  openNamedPicker,
  planNamedPickerMutation,
} from './resourcePickerNamed.ts';
export {
  planResourcePickerCommit,
  planResourcePickerReplaceCommit,
} from './resourcePickerCommit.ts';
export {
  listCanvasResources,
  planPickerSelectionMutation,
} from './resourcePickerSelection.ts';
