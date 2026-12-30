/**
 * Video Param Popover — 视频参数浮层门面（Issue 467 / W2, 2026-09-07 全模态收敛 / T03）。
 *
 * Portal / 定位 / Esc / 外点 / nowheel 隔离全部由通用 CfgPopoverShell 承担；
 * 本文件只负责视频区块信息架构（生成方式 / 比例 / 质量行 / 时长 / 高级）。
 * Mode section renders only when effectiveOps ≥ 2 (params.showModeUi).
 * Operation ids come from Catalog DTO options (open strings).
 *
 * Styles: `wf-video-param-popover*` 与 `wf-cfg-popover*` 双选择器别名（数值单处定义）。
 * No raw hex, no banned token island, no JS theme branch. light/dark follows host cascade.
 */

import { FileText, X } from 'lucide-react';
import { useMemo } from 'react';
import type { ReactElement, RefObject } from 'react';
import type { CapabilityModelItem, ModelParameterSchema } from '../../../../../../shared/api.ts';
import { CustomSelect, CustomSlider } from '../../../../../ui/index.ts';
import { CfgPopoverShell } from '../cfg/CfgPopoverShell.tsx';
import { CfgSegment } from '../cfg/CfgSegment.tsx';
import { AspectCardGrid } from './AspectCardGrid.tsx';
import { DurationGrid } from './DurationGrid.tsx';
import { inspectDocumentUrl } from './videoParamAdapter.ts';
import { projectParamControl } from './paramSchemaFilter.ts';
import {
  BooleanSwitchSegment,
  OperationSegment,
  ResolutionSegment,
  SoundSwitchSegment,
} from './SegmentControls.tsx';
import type {
  EstimatedMediaCost,
  ReferenceDurationAlignment,
} from '@omnimux/client-shared/model-contracts';
import type { EffectiveVideoParams, VideoNodeParams } from './types.ts';

/** VideoParamPopover 属性 */
export interface VideoParamPopoverProps {
  /** 触发条按钮的 ref（用于定位与外部点击判定） */
  triggerRef: RefObject<HTMLElement>;
  /** 当前生效的视频参数（已清洗校验） */
  params: EffectiveVideoParams;
  /** 当前选定模型的参数 Schema */
  schema: ModelParameterSchema;
  /** 当前选定模型详情（可选） */
  modelItem?: CapabilityModelItem;
  /** 浮层是否打开 */
  isOpen: boolean;
  /** 关闭浮层回调（外部点击 / Escape / 卸载触发） */
  onClose: () => void;
  /** 参数变更回调：key 与 value 强类型关联 */
  onParamChange: <K extends keyof VideoNodeParams>(key: K, value: VideoNodeParams[K]) => void;
  /** 基于当前消费参考视频时长计算的显式对齐建议（纯展示与点击写入，不静默覆写） */
  referenceDurationAlignment?: ReferenceDurationAlignment | null;
  /** 基于目录报价推导的实时预估消耗（无明确价格/BYOK/词元计费时传 null） */
  estimatedCost?: EstimatedMediaCost | null;
}

/**
 * 视频参数浮层：CfgPopoverShell（Portal 契约）+ 视频区块。
 */
