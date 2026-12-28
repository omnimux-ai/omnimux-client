/**
 * GenerationStateContainer — 移植自 Gxgen
 * apps/web/src/pages/CanvasEditor/components/GenerationStateContainer.tsx(328)
 * + 同名 .css(115)。
 *
 * 状态机 + 交叉淡入逻辑原样保留（transitionPhase/skeletonOpacity/
 * contentOpacity）；差异仅在消费方式：
 * - react-i18next → 本 island i18n 骨架 useT()（计划 §7）；
 * - AppIcon → lucide-react 直接引用（计划 §A）；
 * - Tailwind/red 系 → theme CSS 的 wf-gsc* BEM 块（.dark →
 *   body[data-ds-dark-theme] .wf-canvas-root，red → --wb-danger*）。
 */

import React, { memo, useState, useEffect, useRef, useCallback } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { useT } from '../../i18n';
import { resolveUpstreamReason } from '../../i18n/upstreamReason.ts';
import type {
  ApiUpstream,
  CatalogChannelGroupPricingDto,
  GenerationErrorDetail,
} from '../../../shared/api.ts';
import { formatSupportedOperationsText } from '../../../shared/validation/groupOperationCompat.ts';
import type { GenerationStatus } from '../utils/nodeVisualMath';
import { OrganicShimmerOverlay } from './OrganicShimmer';
import IntermediateFramePreview from './MaterialNode/IntermediateFramePreview';
import { usePrefersReducedMotion } from '../hooks/usePrefersReducedMotion';
import {
  shouldRenderIntermediateFrame,
  hasLiveProgress,
  resolveProgressLabel,
  resolveProgressPercentText,
} from './intermediateFrame.ts';

export type { GenerationStatus };

/** 过渡阶段 */
type TransitionPhase = 'idle' | 'crossfading' | 'complete';

export interface GenerationStateContainerProps {
  /** 当前状态 */
  status: GenerationStatus;
  /** 加载态宽高比，默认 square (1:1)，统一所有生成节点的加载卡片大小 */
  loadingAspectRatio?: 'square' | 'video' | 'audio' | 'auto';
  /** 错误消息 */
  errorMessage?: string;
  /**
   * 上游归因（独立字段，勿并入 errorMessage）。
   *
   * errorMessage 会经过 useUserFacingErrorMessage 的二次翻译，命中关键词时
   * 整段丢弃传入串；归因拼进去会被吞掉，故必须走独立 prop。
   */
  errorUpstream?: ApiUpstream;
  /** Structured generation error metadata (Issue 708). */
  errorDetail?: GenerationErrorDetail;
  /** One-click switch to a suggested channel group from the failure card. */
  onSwitchGroup?: (groupId: string) => void;
  /** 任务 ID（失败时显示，截断前 8 位） */
  taskId?: string;
  /** 重试回调（接 MaterialNode handleGenerate） */
  onRetry?: (e?: React.MouseEvent) => void;
  /** completed 状态时显示的内容 */
  children: React.ReactNode;
  /** 额外的 CSS 类名 */
  className?: string;
  /** 过渡动画时长（毫秒），默认 400ms */
  transitionDuration?: number;
  /**
   * 实时进度百分比（0-100），来自 SSE `node_progress`（Issue #3625 工作流 3）。
   * 缺失时不显示百分比与进度条——不补 0、不伪造。
   */
  progress?: number;
  /** 实时状态文案（`node_progress.message`）。 */
  progressMessage?: string;
  /**
   * 真实中间帧地址（可选）。
   *
   * 上游当前**不产生增量帧**（`node_progress` 只有 progress/message，网关
   * `awaitTask` 是终态一次性轮询），因此这里通常为 undefined；此时生成中只显示
   * 真实进度骨架。有帧才渲染中间帧预览层，绝不用占位图冒充。
   */
  intermediateFrameUrl?: string;
}

