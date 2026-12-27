/**
 * 本地导入面板：系统选择器与拖拽均拷贝至当前项目目录，不写入 blob 或裸外部路径。
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { hasDesktopFilePicker } from 'dsh-ui-kit/native-file-picker';
import { FileUp, Trash2, Upload } from 'lucide-react';
import { useT } from '../../../i18n';
import { toast } from '../../../ui';
import { useCanvasRuntime } from '../../CanvasRuntimeContext';
import { pickLocalFiles } from '../../../bridge/apiClient.ts';
import {
  formatFileSize,
  type ImportFileDraft,
} from '../../utils/resourcePickerPolicy.ts';
import { filterDraftsByTypes, hasDesktopFilePaths } from '../../utils/localFileDraft.ts';
import { ingestPickedPathsToProjectDrafts, uploadFileToProjectDraft } from '../../utils/ingestProjectDrafts.ts';
import { probePickerDrafts } from '../../utils/probePickerDrafts.ts';
import { MEDIA_BYTES_SAVE_LIMITS } from '../../../../shared/projectAssets.ts';
import { extensionOf, localFileMediaUrl, materialTypeFromFilename, type SlotFileFilter } from '../../../../shared/localMedia.ts';
import PreviewThumb from './PreviewThumb.tsx';
import { useAsyncInstanceGuard } from '../../hooks/useAsyncInstanceGuard.ts';
import { reportLocalFilePickerFailure } from '../../utils/reportLocalFilePickerFailure.ts';

export interface LocalUploadPaneProps {
  files: ImportFileDraft[];
  active: boolean;
  workspaceId?: string | null;
  onAddFiles: (files: ImportFileDraft[]) => void;
  onRemove: (id: string) => void;
  /** 卡槽装填会话：仅接受这些素材类型，其余在入口处拦截。 */
  acceptedTypes?: string[];
  namedSlot?: { extensions: string[]; filter?: SlotFileFilter; remaining: number; readDuration: boolean; accepts: (file: ImportFileDraft) => boolean };
}

