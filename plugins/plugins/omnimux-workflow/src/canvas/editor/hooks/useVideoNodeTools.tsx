/**
 * useVideoNodeTools — declarative FloatingPillAction[] builder for video nodes.
 *
 * Reads the user's 5 pinned slots from `shared/videoTools/preferences.ts`,
 * partitions `VIDEO_TOOL_REGISTRY` into pinned pill buttons + `More` cascading
 * menu items, and appends the fixed right-hand actions (save, preview, chat).
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  AudioLines,
  Captions,
  Clapperboard,
  Clock,
  Crop,
  Ellipsis,
  Eraser,
  Eye,
  FileSpreadsheet,
  FileText,
  Film,
  Focus,
  Gauge,
  Languages,
  Layers,
  Maximize2,
  Mic,
  Music,
  RefreshCw,
  Scan,
  ScanFace,
  Scissors,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import type { FloatingPillAction, FloatingPillMenuItem } from '../components/FloatingTopPill';
import {
  VIDEO_TOOL_REGISTRY,
  getVideoToolDef,
  type VideoToolDef,
  type VideoToolId,
} from '../../../shared/videoTools/registry.ts';
import {
  loadPinnedVideoTools,
  partitionVideoToolsByPrefs,
  savePinnedVideoTools,
  VIDEO_TOOLBAR_PREFS_STORAGE_KEY,
} from '../../../shared/videoTools/preferences.ts';
import type { VideoFrameCaptureMode } from '../utils/planVideoFrameCaptureDownstream.ts';

export const VIDEO_TOOL_ICONS: Record<string, React.ComponentType<{ size?: number; className?: string }>> = {
  ArrowLeftRight,
  AudioLines,
  Captions,
  FileSpreadsheet,
  FileText,
  Film,
  Clapperboard,
  Clock,
  Mic,
  Music,
  RefreshCw,
  Scan,
  ScanFace,
  Scissors,
  Crop,
  Eraser,
  Focus,
  Gauge,
  Languages,
  Layers,
  Maximize2,
  SlidersHorizontal,
  Sparkles,
};

export function renderVideoToolIcon(iconKey: string): React.ReactNode {
  const Icon = VIDEO_TOOL_ICONS[iconKey] ?? Focus;
  return <Icon size={13} className="wf-floating-top-pill__icon" aria-hidden="true" />;
}

export interface UseVideoNodeToolsInput {
  enabled: boolean;
  t: (key: string) => string;
  onDeconstructVideo: () => void;
  onStoryboardVideo: () => void;
  onExtractAudio: () => void;
  onDepthVideo: () => void;
  onCaptureFrame: (mode: VideoFrameCaptureMode) => void;
  onClipTrim?: () => void;
  onVideoCrop?: () => void;
  onRemoveSubtitle?: (mode: 'auto' | 'box') => void;
  onSeparateAv?: (mode: 'av' | 'vocals' | 'music') => void;
  onReversePrompt?: () => void;
  onFrameBreakdown?: () => void;
  onClipReshoot?: () => void;
  onSmartExtend?: () => void;
  onElementReplace?: () => void;
  onCreativeIntro?: () => void;
  onHdUpscale?: () => void;
  onSmartMatting?: () => void;
  onMultilingualDub?: () => void;
  onVideoRetime?: () => void;
  onVideoSceneSplit?: () => void;
  onVideoTranscribe?: (format: 'srt' | 'text') => void;
  onVideoCompareSlowmo?: () => void;
  onOpenPreview: () => void;
  onOpenCustomize: () => void;
  saveFileAction: FloatingPillAction;
  chatAction: FloatingPillAction;
}

export function useVideoNodeTools(input: UseVideoNodeToolsInput): {
  pinnedTools: VideoToolId[];
  savePinned: (next: VideoToolId[]) => void;
  videoPillActions: FloatingPillAction[];
} {
  const [pinnedTools, setPinnedTools] = useState<VideoToolId[]>(() => loadPinnedVideoTools());

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onStorage = (event: StorageEvent) => {
      if (event.key === VIDEO_TOOLBAR_PREFS_STORAGE_KEY) {
        setPinnedTools(loadPinnedVideoTools());
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const savePinned = useCallback((next: VideoToolId[]) => {
    const saved = savePinnedVideoTools(next);
    setPinnedTools(saved);
  }, []);

  const {
    enabled,
    t,
    onDeconstructVideo,
    onStoryboardVideo,
    onExtractAudio,
    onDepthVideo,
    onCaptureFrame,
    onClipTrim,
    onVideoCrop,
    onRemoveSubtitle,
    onSeparateAv,
    onReversePrompt,
    onFrameBreakdown,
    onClipReshoot,
    onSmartExtend,
    onElementReplace,
    onCreativeIntro,
    onHdUpscale,
    onSmartMatting,
    onMultilingualDub,
    onVideoRetime,
    onVideoSceneSplit,
    onVideoTranscribe,
    onVideoCompareSlowmo,
    onOpenPreview,
    onOpenCustomize,
    saveFileAction,
    chatAction,
  } = input;

  const invokeTool = useCallback(
    (toolId: VideoToolId) => {
      switch (toolId) {
        case 'deconstruct-video':
          onDeconstructVideo();
          break;
        case 'storyboard-video':
          onStoryboardVideo();
          break;
        case 'extract-audio':
          onExtractAudio();
          break;
        case 'depth-video':
          onDepthVideo();
          break;
        case 'capture-frame':
          onCaptureFrame('current');
          break;
        case 'clip-trim':
          onClipTrim?.();
          break;
        case 'video-crop':
          onVideoCrop?.();
          break;
        case 'remove-subtitle':
          onRemoveSubtitle?.('auto');
          break;
        case 'separate-av':
          onSeparateAv?.('av');
          break;
        case 'reverse-prompt':
          onReversePrompt?.();
          break;
        case 'frame-breakdown':
          onFrameBreakdown?.();
          break;
        case 'clip-reshoot':
          onClipReshoot?.();
          break;
        case 'smart-extend':
          onSmartExtend?.();
          break;
        case 'element-replace':
          onElementReplace?.();
          break;
        case 'creative-intro':
          onCreativeIntro?.();
          break;
        case 'hd-upscale':
          onHdUpscale?.();
          break;
        case 'smart-matting':
          onSmartMatting?.();
          break;
        case 'multilingual-dub':
          onMultilingualDub?.();
          break;
        case 'video-retime':
          onVideoRetime?.();
          break;
        case 'video-scene-split':
          onVideoSceneSplit?.();
          break;
        case 'video-transcribe':
          onVideoTranscribe?.('srt');
          break;
        case 'video-compare-slowmo':
          onVideoCompareSlowmo?.();
          break;
        default:
          break;
      }
    },
    [
      onCaptureFrame,
      onClipTrim,
      onDeconstructVideo,
      onDepthVideo,
      onExtractAudio,
      onStoryboardVideo,
      onVideoCrop,
      onRemoveSubtitle,
      onSeparateAv,
      onReversePrompt,
      onFrameBreakdown,
      onClipReshoot,
      onSmartExtend,
      onElementReplace,
      onCreativeIntro,
      onHdUpscale,
      onSmartMatting,
      onMultilingualDub,
      onVideoRetime,
      onVideoSceneSplit,
      onVideoTranscribe,
      onVideoCompareSlowmo,
    ],
  );

  const buildSubItems = useCallback(
    (def: VideoToolDef): FloatingPillMenuItem[] | undefined => {
      if (!def.subItems || def.subItems.length === 0) return undefined;
      return def.subItems.map((sub) => {
        const icon = VIDEO_TOOL_ICONS[sub.iconKey];
        if (def.id === 'capture-frame') {
          const mode: VideoFrameCaptureMode =
            sub.id === 'capture-frame-first'
              ? 'first'
              : sub.id === 'capture-frame-last'
                ? 'last'
                : 'current';
          return {
            key: sub.id,
            label: t(sub.labelKey),
            icon,
            dividerBefore: sub.dividerBefore,
            onClick: () => onCaptureFrame(mode),
          };
        }
        if (def.id === 'remove-subtitle') {
          const mode: 'auto' | 'box' = sub.id === 'remove-subtitle-box' ? 'box' : 'auto';
          return {
            key: sub.id,
            label: t(sub.labelKey),
            icon,
            dividerBefore: sub.dividerBefore,
            onClick: () => onRemoveSubtitle?.(mode),
          };
        }
        if (def.id === 'separate-av') {
          const mode: 'av' | 'vocals' | 'music' =
            sub.id === 'separate-av-vocals'
              ? 'vocals'
              : sub.id === 'separate-av-music'
                ? 'music'
                : 'av';
          return {
            key: sub.id,
            label: t(sub.labelKey),
            icon,
            dividerBefore: sub.dividerBefore,
            onClick: () => onSeparateAv?.(mode),
          };
        }
        if (def.id === 'video-transcribe') {
          const format: 'srt' | 'text' = sub.id === 'video-transcribe-text' ? 'text' : 'srt';
          return {
            key: sub.id,
            label: t(sub.labelKey),
            icon,
            dividerBefore: sub.dividerBefore,
            onClick: () => onVideoTranscribe?.(format),
          };
        }
        return {
          key: sub.id,
          label: t(sub.labelKey),
          icon,
          dividerBefore: sub.dividerBefore,
        };
      });
    },
    [onCaptureFrame, onRemoveSubtitle, onSeparateAv, onVideoTranscribe, t],
  );

  const videoPillActions = useMemo<FloatingPillAction[]>(() => {
    const previewAction: FloatingPillAction = {
      key: 'preview-video',
      icon: Eye,
      section: 'secondary',
      title: t('videoTools.preview.title'),
      onClick: (event) => {
        event.stopPropagation();
        onOpenPreview();
      },
    };

    if (!enabled) {
      return [saveFileAction, chatAction];
    }

    const availableIds = VIDEO_TOOL_REGISTRY.map((def) => def.id);
    const { pinned, more } = partitionVideoToolsByPrefs(pinnedTools, availableIds);

    const actions: FloatingPillAction[] = [];

    for (const toolId of pinned) {
      const def = getVideoToolDef(toolId);
      if (!def) continue;
      const menuItems = buildSubItems(def);
      actions.push({
        key: def.id,
        label: t(def.labelKey),
        icon: VIDEO_TOOL_ICONS[def.iconKey],
        section: 'primary',
        title: t(def.labelKey),
        ...(menuItems ? { menuItems } : {
          onClick: (event) => {
            event.stopPropagation();
            invokeTool(def.id);
          },
        }),
      });
    }

    const moreMenuItems: FloatingPillMenuItem[] = [];
    for (const toolId of more) {
      const def = getVideoToolDef(toolId);
      if (!def) continue;
      const subItems = buildSubItems(def);
      moreMenuItems.push({
        key: def.id,
        label: t(def.labelKey),
        icon: VIDEO_TOOL_ICONS[def.iconKey],
        ...(subItems ? { subItems } : {
          onClick: () => invokeTool(def.id),
        }),
      });
    }

    moreMenuItems.push({
      key: 'customize-video-toolbar',
      label: t('videoTools.customize.entry'),
      icon: SlidersHorizontal,
      dividerBefore: moreMenuItems.length > 0,
      onClick: () => onOpenCustomize(),
    });

    actions.push({
      key: 'video-tools-more',
      label: t('pill.more'),
      icon: Ellipsis,
      section: 'primary',
      title: t('pill.more'),
      menuItems: moreMenuItems,
    });

    actions.push(saveFileAction, previewAction, chatAction);
    return actions;
  }, [
    buildSubItems,
    chatAction,
    enabled,
    invokeTool,
    onOpenCustomize,
    onOpenPreview,
    pinnedTools,
    saveFileAction,
    t,
  ]);

  return { pinnedTools, savePinned, videoPillActions };
}