/** 供应商错误串 → 用户可读文案（Gxgen getUserFacingErrorMessage 原样逻辑） */
function useUserFacingErrorMessage(errorMessage: string | undefined): string | undefined {
  const t = useT();
  if (!errorMessage) return undefined;

  // 1. 从复合包装报错中提取最内层业务错误信息（兼容未转义的嵌套 JSON）
  let cleanMsg = errorMessage;
  const allMessages = [...errorMessage.matchAll(/"message"\s*:\s*"([^"]+)"/g)];
  if (allMessages.length > 0) {
    const lastMsg = allMessages[allMessages.length - 1];
    if (lastMsg && typeof lastMsg[1] === 'string') {
      cleanMsg = lastMsg[1];
    }
  } else {
    const jsonMatch = /\{[\s\S]*"error"[\s\S]*\}/.exec(errorMessage);
    if (jsonMatch) {
      try {
        const parsed = JSON.parse(jsonMatch[0]);
        if (typeof parsed?.error?.message === 'string' && parsed.error.message.trim()) {
          cleanMsg = parsed.error.message.trim();
        }
      } catch {}
    }
  }

  const normalized = cleanMsg.toLowerCase();

  // 2. 识别素材链接不合规错误（如云端 API 拒绝本地虚拟路径）
  if (
    normalized.includes('invalid format for image_urls') ||
    normalized.includes('invalid format for video_urls') ||
    normalized.includes('invalid format for audio_urls') ||
    normalized.includes('invalid format for image_with_roles') ||
    normalized.includes('input_video_probe_failed') ||
    (normalized.includes('only http/https') && (normalized.includes('supported') || normalized.includes('url')))
  ) {
    return t('error.assetUrlMustBeHttp');
  }

  // 3. 真正的渠道不可用（hub channel-classifier 归一为 CHANNEL_UNAVAILABLE，或网关明确提示无可用渠道/分发器失败）
  // 注意：绝不能无脑匹配 adapter openai-compatible，否则会导致参数格式错误被全部遮罩为通道维护！
  if (
    normalized.includes('channel_unavailable') ||
    cleanMsg.includes('无可用渠道') ||
    cleanMsg.includes('可用渠道不存在') ||
    normalized.includes('get_channel_failed') ||
    cleanMsg.includes('(distributor)')
  ) {
    return t('error.channelUnavailable');
  }

  if (
    normalized.includes('content_policy_violation') ||
    normalized.includes('inappropriate content') ||
    normalized.includes('suggestive or explicit material')
  ) {
    return t('error.contentPolicyViolation');
  }
  if (
    normalized.includes('[image-routing] all channels failed') ||
    normalized.includes('all channels failed')
  ) {
    return t('error.generationProviderFailed');
  }

  // 4. 清理底层技术前缀
  if (cleanMsg.startsWith('[omnimux:ADAPTER_FAILED]')) {
    cleanMsg = cleanMsg.replace(/^\[omnimux:ADAPTER_FAILED\]\s*(Adapter\s+[a-z0-9_-]+\s+failed:\s*)?/i, '').trim();
  }

  return cleanMsg;
}

/**
 * Format gateway-published pricing without fabricating numbers.
 * Mirrors catalog pricing semantics (points estimate, points note, or group ratio).
 */
function formatStructuredErrorPrice(
  pricing: CatalogChannelGroupPricingDto | undefined,
  locale: 'zh' | 'en',
): string {
  if (!pricing) return '';
  if (typeof pricing.pointsEstimate === 'number' && Number.isFinite(pricing.pointsEstimate)) {
    return locale === 'en' ? `~${pricing.pointsEstimate} pts` : `≈${pricing.pointsEstimate} 积分`;
  }
  const bounds = pricing.pointsRange;
  if (bounds && typeof bounds.min === 'number' && Number.isFinite(bounds.min)
    && typeof bounds.max === 'number' && Number.isFinite(bounds.max)) {
    const range = bounds.min === bounds.max ? `${bounds.min}` : `${bounds.min}–${bounds.max}`;
    return locale === 'en' ? `~${range} pts` : `≈${range} 积分`;
  }
  if (typeof pricing.pointsNote === 'string' && pricing.pointsNote.trim()) {
    return pricing.pointsNote.trim();
  }
  const ratio = pricing.priceRatio ?? pricing.groupRatio ?? pricing.discountRate;
  if (typeof ratio === 'number' && Number.isFinite(ratio)) {
    const rounded = Math.round(ratio * 100) / 100;
    return locale === 'en' ? `×${rounded}` : `×${rounded} 倍率`;
  }
  return '';
}

