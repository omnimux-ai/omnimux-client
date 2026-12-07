import type React from 'react';
import { toast } from '../../../../ui';
import zh from '../../../../i18n/dict.zh';
import type { AssetItem, CanvasNodeItem, ViewMode } from '../types';
import type { DrawerTranslateFn, PromptRequest } from './assetsImportService';
import { formatMediaDuration, normalizeWorkflowMediaUrl } from '../../../utils/nodeToolbarLogic.ts';

const defaultDrawerT: DrawerTranslateFn = (key) => (zh as Record<string, string>)[key] ?? key;

export interface ConfirmRequest {
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
}

export type PromptRequester = (req: PromptRequest) => Promise<string | null>;
export type ConfirmRequester = (req: ConfirmRequest) => Promise<boolean>;

export interface ItemPathCandidate {
  name: string;
  real_path?: string;
  relative_path?: string;
}

export function itemPath(item: ItemPathCandidate): string {
  if (item.relative_path) return item.relative_path;
  if (item.real_path) return item.real_path;
  return item.name;
}

export function revealInFinder(item: ItemPathCandidate): void {
  const path = itemPath(item);
  navigator.clipboard?.writeText(path);
  window.dispatchEvent(
    new CustomEvent('omnimux:reveal-in-finder', { detail: { path, name: item.name } }),
  );
  toast.success(`已复制路径，可在访达中定位：${path}`);
}

export interface ConversationItemCandidate {
  id?: string;
  name: string;
  previewUrl?: string;
  real_path?: string;
  relative_path?: string;
  type?: string;
  materialType?: string;
  duration?: string | number;
  prompt?: string;
  textPreview?: string;
  content?: string;
}

const IMAGE_EXTS = new Set(['PNG', 'JPG', 'JPEG', 'WEBP', 'GIF', 'SVG', 'BMP', 'ICO', 'AVIF', 'HEIC', 'TIFF']);
const VIDEO_EXTS = new Set(['MP4', 'MOV', 'WEBM', 'MKV', 'AVI', 'M4V', 'FLV', 'OGV']);
const AUDIO_EXTS = new Set(['MP3', 'WAV', 'OGG', 'M4A', 'FLAC', 'AAC', 'OPUS']);
const DOC_EXTS = new Set(['MD', 'TXT', 'JSON', 'YAML', 'YML', 'CSV', 'LOG', 'SRT', 'PDF', 'DOC', 'DOCX']);

function resolveDrawerConversationKind(
  item: ConversationItemCandidate,
  extension: string,
): 'image' | 'video' | 'audio' | 'document' | 'table' | 'asset' {
  const hint = (item.materialType || item.type || '').trim().toLowerCase();
  if (hint === 'image' || IMAGE_EXTS.has(extension)) return 'image';
  if (hint === 'video' || hint === 'video_composition' || VIDEO_EXTS.has(extension)) return 'video';
  if (hint === 'audio' || AUDIO_EXTS.has(extension)) return 'audio';
  if (hint === 'table' || extension === 'HTABLE') return 'table';
  if (hint === 'document' || hint === 'text' || DOC_EXTS.has(extension)) return 'document';
  return 'asset';
}

export function createConversationItem(
  item: ConversationItemCandidate,
  kind: 'canvas' | 'asset',
) {
  const extMatch = item.name.match(/\.([a-zA-Z0-9_-]+)$/);
  let extension = 'FILE';
  if (extMatch && extMatch[1]) {
    extension = extMatch[1].toUpperCase();
  }
  const sourcePlugin: 'omnimux-workflow' | 'omnimux-assets' =
    kind === 'canvas' ? 'omnimux-workflow' : 'omnimux-assets';
  const resolvedKind = resolveDrawerConversationKind(item, extension);
  if (extension === 'FILE') {
    if (resolvedKind === 'video') extension = 'MP4';
    else if (resolvedKind === 'image') extension = 'PNG';
    else if (resolvedKind === 'audio') extension = 'AUDIO';
    else if (resolvedKind === 'document' && (item.materialType || item.type)?.toLowerCase() === 'text') extension = 'MD';
  }

  const normalizedPreview = normalizeWorkflowMediaUrl(item.previewUrl);
  const formattedDuration = formatMediaDuration(item.duration);
  const prompt = typeof item.prompt === 'string' && item.prompt.trim() ? item.prompt.trim().slice(0, 8000) : undefined;
  const rawText = typeof item.textPreview === 'string' ? item.textPreview : typeof item.content === 'string' ? item.content : undefined;
  const textPreview = rawText && rawText.trim() ? rawText.trim().slice(0, 20000) : undefined;
  const metadata = prompt || textPreview
    ? { ...(prompt ? { prompt } : {}), ...(textPreview ? { textPreview } : {}) }
    : undefined;

  return {
    sourcePlugin,
    kind: resolvedKind,
    entityId: item.id || item.name,
    title: item.name,
    extension,
    relativePath: itemPath(item),
    previewUrl: normalizedPreview,
    ...(formattedDuration ? { duration: formattedDuration } : {}),
    ...(metadata ? { metadata } : {}),
  };
}

