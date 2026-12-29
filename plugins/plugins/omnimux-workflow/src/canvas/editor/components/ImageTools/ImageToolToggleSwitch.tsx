import React from 'react';

export interface ImageToolToggleSwitchProps {
  checked: boolean;
  label: string;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  testId?: string;
}

/**
 * Accessible pill toggle switch styled with DESIGN.md v3.0 tokens for image-tool panels.
 */
export const ImageToolToggleSwitch: React.FC<ImageToolToggleSwitchProps> = ({
  checked,
  label,
  onChange,
  disabled = false,
  testId,
}) => {
  return (
    <div className="wf-imgtool-switch-row">
      <span className="wf-imgtool-switch-label">{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        data-testid={testId}
        className={`wf-imgtool-switch${checked ? ' wf-imgtool-switch--on' : ''}`}
        onClick={() => onChange(!checked)}
      >
        <span className="wf-imgtool-switch__thumb" aria-hidden="true" />
      </button>
    </div>
  );
};