const GenerationStateContainer: React.FC<GenerationStateContainerProps> = ({
  status,
  loadingAspectRatio = 'square',
  errorMessage,
  errorUpstream,
  errorDetail,
  onSwitchGroup,
  taskId,
  onRetry,
  children,
  className = '',
  transitionDuration = 400,
  progress,
  progressMessage,
  intermediateFrameUrl,
}) => {
  const t = useT();
  const prefersReducedMotion = usePrefersReducedMotion();
  const effectiveTransitionDuration = prefersReducedMotion ? 0 : transitionDuration;
  const prevStatusRef = useRef<GenerationStatus>(status);

  // 过渡状态管理（与 Gxgen 原样）
  const [transitionPhase, setTransitionPhase] = useState<TransitionPhase>(
    status === 'completed' ? 'complete' : 'idle',
  );
  const [skeletonOpacity, setSkeletonOpacity] = useState(1);
  const [contentOpacity, setContentOpacity] = useState(status === 'completed' ? 1 : 0);
  const [showSkeleton, setShowSkeleton] = useState(status === 'pending' || status === 'generating');

  // 状态变化时触发过渡动画（与 Gxgen 原样）
  useEffect(() => {
    const prevStatus = prevStatusRef.current;
    prevStatusRef.current = status;

    // 从加载状态 -> 完成状态：触发交叉淡入淡出
    if ((prevStatus === 'pending' || prevStatus === 'generating') && status === 'completed') {
      setTransitionPhase('crossfading');
      setShowSkeleton(true);

      // 延迟一帧后开始动画（确保 DOM 更新）
      requestAnimationFrame(() => {
        setSkeletonOpacity(0);
        setContentOpacity(1);
      });

      const timer = setTimeout(() => {
        setTransitionPhase('complete');
        setShowSkeleton(false);
      }, effectiveTransitionDuration === 0 ? 0 : effectiveTransitionDuration + 50);

      return () => clearTimeout(timer);
    }

    // 从完成状态 -> 加载状态（重新生成）
    if (prevStatus === 'completed' && (status === 'pending' || status === 'generating')) {
      setTransitionPhase('idle');
      setShowSkeleton(true);
      setSkeletonOpacity(1);
      setContentOpacity(0);
    }

    // 直接进入加载状态（初始或从失败重试）
    if (status === 'pending' || status === 'generating') {
      setShowSkeleton(true);
      setSkeletonOpacity(1);
      setContentOpacity(0);
      setTransitionPhase('idle');
    }

    // 失败或受阻暂停状态
    if (status === 'failed' || status === 'paused') {
      setShowSkeleton(false);
      setTransitionPhase('idle');
    }

    // 初始挂载时就是 completed，或从 paused 恢复后收取完成
    if ((prevStatus === status || prevStatus === 'paused') && status === 'completed') {
      setTransitionPhase('complete');
      setContentOpacity(1);
      setShowSkeleton(false);
    }
  }, [status, effectiveTransitionDuration]);

  const isLoading = status === 'pending' || status === 'generating';
  const isPaused = status === 'paused';
  const isFailed = status === 'failed';
  const isCompleted = status === 'completed';
  const defaultLoadingText = status === 'pending' ? t('node.preparing') : t('node.generating');
  const resolvedErrorMessage = useUserFacingErrorMessage(errorMessage);
  // 上游归因不参与二次翻译：机器码只映射成结论，技术原文（detail，唯一允许的
  // 非中文内容）原样弱化展示，缺失 code 时整行不渲染。
  const upstreamReason = errorUpstream?.code ? resolveUpstreamReason(errorUpstream.code, t) : undefined;
  const upstreamDetail = errorUpstream?.detail?.trim() || undefined;
  const locale: 'zh' | 'en' = t('error.structured.switchAction') === 'Switch' ? 'en' : 'zh';
  const supportedOpsText = errorDetail?.supportedOperations?.length
    ? formatSupportedOperationsText(errorDetail.supportedOperations, locale)
    : '';
  const suggestedGroups = errorDetail?.suggestedGroups ?? [];
  const currentGroupDisplay = errorDetail?.groupLabel || errorDetail?.group;
  const currentOpDisplay = locale === 'en'
    ? errorDetail?.operation
    : (errorDetail?.operationLabel || errorDetail?.operation);
  const currentPricingText = formatStructuredErrorPrice(errorDetail?.pricing, locale);
  const hasMetaChips = Boolean(errorDetail?.model || currentGroupDisplay || currentOpDisplay);
  const hasStructuredError = Boolean(hasMetaChips || supportedOpsText || suggestedGroups.length > 0);

  useEffect(() => {
    if (!isFailed || !errorMessage) return;
    const normalized = errorMessage.toLowerCase();
    const isQuota = normalized.includes('quota-exceeded')
      || normalized.includes('insufficient_user_quota')
      || errorMessage.includes('预扣费额度失败')
      || normalized.includes('[omnimux:quota-exceeded]');
    if (!isQuota) return;
    const quota = typeof window !== 'undefined' ? window.__omnimuxQuota : undefined;
    quota?.notify?.({ message: errorMessage, code: 'quota-exceeded' }, {
      capability: 'canvas',
      correlationId: taskId || errorMessage,
    });
  }, [isFailed, errorMessage, taskId]);

  const transitionStyle = useCallback(
    () => ({ transition: effectiveTransitionDuration === 0 ? 'none' : `opacity ${effectiveTransitionDuration}ms ease-out` }),
    [effectiveTransitionDuration],
  );

  const aspectClass = `wf-gsc__box--${loadingAspectRatio}`;

  // 加载骨架屏（升级为 OrganicShimmerOverlay 有机流体微光动效 + 进度文字呼吸）
  //
  // Issue #3625 工作流 3：生成中若有**真实**中间帧地址就渲染中间帧预览层；
  // 否则保持微光骨架，并把**真实**进度（百分比 + node_progress.message）显示出来。
  // 中间帧层只挂在本函数内，而本函数只由 `isLoading || showSkeleton` 调用——
  // 完成态走 renderCompleted（只渲染 children），因此中间帧不可能覆盖最终产物。
  const renderSkeleton = () => {
    const showFrame = shouldRenderIntermediateFrame({
      isLoading,
      hasFrame: Boolean(intermediateFrameUrl),
    });
    const showProgressDetail = hasLiveProgress(progress, progressMessage);
    const progressText = showProgressDetail
      ? resolveProgressLabel(progressMessage, defaultLoadingText)
      : defaultLoadingText;
    const percentText = showProgressDetail ? resolveProgressPercentText(progress) : undefined;

    return (
      <div className="wf-gsc__skeleton" style={{ ...transitionStyle(), opacity: skeletonOpacity }}>
        <div className={`wf-gsc__box wf-gsc__skeleton-card ${aspectClass}`}>
          {showFrame ? (
            <IntermediateFramePreview
              src={intermediateFrameUrl as string}
              progress={progress}
              message={progressMessage}
              fallbackLabel={defaultLoadingText}
            />
          ) : (
            <OrganicShimmerOverlay borderRadius="inherit">
              <div className="wf-gsc__skeleton-body">
                <span className="wf-gsc__progress-text">{progressText}</span>
                {percentText ? (
                  <span className="wf-gsc__progress-percent">{percentText}</span>
                ) : null}
              </div>
            </OrganicShimmerOverlay>
          )}
        </div>
      </div>
    );
  };

  // 失败状态（与骨架同尺寸，红色系全走 --wb-danger* token）
  const renderFailed = () => (
    <div className={`wf-gsc__box wf-gsc__failed ${hasStructuredError ? 'wf-gsc__failed--structured' : ''} ${aspectClass} ${className}`}>
      <div className="wf-gsc__failed-icon">
        <X size={24} />
      </div>
      <span className="wf-gsc__failed-label">{t('node.generationFailed')}</span>
      {resolvedErrorMessage ? (
        <span className="wf-gsc__failed-message">{resolvedErrorMessage}</span>
      ) : null}
      {hasMetaChips ? (
        <div className="wf-gsc__failed-meta" data-testid="wf-error-meta">
          {errorDetail?.model ? (
            <span className="wf-gsc__failed-chip" title={errorDetail.model}>{errorDetail.model}</span>
          ) : null}
          {currentGroupDisplay ? (
            <span className="wf-gsc__failed-chip" title={currentGroupDisplay}>
              {currentPricingText ? `${currentGroupDisplay} (${currentPricingText})` : currentGroupDisplay}
            </span>
          ) : null}
          {currentOpDisplay ? (
            <span className="wf-gsc__failed-chip" title={currentOpDisplay}>{currentOpDisplay}</span>
          ) : null}
        </div>
      ) : null}
      {supportedOpsText ? (
        <div className="wf-gsc__failed-ops" data-testid="wf-error-supported-ops">
          <span className="wf-gsc__failed-section-label">{t('error.structured.supportedOps')}</span>
          <span className="wf-gsc__failed-ops-text">{supportedOpsText}</span>
        </div>
      ) : null}
      {suggestedGroups.length > 0 ? (
        <div className="wf-gsc__failed-suggestions" data-testid="wf-error-suggested-groups">
          <span className="wf-gsc__failed-section-label">{t('error.structured.suggestedGroups')}</span>
          <div className="wf-gsc__failed-suggestions-list">
            {suggestedGroups.map((group) => {
              const priceLabel = formatStructuredErrorPrice(group.pricing, locale);
              return onSwitchGroup ? (
                <button
                  key={group.id}
                  type="button"
                  className="wf-gsc__switch-btn nodrag"
                  data-testid="wf-error-switch-group"
                  data-group-id={group.id}
                  aria-label={t('error.structured.switchAria').replace('{group}', group.label)}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSwitchGroup(group.id);
                  }}
                >
                  <span className="wf-gsc__switch-name">{group.label}</span>
                  {priceLabel ? <span className="wf-gsc__switch-price">{priceLabel}</span> : null}
                  <span className="wf-gsc__switch-cta">{t('error.structured.switchAction')}</span>
                </button>
              ) : (
                <span key={group.id} className="wf-gsc__switch-tag" data-group-id={group.id}>
                  <span className="wf-gsc__switch-name">{group.label}</span>
                  {priceLabel ? <span className="wf-gsc__switch-price">{priceLabel}</span> : null}
                </span>
              );
            })}
          </div>
        </div>
      ) : null}
      {upstreamReason ? (
        <span className="wf-gsc__failed-upstream">
          <span className="wf-gsc__failed-upstream-reason">{upstreamReason}</span>
          {upstreamDetail ? (
            <span className="wf-gsc__failed-upstream-detail" title={upstreamDetail}>
              {upstreamDetail}
            </span>
          ) : null}
        </span>
      ) : null}
      {taskId ? (
        <span className="wf-gsc__failed-task">
          {t('node.taskIdLabel')} {taskId.slice(0, 8)}...
        </span>
      ) : null}
      {onRetry ? (
        <button type="button" onClick={onRetry} className="wf-gsc__retry">
          <RefreshCw size={14} />
          {t('node.regenerate')}
        </button>
      ) : null}
    </div>
  );

  // 已暂停/受阻态（遵循 PM 冻结规范：沿用 wf-gsc__box 容器，无新组件、无重试按钮、无生成动效）
  const renderPaused = () => (
    <div className={`wf-gsc__box wf-gsc__failed ${aspectClass} ${className}`}>
      <span className="wf-gsc__failed-label">{t('exec.status.paused') || '已暂停'}</span>
      <span className="wf-gsc__failed-message">暂时无法继续。</span>
    </div>
  );

  // 完成状态（带淡入动画；crossfading 期间模糊，同 Gxgen generating-image）
  const renderCompleted = (blur: boolean) => (
    <div
      className={`wf-gsc__content${className ? ` ${className}` : ''}${blur ? ' wf-gsc__content--blur' : ''}`}
      style={{ ...transitionStyle(), opacity: contentOpacity }}
    >
      {children}
    </div>
  );

  return (
    // 加载态下骨架层是绝对定位，根容器需借 aspect class 获得固有高度，
    // 否则 square/video 骨架塌成 0 高（audio 靠 padding 撑高所以无恙）。
    <div className={`wf-gsc ${isLoading ? aspectClass : ''} ${className}`}>
      {isPaused && renderPaused()}
      {(isLoading || showSkeleton) && !isPaused && renderSkeleton()}
      {isFailed && !isPaused && renderFailed()}
      {(isCompleted || transitionPhase === 'crossfading') && !isPaused &&
        renderCompleted(transitionPhase === 'crossfading')}
    </div>
  );
};

const MemoGenerationStateContainer = memo(GenerationStateContainer);
export default MemoGenerationStateContainer;