export async function dispatchAddToSubjects(
  item: { name: string; real_path?: string },
  subjectLibrary: { createSubject: (name: string, files?: Array<{ real_path?: string; original_name: string }>) => Promise<any> },
  guard: { isCurrent: (ticket: any) => boolean },
  ticket: any,
): Promise<void> {
  const name = item.name.replace(/\.[^/.]+$/, '') || item.name;
  const created = await subjectLibrary.createSubject(name, [{
    real_path: item.real_path,
    original_name: item.name,
  }]);
  if (!guard.isCurrent(ticket)) return;
  if (created) {
    toast.success(`已添加到主体库：${created.name}`);
  } else {
    toast.warning('主体库暂不可用');
  }
}

export async function dispatchSaveToAssets(
  item: { name: string; real_path?: string },
  projectAssets: { indexPaths: (paths: string[]) => Promise<boolean> },
  guard: { isCurrent: (ticket: any) => boolean },
  ticket: any,
): Promise<void> {
  if (!item.real_path) return;
  const ok = await projectAssets.indexPaths([item.real_path]);
  if (!guard.isCurrent(ticket)) return;
  if (ok) {
    toast.success(`已存到项目资产：${item.name}`);
  } else {
    toast.error('写入项目资产失败');
  }
}

function handlePreview(item: CanvasNodeItem): void {
  if (item.previewUrl) {
    window.open(item.previewUrl, '_blank', 'noopener,noreferrer');
    return;
  }
  toast.warning('当前素材暂无预览');
}

function handleCopy(item: CanvasNodeItem, type: 'path' | 'file'): void {
  if (type === 'path') {
    const p = itemPath(item);
    navigator.clipboard?.writeText(p);
    toast.success(`已复制路径：${p}`);
    return;
  }
  navigator.clipboard?.writeText(item.name);
  toast.success(`已复制文件名：${item.name}`);
}

function handleToggleView(
  setCanvasViewMode: React.Dispatch<React.SetStateAction<ViewMode>>,
  canvasViewMode: ViewMode,
): void {
  const nextMode = canvasViewMode === 'tree' ? 'grid' : 'tree';
  setCanvasViewMode(nextMode);
}

type CanvasUtilityHandler = (
  item: CanvasNodeItem,
  setCanvasViewMode: React.Dispatch<React.SetStateAction<ViewMode>>,
  canvasViewMode: ViewMode,
) => void;

const CANVAS_UTILITY_HANDLERS: Record<string, CanvasUtilityHandler> = {
  'open-preview': (item) => handlePreview(item),
  'reveal-in-finder': (item) => revealInFinder(item),
  'copy-path': (item) => handleCopy(item, 'path'),
  'copy-file': (item) => handleCopy(item, 'file'),
  'toggle-tree-view': (_item, setMode, mode) => handleToggleView(setMode, mode),
  'duplicate': () => toast.info('请在创作画布上复制节点'),
  'rename': () => toast.info('请在创作画布上重命名节点'),
  'delete': () => toast.info('请在创作画布上删除节点'),
};

