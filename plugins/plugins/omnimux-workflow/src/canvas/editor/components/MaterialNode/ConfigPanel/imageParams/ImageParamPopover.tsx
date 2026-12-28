/**
 * Image Param Popover — 图像参数浮层门面（2026-09-07 全模态收敛 / T04）。
 *
 * CfgPopoverShell（Portal 契约）+ 图像区块信息架构：
 *   Section 1 比例（CfgAspectGrid 5 列多行网格，末行诚实空列；auto/adaptive 走虚线几何卡）
 *   Section 2 清晰度（resolution.options → 2–4 项短标签走 Segment，≥5/溢出走 ChoiceTile）
 *   Section 3 质量（quality.options → 已知英文档位中文化，≥5/溢出自动切换对称 ChoiceTile）
 * 模式选择由参考图槽派生，浮层不再提供可切换控件。
 * schema 驱动显隐；写路径先 assertImageParamWriteKey 再透传宿主 updateParam。
 */

import type { ReactElement } from 'react';
import { CfgAspectGrid } from '../cfg/CfgAspectGrid.tsx';
import { CfgChoiceTile } from '../cfg/CfgChoiceTile.tsx';
import { CfgPopoverShell } from '../cfg/CfgPopoverShell.tsx';
import { CfgSegment } from '../cfg/CfgSegment.tsx';
import {
  assertImageParamWriteKey,
  formatImageBackgroundLabel,
  formatImageQualityLabel,
  shouldUseQualityChoiceTile,
} from './imageParamAdapter.ts';
import type { ImageParamPopoverProps } from './types.ts';

/** 图像参数浮层：schema 驱动显隐，无幽灵控件。 */
export function ImageParamPopover({
  triggerRef,
  params,
  isOpen,
  onClose,
  onParamChange,
}: ImageParamPopoverProps): ReactElement | null {
  const schema = params.schema;
  const ratioOptions = schema.aspectRatio?.options ?? [];
  const resolutionOptions = schema.resolution?.options ?? [];
  const qualityOptions = schema.quality?.options ?? [];
  const backgroundOptions = schema.background?.options ?? [];
  const outputFormatOptions = schema.outputFormat?.options ?? [];
  const mappedQualityOptions = qualityOptions.map((opt) => ({
    value: opt.value,
    label: formatImageQualityLabel(opt.value, opt.label, 'popover'),
  }));
  const mappedBackgroundOptions = backgroundOptions.map((opt) => ({
    value: opt.value,
    label: formatImageBackgroundLabel(opt.value, opt.label),
  }));
  const useResolutionTiles = shouldUseQualityChoiceTile(resolutionOptions);
  const useQualityTiles = shouldUseQualityChoiceTile(mappedQualityOptions);
  const useBackgroundTiles = shouldUseQualityChoiceTile(mappedBackgroundOptions);
  const useOutputFormatTiles = shouldUseQualityChoiceTile(outputFormatOptions);

  const writeParam = (key: string, value: unknown): void => {
    assertImageParamWriteKey(key);
    onParamChange(key, value);
  };

  return (
    <CfgPopoverShell
      triggerRef={triggerRef}
      isOpen={isOpen}
      onClose={onClose}
      ariaLabel="图像参数配置"
    >
      <div className="wf-cfg-popover__scrollable" data-show-mode="false">
        {ratioOptions.length > 0 ? (
          <section className="wf-cfg-popover__section">
            <h4 className="wf-cfg-popover__section-title">比例</h4>
            <CfgAspectGrid
              value={params.aspectRatio}
              options={ratioOptions}
              onChange={(v) => writeParam('aspectRatio', v)}
            />
          </section>
        ) : null}

        {resolutionOptions.length > 0 ? (
          <section className="wf-cfg-popover__section" data-testid="wf-image-clarity-section">
            <h4 className="wf-cfg-popover__section-title">清晰度</h4>
            {useResolutionTiles ? (
              <CfgChoiceTile
                options={resolutionOptions.map((opt) => ({ value: opt.value, label: opt.label }))}
                value={params.resolution}
                onChange={(v) => writeParam('resolution', v)}
                ariaLabel="清晰度"
              />
            ) : (
              <CfgSegment
                options={resolutionOptions.map((opt) => ({ value: opt.value, label: opt.label }))}
                value={params.resolution}
                onChange={(v) => writeParam('resolution', v)}
                ariaLabel="清晰度"
              />
            )}
          </section>
        ) : null}

        {qualityOptions.length > 0 ? (
          <section className="wf-cfg-popover__section" data-testid="wf-image-quality-section">
            <h4 className="wf-cfg-popover__section-title">质量</h4>
            {useQualityTiles ? (
              <CfgChoiceTile
                options={mappedQualityOptions}
                value={params.quality}
                onChange={(v) => writeParam('quality', v)}
                ariaLabel="质量"
              />
            ) : (
              <CfgSegment
                options={mappedQualityOptions}
                value={params.quality}
                onChange={(v) => writeParam('quality', v)}
                ariaLabel="质量"
              />
            )}
          </section>
        ) : null}

        {backgroundOptions.length >= 2 ? (
          <section className="wf-cfg-popover__section" data-testid="wf-image-background-section">
            <h4 className="wf-cfg-popover__section-title">背景</h4>
            {useBackgroundTiles ? (
              <CfgChoiceTile
                options={mappedBackgroundOptions}
                value={params.background}
                onChange={(v) => writeParam('background', v)}
                ariaLabel="背景"
              />
            ) : (
              <CfgSegment
                options={mappedBackgroundOptions}
                value={params.background}
                onChange={(v) => writeParam('background', v)}
                ariaLabel="背景"
              />
            )}
          </section>
        ) : null}

        {outputFormatOptions.length > 0 ? (
          <section className="wf-cfg-popover__section" data-testid="wf-image-output-format-section">
            <h4 className="wf-cfg-popover__section-title">输出格式</h4>
            {useOutputFormatTiles ? (
              <CfgChoiceTile
                options={outputFormatOptions.map((opt) => ({ value: opt.value, label: opt.label.toUpperCase() }))}
                value={params.outputFormat}
                onChange={(v) => writeParam('outputFormat', v)}
                ariaLabel="输出格式"
              />
            ) : (
              <CfgSegment
                options={outputFormatOptions.map((opt) => ({ value: opt.value, label: opt.label.toUpperCase() }))}
                value={params.outputFormat}
                onChange={(v) => writeParam('outputFormat', v)}
                ariaLabel="输出格式"
              />
            )}
          </section>
        ) : null}
      </div>
    </CfgPopoverShell>
  );
}

export default ImageParamPopover;