export function VideoParamPopover({
  triggerRef,
  params,
  schema,
  modelItem: _modelItem,
  isOpen,
  onClose,
  onParamChange,
  referenceDurationAlignment = null,
  estimatedCost = null,
}: VideoParamPopoverProps): ReactElement | null {
  const resolutionOptions = schema.resolution?.options ?? [];
  const durationOptions = schema.duration?.options ?? [];
  const positiveDurationOptions = durationOptions.filter((opt) => typeof opt.value === 'number' && opt.value > 0);
  const hasCustomDurationSupport = Boolean(schema.duration?.range || positiveDurationOptions.length > 0);
  const hasAutoDurationSupport = hasCustomDurationSupport && Boolean(
    schema.duration?.allowAuto || durationOptions.some((opt) => opt.value === -1),
  );
  const durationRange = useMemo(() => {
    if (schema.duration?.range) {
      return {
        min: schema.duration.range.min,
        max: schema.duration.range.max,
        step: schema.duration.range.step ?? 1,
      };
    }
    const positiveOptions = durationOptions.filter((opt) => typeof opt.value === 'number' && opt.value > 0);
    if (positiveOptions.length > 0) {
      const vals = positiveOptions.map((opt) => opt.value);
      return {
        min: Math.min(...vals),
        max: Math.max(...vals),
        step: 1,
      };
    }
    return { min: 4, max: 30, step: 1 };
  }, [schema.duration?.range, durationOptions]);

  const isAutoDuration = params.duration === -1 || (typeof params.duration === 'string' && (params.duration === 'auto' || params.duration === '-1'));
  const numericDuration = typeof params.duration === 'number'
    ? params.duration
    : typeof params.duration === 'string' && params.duration.trim() ? Number(params.duration) : undefined;
  const validCustomDuration = numericDuration !== undefined && Number.isFinite(numericDuration) && numericDuration > 0
    ? numericDuration
    : undefined;
  const defaultNumericDuration = schema.duration?.range
    ? durationRange.min
    : (positiveDurationOptions.length > 0 ? Math.min(...positiveDurationOptions.map((opt) => opt.value)) : undefined);
  const effectiveCustomDuration = validCustomDuration ?? (!isAutoDuration ? defaultNumericDuration : undefined);
  const durationDisplayValue = isAutoDuration ? '自动' : effectiveCustomDuration === undefined ? '未设置' : `${effectiveCustomDuration}s`;
  const showModeUi = Boolean(params.showModeUi) && (params.effectiveOperations?.length ?? 0) >= 2;
  const activeOperation = params.effectiveOperations.find((operation) => operation.id === params.operation);

  // T04 声明式参数过滤：白名单 ∩ schema 支持度 → Popover 常规项 / Advanced 高级项。
  const projected = useMemo(
    () => projectParamControl({
      operationId: params.operation,
      schema,
      operationCount: params.effectiveOperations?.length ?? (showModeUi ? 2 : 1),
    }),
    [params.operation, params.effectiveOperations, schema, showModeUi],
  );
  const popoverKeys = new Set(projected.popover);
  const advancedKeys = new Set(projected.advanced);

  const localUrlInput = (name: string) => activeOperation?.slots.find(slot => slot.slot === name
    && (!params.choiceSchema || slot.source === 'node_field' || slot.valueSources?.includes('local_field')));
  const fileUrlSlot = localUrlInput('file_url');
  const needsFileUrl = advancedKeys.has('fileUrl') && Boolean(fileUrlSlot);
  const needsLinkUrl = advancedKeys.has('linkUrl') && Boolean(localUrlInput('link_url'));
  const fileUrlValue = typeof params.fileUrl === 'string' ? params.fileUrl : '';
  const fileUrlCheck = needsFileUrl && fileUrlSlot
    ? inspectDocumentUrl(fileUrlValue, fileUrlSlot.allowedMimes)
    : undefined;
  const documentInfo = fileUrlCheck?.ok ? fileUrlCheck.info : undefined;
  const showFileUrlError = Boolean(needsFileUrl && fileUrlCheck && !fileUrlCheck.ok);

  return (
    <CfgPopoverShell
      triggerRef={triggerRef}
      isOpen={isOpen}
      onClose={onClose}
      ariaLabel="视频参数配置"
      className="wf-video-param-popover"
    >
      <div
        className="wf-video-param-popover__scrollable"
        data-show-mode={showModeUi ? 'true' : 'false'}
      >
        {/* effectiveOps ≥ 2 only — 0/1 不渲染 mode DOM；且 operation 须在 popover 白名单内 */}
        {showModeUi && popoverKeys.has('operation') ? (
          <section
            className="wf-video-param-popover__section"
            data-testid="wf-operation-mode-section"
          >
            {/* 生成模式 / 生成方式对齐 */}
            <h4 className="wf-video-param-popover__section-title">生成模式</h4>
            <OperationSegment
              value={params.operation}
              operations={params.effectiveOperations}
              onChange={(operationId) => onParamChange('operation', operationId)}
            />
          </section>
        ) : null}

        {popoverKeys.has('aspectRatio') && (schema.aspectRatio?.options?.length ?? 0) > 0 ? (
          <section className="wf-video-param-popover__section">
            <h4 className="wf-video-param-popover__section-title">比例</h4>
            <AspectCardGrid
              value={params.aspectRatio}
              options={schema.aspectRatio?.options ?? []}
              onChange={(v) => onParamChange('aspectRatio', v)}
            />
          </section>
        ) : null}

        {(resolutionOptions.length > 0 && popoverKeys.has('resolution')) || (params.hasSoundSupport && popoverKeys.has('sound')) ? (
          <section className="wf-video-param-popover__section" data-testid="wf-video-quality-section">
            <div className="wf-video-param-popover__quality-row">
              {resolutionOptions.length > 0 && popoverKeys.has('resolution') ? (
                <div className="wf-video-param-popover__quality-field">
                  <h4 className="wf-video-param-popover__section-title">清晰度</h4>
                  <ResolutionSegment
                    value={params.resolution}
                    options={resolutionOptions}
                    onChange={(v) => onParamChange('resolution', v)}
                  />
                </div>
              ) : null}
              {params.hasSoundSupport && popoverKeys.has('sound') ? (
                <div className="wf-video-param-popover__quality-field wf-video-param-popover__quality-field--sound">
                  <h4 className="wf-video-param-popover__section-title">有声</h4>
                  <SoundSwitchSegment
                    value={params.sound}
                    onChange={(v) => onParamChange('sound', v)}
                  />
                </div>
              ) : null}
            </div>
          </section>
        ) : null}

        {popoverKeys.has('duration') && (
          <section className="wf-video-param-popover__section" data-testid="wf-video-duration-section">
            <div className="wf-video-param-popover__section-heading">
              <div className="wf-video-param-popover__duration-heading-left">
                <h4 className="wf-video-param-popover__section-title">时长</h4>
                {referenceDurationAlignment?.available ? (
                  <button
                    type="button"
                    data-testid="wf-video-duration-align-btn"
                    disabled={Boolean(referenceDurationAlignment.disabled)}
                    aria-pressed={Boolean(referenceDurationAlignment.alreadyAligned)}
                    title={referenceDurationAlignment.message
                      || (referenceDurationAlignment.clamped
                        ? (referenceDurationAlignment.clampedBy === 'combined_limit'
                          ? '已按模型联合时长上限夹紧'
                          : '已按模型最大时长夹紧')
                        : '对齐当前最长参考视频时长')}
                    className={[
                      'wf-video-param-popover__duration-align-btn',
                      referenceDurationAlignment.alreadyAligned ? 'wf-video-param-popover__duration-align-btn--active' : '',
                    ].filter(Boolean).join(' ')}
                    onClick={() => {
                      if (!referenceDurationAlignment.disabled && referenceDurationAlignment.targetDuration != null) {
                        onParamChange('duration', referenceDurationAlignment.targetDuration);
                      }
                    }}
                  >
                    {referenceDurationAlignment.label}
                  </button>
                ) : null}
              </div>
              <span className="wf-video-param-popover__value">{durationDisplayValue}</span>
            </div>

            {hasAutoDurationSupport ? (
              <div className="wf-video-param-popover__duration-mode-row">
                <CfgSegment
                  options={[
                    { value: 'custom', label: '自定义' },
                    { value: 'auto', label: '自动' },
                  ]}
                  value={isAutoDuration ? 'auto' : effectiveCustomDuration === undefined ? '' : 'custom'}
                  onChange={(mode) => {
                    if (mode === 'auto') {
                      onParamChange('duration', -1);
                    } else {
                      onParamChange('duration', effectiveCustomDuration ?? durationRange.min);
                    }
                  }}
                  ariaLabel="时长模式"
                  className="wf-video-seg"
                />
              </div>
            ) : null}

            {!isAutoDuration && effectiveCustomDuration !== undefined && schema.duration?.range ? (
              <div className="wf-video-param-popover__duration-slider-container">
                <div className="wf-video-param-popover__range-row">
                  <CustomSlider
                    className="wf-video-param-popover__slider"
                    min={durationRange.min}
                    max={durationRange.max}
                    step={durationRange.step}
                    value={effectiveCustomDuration}
                    onChange={(value) => onParamChange('duration', value)}
                  />
                </div>
                <div className="wf-video-param-popover__range-labels">
                  <span className="wf-video-param-popover__range-min">{durationRange.min}s</span>
                  <span className="wf-video-param-popover__range-max">{durationRange.max}s</span>
                </div>
              </div>
            ) : null}

            {durationOptions.length > 0 && !schema.duration?.range ? (
              <DurationGrid
                value={isAutoDuration ? -1 : effectiveCustomDuration ?? Number.NaN}
                options={durationOptions}
                onChange={(v) => onParamChange('duration', v)}
              />
            ) : null}
          </section>
        )}

        {needsFileUrl ? (
          <section className="wf-video-param-popover__section" data-testid="wf-video-file-url-section">
            <h4 className="wf-video-param-popover__section-title">文档地址</h4>
            <input
              type="url"
              className="wf-video-param-popover__input"
              value={fileUrlValue}
              placeholder="https://example.com/document.pdf"
              aria-invalid={showFileUrlError ? 'true' : 'false'}
              onChange={(event) => onParamChange('fileUrl', event.target.value)}
            />
            {showFileUrlError && fileUrlCheck?.error ? (
              <p className="wf-video-param-popover__error" role="alert" data-testid="wf-file-url-error">
                {fileUrlCheck.error}
              </p>
            ) : null}
            {documentInfo ? (
              <div
                className="wf-document-input wf-video-param-popover__document"
                data-testid="wf-file-url-document"
                title={documentInfo.fileName}
              >
                <span className="wf-document-input__icon">
                  <FileText size={18} aria-hidden="true" />
                </span>
                <span className="wf-document-input__copy">
                  <strong className="wf-document-input__name">{documentInfo.fileName}</strong>
                  <span className="wf-document-input__meta">
                    <span className="wf-document-input__type">{documentInfo.extension.toUpperCase()}</span>
                    <span>{documentInfo.sourceHost}</span>
                  </span>
                  <span className="wf-document-input__status" title={documentInfo.mimeType}>
                    {documentInfo.mimeType}
                  </span>
                </span>
                <button
                  type="button"
                  className="wf-document-input__remove nodrag"
                  title="移除文档"
                  aria-label="移除文档"
                  onClick={() => onParamChange('fileUrl', '')}
                >
                  <X size={12} aria-hidden="true" />
                </button>
              </div>
            ) : null}
          </section>
        ) : null}

        {needsLinkUrl ? (
          <section className="wf-video-param-popover__section">
            <h4 className="wf-video-param-popover__section-title">网页地址</h4>
            <input
              type="url"
              className="wf-video-param-popover__input"
              value={params.linkUrl ?? ''}
              placeholder="https://example.com/page"
              onChange={(event) => onParamChange('linkUrl', event.target.value)}
            />
          </section>
        ) : null}

        {estimatedCost ? (
          <div
            className="wf-video-param-popover__cost-row"
            data-testid="wf-video-cost-estimate"
            title="仅供参考，实际消耗以结算为准"
          >
            <span className="wf-video-param-popover__cost-label">预估消耗</span>
            <span className="wf-video-param-popover__cost-value">
              {estimatedCost.mode === 'note'
                ? estimatedCost.text
                : `≈${estimatedCost.text} 积分${estimatedCost.suffix || ''}`}
            </span>
          </div>
        ) : null}
      </div>
    </CfgPopoverShell>
  );
}

export default VideoParamPopover;