export function dispatchCanvasUtilityAction(
  action: string,
  item: CanvasNodeItem,
  setCanvasViewMode: React.Dispatch<React.SetStateAction<ViewMode>>,
  canvasViewMode: ViewMode,
): void {
  const handler = CANVAS_UTILITY_HANDLERS[action];
  if (handler) {
    handler(item, setCanvasViewMode, canvasViewMode);
    return;
  }
  toast.warning(`未识别的菜单动作：${action}`);
}

async function handleMoveToNode(
  item: AssetItem,
  projectAssets: {
    assets: AssetItem[];
    moveNode: (id: string, targetId: string | null) => Promise<boolean>;
  },
  guard: { isCurrent: (ticket: any) => boolean },
  ticket: any,
  requestPrompt?: PromptRequester,
  t: DrawerTranslateFn = defaultDrawerT,
): Promise<void> {
  const folders = projectAssets.assets.filter((row) => row.type === 'folder' && row.id !== item.id);
  const names = folders.map((folder) => folder.name).join(' / ') || t('assets.dialog.rootFolder');
  const target = await requestPrompt?.({
    title: t('assets.dialog.moveTitle'),
    label: t('assets.dialog.moveLabel').replace('{folders}', () => names),
    defaultValue: folders[0]?.name || '',
    placeholder: t('assets.dialog.movePlaceholder'),
    confirmLabel: t('assets.dialog.moveConfirm'),
  });
  if (!target || !target.trim()) return;
  const targetName = target.trim();
  const folder = folders.find((row) => row.name === targetName);
  const ok = await projectAssets.moveNode(item.id, folder?.id ?? null);
  if (!guard.isCurrent(ticket)) return;
  if (!ok) {
    toast.error('移动失败');
  }
}

async function handleFolderRename(
  item: AssetItem,
  projectAssets: { renameFolder: (id: string, name: string) => Promise<boolean> },
  guard: { isCurrent: (ticket: any) => boolean },
  ticket: any,
  requestPrompt?: PromptRequester,
  t: DrawerTranslateFn = defaultDrawerT,
): Promise<void> {
  const newName = await requestPrompt?.({
    title: t('assets.dialog.renameFolderTitle'),
    label: t('assets.dialog.folderNameLabel'),
    defaultValue: item.name,
    placeholder: t('assets.dialog.folderNamePlaceholder'),
    confirmLabel: t('assets.dialog.save'),
  });
  if (!newName || !newName.trim()) return;
  const ok = await projectAssets.renameFolder(item.id, newName.trim());
  if (!guard.isCurrent(ticket)) return;
  if (!ok) {
    toast.error('重命名失败');
  }
}

async function handleDeleteNode(
  item: AssetItem,
  projectAssets: { deleteNode: (id: string) => Promise<boolean> },
  guard: { isCurrent: (ticket: any) => boolean },
  ticket: any,
  kind: 'asset' | 'folder' = 'asset',
  requestConfirm?: ConfirmRequester,
  t: DrawerTranslateFn = defaultDrawerT,
): Promise<void> {
  const titleKey = kind === 'folder' ? 'assets.dialog.deleteFolderTitle' : 'assets.dialog.deleteAssetTitle';
  const confirmKey = kind === 'folder' ? 'assets.dialog.deleteFolderConfirm' : 'assets.dialog.deleteAssetConfirm';
  const confirmed = requestConfirm
    ? await requestConfirm({
        title: t(titleKey),
        message: t('assets.dialog.deleteMessage').replace('{name}', () => item.name),
        confirmLabel: t(confirmKey),
        danger: true,
      })
    : false;
  if (!confirmed) return;
  const ok = await projectAssets.deleteNode(item.id);
  if (!guard.isCurrent(ticket)) return;
  if (!ok) {
    toast.error('删除失败');
  }
}

export interface AssetMenuActionOptions {
  guard: { isCurrent: (ticket: any) => boolean };
  ticket: any;
  onInsertAsset?: (asset: AssetItem) => void;
  insertToConversation: (item: AssetItem, kind: 'canvas' | 'asset') => void;
  projectAssets: {
    assets: AssetItem[];
    moveNode: (id: string, targetId: string | null) => Promise<boolean>;
    deleteNode: (id: string) => Promise<boolean>;
  };
  requestPrompt?: PromptRequester;
  requestConfirm?: ConfirmRequester;
  t?: DrawerTranslateFn;
}

