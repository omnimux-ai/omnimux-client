import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Maximize2,
  RefreshCw,
  RotateCw,
  SlidersHorizontal,
} from 'lucide-react';
import { useT } from '../../../i18n';
import { toast } from '../../../ui';
import type { FloatingPillAction, FloatingPillMenuItem } from '../FloatingTopPill';
import {
  getImageToolMeta,
  listMoreMenuImageTools,
} from '../../../../shared/imageTools/registry.ts';
import {
  loadPinnedToolIds,
  savePinnedToolIds,
} from '../../../../shared/imageTools/toolbarPreferences.ts';
import {
  IMAGE_TOOLBAR_PREFS_EVENT,
  type ImageToolId,
  type ImageToolMode,
} from '../../../../shared/imageTools/types.ts';
import { rotateImage90Blob } from './imageCanvasProcessor.ts';
import { runLocalDerivedImageTool } from './derivedImageNodeRunner.ts';

export interface UseImageNodeToolsInput {
  nodeId: string;
  materialType: string;
  kind: 'generate' | 'import';
  workspaceId: string | null;
  previewUrl?: string;
  label?: string;
  isGenerating: boolean;
  isOffline: boolean;
  onReplace: () => void;
  saveFileAction: FloatingPillAction;
  chatAction: FloatingPillAction;
}

export interface UseImageNodeToolsResult {
  mode: ImageToolMode;
  pinnedIds: ImageToolId[];
  pillActions: FloatingPillAction[];
  savePins: (nextIds: ImageToolId[]) => void;
  closeMode: () => void;
}

export function useImageNodeTools(input: UseImageNodeToolsInput): UseImageNodeToolsResult {
  const {
    nodeId,
    materialType,
    kind,
    workspaceId,
    previewUrl,
    label,
    isGenerating,
    isOffline,
    onReplace,
    saveFileAction,
    chatAction,
  } = input;

  const t = useT();
  const [mode, setMode] = useState<ImageToolMode>('idle');
  const [pinnedIds, setPinnedIds] = useState<ImageToolId[]>(() => loadPinnedToolIds());
  const [rotating, setRotating] = useState(false);
  const rotatingRef = useRef(false);

  useEffect(() => {
    if (mode === 'lightbox' && !previewUrl) {
      setMode('idle');
    }
  }, [mode, previewUrl]);

  useEffect(() => {
    const sync = (event: Event) => {
      const detail = (event as CustomEvent<{ pinnedIds?: ImageToolId[] }>).detail;
      if (detail?.pinnedIds) setPinnedIds(detail.pinnedIds);
      else setPinnedIds(loadPinnedToolIds());
    };
    window.addEventListener(IMAGE_TOOLBAR_PREFS_EVENT, sync);
    return () => window.removeEventListener(IMAGE_TOOLBAR_PREFS_EVENT, sync);
  }, []);

  const savePins = useCallback((nextIds: ImageToolId[]) => {
    const saved = savePinnedToolIds(nextIds);
    setPinnedIds(saved);
  }, []);

  const closeMode = useCallback(() => setMode('idle'), []);

  const canOperateImage = materialType === 'image' && Boolean(previewUrl) && !isOffline && !isGenerating;

  const handleRotate = useCallback(async () => {
    if (!canOperateImage || !previewUrl || rotatingRef.current) return;
    if (!workspaceId) {
      toast.error(t('imgTool.error.noWorkspace'));
      return;
    }
    rotatingRef.current = true;
    setRotating(true);
    try {
      const nextLabel = label ? `${label} ${t('imgTool.rotate.suffix')}` : t('imgTool.rotate.title');
      await runLocalDerivedImageTool({
        sourceNodeId: nodeId,
        workspaceId,
        origin: 'image_rotate',
        label: nextLabel,
        filename: `rotated_${Date.now()}.png`,
        produce: () => rotateImage90Blob(previewUrl),
        onError: (msg) => toast.error(msg || t('imgTool.rotate.failed')),
      });
    } finally {
      rotatingRef.current = false;
      setRotating(false);
    }
  }, [canOperateImage, label, nodeId, previewUrl, t, workspaceId]);

  const buildPrimaryAction = useCallback(
    (id: ImageToolId): FloatingPillAction | null => {
      if (isGenerating) return null;
      const meta = getImageToolMeta(id);
      if (!meta) return null;
      if (meta.importOnly && kind !== 'import') return null;
      if (id === 'replace') {
        return {
          key: 'replace-media',
          label: t('pill.replace'),
          icon: RefreshCw,
          section: 'primary',
          title: t('pill.replace'),
          onClick: (event) => {
            event.stopPropagation();
            onReplace();
          },
        };
      }
      return null;
    },
    [isGenerating, kind, onReplace, t],
  );

  const pillActions = useMemo<FloatingPillAction[]>(() => {
    if (materialType !== 'image') return [saveFileAction, chatAction];
    if (!previewUrl || isOffline || isGenerating) return [saveFileAction, chatAction];

    const primaryActions: FloatingPillAction[] = [];
    for (const id of pinnedIds) {
      const action = buildPrimaryAction(id);
      if (action) primaryActions.push(action);
    }

    const moreItems: FloatingPillMenuItem[] = [];
    for (const meta of listMoreMenuImageTools(pinnedIds)) {
      if (meta.importOnly && kind !== 'import') continue;
      if (meta.id === 'replace') {
        moreItems.push({
          key: 'replace-media',
          label: t('pill.replace'),
          icon: RefreshCw,
          onClick: () => onReplace(),
        });
      }
    }
    moreItems.push({
      key: 'customize-image-toolbar',
      label: t('imgTool.customize.entry'),
      icon: SlidersHorizontal,
      dividerBefore: moreItems.length > 0,
      onClick: () => setMode('customize'),
    });

    const moreAction: FloatingPillAction = {
      key: 'image-tools-more',
      label: t('pill.more'),
      section: 'primary',
      title: t('pill.more'),
      menuItems: moreItems,
    };

    const rotateAction: FloatingPillAction = {
      key: 'image-rotate',
      icon: RotateCw,
      section: 'secondary',
      disabled: rotating || !canOperateImage,
      title: t('imgTool.rotate.title'),
      onClick: (event) => {
        event.stopPropagation();
        void handleRotate();
      },
    };

    const previewAction: FloatingPillAction = {
      key: 'image-preview',
      icon: Maximize2,
      section: 'secondary',
      title: t('imgTool.preview.title'),
      onClick: (event) => {
        event.stopPropagation();
        setMode('lightbox');
      },
    };

    return [
      ...primaryActions,
      moreAction,
      rotateAction,
      previewAction,
      saveFileAction,
      chatAction,
    ];
  }, [
    buildPrimaryAction,
    canOperateImage,
    chatAction,
    handleRotate,
    isGenerating,
    isOffline,
    kind,
    materialType,
    onReplace,
    pinnedIds,
    previewUrl,
    rotating,
    saveFileAction,
    t,
  ]);

  return {
    mode,
    pinnedIds,
    pillActions,
    savePins,
    closeMode,
  };
}