const LocalUploadPane: React.FC<LocalUploadPaneProps> = ({ files, active, workspaceId, onAddFiles, onRemove, acceptedTypes, namedSlot }) => {
  const { workspaceId: runtimeWorkspaceId } = useCanvasRuntime();
  const effectiveWorkspaceId = workspaceId ?? runtimeWorkspaceId;
  const guard = useAsyncInstanceGuard(JSON.stringify([active, effectiveWorkspaceId]));
  const activeUploadsRef = useRef<Set<AbortController>>(new Set());
  const t = useT();
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [measured, setMeasured] = useState<Record<string, { width: number; height: number }>>({});
  const canChoose = !namedSlot || (namedSlot.remaining > 0 && (!namedSlot.filter || namedSlot.extensions.length > 0));

  useEffect(() => () => {
    for (const controller of activeUploadsRef.current) {
      controller.abort();
    }
    activeUploadsRef.current.clear();
  }, [active, effectiveWorkspaceId]);

  const ingest = useCallback(
    async (drafts: ImportFileDraft[], incomingCount: number) => {
      if (!active) return;
      const ticket = guard.capture();
      if (!guard.isCurrent(ticket)) return;
      if (namedSlot) {
        if (namedSlot.remaining <= 0) return;
        const probed = await probePickerDrafts(drafts, namedSlot.readDuration).catch(() => null);
        if (!guard.isCurrent(ticket)) return;
        if (!probed) { toast.error(t('picker.pickFailed')); return; }
        const filtered = probed.filter(namedSlot.accepts);
        if (filtered.length > 0) onAddFiles(filtered);
        return;
      }
      const filtered = filterDraftsByTypes(drafts, acceptedTypes);
      if (filtered.length > 0) onAddFiles(filtered);
      if (filtered.length < incomingCount) toast.warning(t('picker.unsupported'));
    },
    [acceptedTypes, active, guard, namedSlot, onAddFiles, t],
  );

  const chooseNative = useCallback(async () => {
    if (!active || !canChoose) return;
    const ticket = guard.capture();
    if (!guard.isCurrent(ticket)) return;
    const result = await pickLocalFiles(namedSlot ? { extensions: namedSlot.extensions, slotFilter: namedSlot.filter,
      multiple: namedSlot.remaining > 1 } : undefined).catch(() => null);
    if (!guard.isCurrent(ticket)) return;
    if (!result || !result.ok) {
      reportLocalFilePickerFailure(result, t);
      return;
    }
    const paths = result.body.paths ?? [];
    if (paths.length === 0) return;
    if (!effectiveWorkspaceId) {
      toast.warning(t('paste.noWorkspace'));
      return;
    }
    const ingested = await ingestPickedPathsToProjectDrafts(effectiveWorkspaceId, paths).catch(() => null);
    if (!guard.isCurrent(ticket)) return;
    if (!ingested || ingested.drafts.length === 0) {
      toast.error(t('picker.commitFailed'));
      return;
    }
    await ingest(ingested.drafts, paths.length);
  }, [active, canChoose, effectiveWorkspaceId, guard, ingest, namedSlot, t]);

  const ingestFiles = useCallback(
    async (list: FileList | File[]) => {
      if (!active) return;
      if (!effectiveWorkspaceId) {
        toast.warning(t('paste.noWorkspace'));
        return;
      }
      const incoming = Array.from(list);
      const ticket = guard.capture();
      const controller = new AbortController();
      activeUploadsRef.current.add(controller);
      const drafted: ImportFileDraft[] = [];
      let tooLargeCount = 0;
      let unsupportedCount = 0;
      let uploadFailedCount = 0;
      try {
        for (const file of incoming) {
          if (controller.signal.aborted || !guard.isCurrent(ticket)) return;
          const mime = (file.type || '').toLowerCase().split(';')[0]?.trim() ?? '';
          const ext = extensionOf(file.name || '');
          if (mime === 'image/svg+xml' || ext === 'svg') {
            unsupportedCount += 1;
            continue;
          }
          const kind = materialTypeFromFilename(file.name || '', mime);
          if (kind !== 'image' && kind !== 'video' && kind !== 'audio') {
            unsupportedCount += 1;
            continue;
          }
          if (file.size > MEDIA_BYTES_SAVE_LIMITS.bytes) {
            tooLargeCount += 1;
            continue;
          }
          try {
            const draft = await uploadFileToProjectDraft(effectiveWorkspaceId, file, {
              signal: controller.signal,
              materialType: kind,
            });
            drafted.push(draft);
          } catch (error) {
            if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) return;
            const code = (error as { code?: string })?.code ?? '';
            if (code === 'media-save-budget' || code === 'disk-space-insufficient') {
              tooLargeCount += 1;
            } else if (code === 'unsupported-media') {
              unsupportedCount += 1;
            } else {
              uploadFailedCount += 1;
            }
          }
        }
      } finally {
        activeUploadsRef.current.delete(controller);
      }
      if (controller.signal.aborted || !guard.isCurrent(ticket)) return;
      if (drafted.length > 0) {
        await ingest(drafted, incoming.length - tooLargeCount - unsupportedCount - uploadFailedCount);
      }
      if (tooLargeCount > 0) toast.warning(t('paste.mediaTooLarge'));
      else if (uploadFailedCount > 0 && drafted.length === 0) toast.error(t('paste.uploadFailed'));
      else if (unsupportedCount > 0 && !namedSlot?.filter && drafted.length === 0) toast.warning(t('picker.unsupported'));
    },
    [active, effectiveWorkspaceId, guard, ingest, namedSlot?.filter, t],
  );

  const handleClick = useCallback(() => {
    if (!active || !canChoose) return;
    if (namedSlot && !hasDesktopFilePicker() && hasDesktopFilePaths() && fileInputRef.current) {
      fileInputRef.current.click();
      return;
    }
    void chooseNative();
  }, [active, canChoose, chooseNative, namedSlot]);

  const handleInputChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const list = e.target.files;
      if (list?.length) {
        void ingestFiles(list);
        e.target.value = '';
      }
    },
    [ingestFiles],
  );

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setDragging(false);
      if (e.dataTransfer.files?.length) void ingestFiles(e.dataTransfer.files);
    },
    [ingestFiles],
  );

  return (
    <div className="wf-picker-pane">
      <input
        ref={fileInputRef}
        type="file"
        accept={namedSlot?.extensions.map(extension => `.${extension}`).join(',')}
        multiple={!namedSlot || namedSlot.remaining > 1}
        style={{ display: 'none' }}
        onChange={handleInputChange}
        aria-hidden="true"
        tabIndex={-1}
      />
      <button
        type="button"
        disabled={!canChoose || !active}
        className={`wf-picker-dropzone ${dragging ? 'wf-picker-dropzone--active' : ''}`}
        onClick={handleClick}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setDragging(true);
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setDragging(false);
        }}
        onDrop={handleDrop}
      >
        <Upload size={22} className="wf-picker-dropzone__icon" />
        <span className="wf-picker-dropzone__title">{t('picker.dropTitle')}</span>
        <span className="wf-picker-dropzone__hint">{t('picker.dropHint')}</span>
        <span className="wf-picker-dropzone__cta">
          <FileUp size={14} />
          {t('picker.chooseFiles')}
        </span>
      </button>

      {files.length > 0 ? (
        <ul className="wf-picker-file-list">
          {files.map((file) => {
            const preview = file.previewUrl || ('realPath' in file ? localFileMediaUrl(file.realPath) : '');
            return (
              <li key={file.id} className="wf-picker-file-item">
                <div className="wf-picker-file-item__thumb">
                  <PreviewThumb
                    layout="list"
                    materialType={file.materialType}
                    previewUrl={preview}
                    width={measured[file.id]?.width}
                    height={measured[file.id]?.height}
                    badge="none"
                    fallbackLabel={t(`node.type.${file.materialType}`)}
                    mimeOrName={file.mime || file.name}
                    onNaturalSize={(s) =>
                      setMeasured((prev) => ({ ...prev, [file.id]: s }))
                    }
                  />
                </div>
                <div className="wf-picker-row__body">
                  <span className="wf-picker-card__name">{file.name}</span>
                  <span className="wf-picker-row__sub">
                    {t(`node.type.${file.materialType}`)}
                    {file.size ? ` (${formatFileSize(file.size)})` : ''}
                  </span>
                </div>
                <button
                  type="button"
                  className="wf-picker-file-remove"
                  onClick={() => onRemove(file.id)}
                  title={t('picker.removeFile')}
                >
                  <Trash2 size={14} />
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
};

export default LocalUploadPane;
