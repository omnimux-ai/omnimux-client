/**
 * CustomSlider — Thin adapter over shared `dsh-ui-kit/duration-control`.
 * Preserves the workflow canvas `CustomSliderProps` API while unifying
 * numeric stepper controls and enhanced drag interactions across surfaces.
 */

import React from 'react';
import {
  DurationControl,
  type DurationControlLayout,
} from 'dsh-ui-kit/duration-control';

export interface CustomSliderProps {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onChange: (value: number) => void;
  disabled?: boolean;
  style?: React.CSSProperties;
  className?: string;
  label?: React.ReactNode;
  headerExtra?: React.ReactNode;
  subHeader?: React.ReactNode;
  layout?: DurationControlLayout;
  unit?: string;
  showLimits?: boolean;
  ariaLabel?: string;
  inputId?: string;
  inputTestId?: string;
  muted?: boolean;
  mutedDisplayText?: string;
  invalid?: boolean;
}

export const CustomSlider: React.FC<CustomSliderProps> = ({
  value,
  min = 0,
  max = 100,
  step = 1,
  onChange,
  disabled = false,
  style,
  className = '',
  label,
  headerExtra,
  subHeader,
  layout = 'stacked',
  unit = 's',
  showLimits = false,
  ariaLabel,
  inputId,
  inputTestId,
  muted = false,
  mutedDisplayText,
  invalid = false,
}) => {
  return (
    <DurationControl
      value={value}
      min={min}
      max={max}
      step={step}
      onChange={onChange}
      disabled={disabled}
      style={style}
      className={`wf-custom-slider ${className}`.trim()}
      label={label}
      headerExtra={headerExtra}
      subHeader={subHeader}
      layout={layout}
      unit={unit}
      showLimits={showLimits}
      ariaLabel={ariaLabel}
      inputId={inputId}
      inputTestId={inputTestId}
      muted={muted}
      mutedDisplayText={mutedDisplayText}
      invalid={invalid}
    />
  );
};

export default CustomSlider;