const CONVERSATION_ACTIONS = new Set(['add-to-agent', 'add-to-chat', 'add-to-conversation']);

export async function executeAssetMenuAction(
  action: string,
  item: AssetItem,
  options: AssetMenuActionOptions,
): Promise<void> {
  const { guard, ticket, onInsertAsset, insertToConversation, projectAssets, requestPrompt, requestConfirm, t } = options;
  if (action === 'add-to-canvas') {
    onInsertAsset?.(item);
    return;
  }
  if (CONVERSATION_ACTIONS.has(action)) {
    insertToConversation(item, 'asset');
    return;
  }
  if (action === 'reveal-in-finder') {
    revealInFinder(item);
    return;
  }
  if (action === 'move-to') {
    await handleMoveToNode(item, projectAssets, guard, ticket, requestPrompt, t);
    return;
  }
  if (action === 'delete') {
    await handleDeleteNode(item, projectAssets, guard, ticket, 'asset', requestConfirm, t);
    return;
  }
  toast.warning(`未识别的菜单动作：${action}`);
}

export interface FolderMenuActionOptions {
  guard: { isCurrent: (ticket: any) => boolean };
  ticket: any;
  projectAssets: {
    assets: AssetItem[];
    renameFolder: (id: string, name: string) => Promise<boolean>;
    moveNode: (id: string, targetId: string | null) => Promise<boolean>;
    deleteNode: (id: string) => Promise<boolean>;
  };
  requestPrompt?: PromptRequester;
  requestConfirm?: ConfirmRequester;
  t?: DrawerTranslateFn;
}

export async function executeFolderMenuAction(
  action: string,
  item: AssetItem,
  options: FolderMenuActionOptions,
): Promise<void> {
  const { guard, ticket, projectAssets, requestPrompt, requestConfirm, t } = options;
  if (action === 'reveal-in-finder') {
    revealInFinder(item);
    return;
  }
  if (action === 'rename') {
    await handleFolderRename(item, projectAssets, guard, ticket, requestPrompt, t);
    return;
  }
  if (action === 'move-to') {
    await handleMoveToNode(item, projectAssets, guard, ticket, requestPrompt, t);
    return;
  }
  if (action === 'delete') {
    await handleDeleteNode(item, projectAssets, guard, ticket, 'folder', requestConfirm, t);
    return;
  }
  toast.warning(`未识别的菜单动作：${action}`);
}

export async function instantiateSubjectToProject(
  subject: { id: string; name: string },
  projectAssets: { instantiateSubject: (id: string, parentId?: string | null, onAssets?: (assets: AssetItem[]) => void, fileIds?: string[]) => Promise<boolean>; error?: string | null },
  guard: { isCurrent: (ticket: any) => boolean },
  ticket: any,
  onSuccess: (assets: AssetItem[]) => void,
  fileIds?: string[],
): Promise<void> {
  let addedAssets: AssetItem[] = [];
  const ok = await projectAssets.instantiateSubject(subject.id, null, (assets) => { addedAssets = assets; }, fileIds);
  if (!guard.isCurrent(ticket)) return;
  if (ok) {
    onSuccess(addedAssets);
  } else {
    toast.error(projectAssets.error || '实例化失败');
  }
}

export async function createNewSubject(
  subjectLibrary: { createSubject: (name: string) => Promise<any> },
  guard: { isCurrent: (ticket: any) => boolean },
  ticket: any,
  requestPrompt?: PromptRequester,
  t: DrawerTranslateFn = defaultDrawerT,
): Promise<void> {
  const name = await requestPrompt?.({
    title: t('assets.dialog.newSubjectTitle'),
    label: t('assets.dialog.subjectNameLabel'),
    defaultValue: t('assets.dialog.newSubjectDefault'),
    placeholder: t('assets.dialog.subjectNamePlaceholder'),
    confirmLabel: t('assets.dialog.create'),
  });
  if (!name || !name.trim()) return;
  const created = await subjectLibrary.createSubject(name.trim());
  if (!guard.isCurrent(ticket)) return;
  if (!created) {
    toast.warning('主体库暂不可用，未能创建');
  }
}
