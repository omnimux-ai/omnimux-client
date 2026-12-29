import { useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { ChevronDown, Gauge, Music, Sparkles } from 'lucide-react';
import { useT } from '../../../../../i18n';
import { CfgPopoverShell } from '../cfg/CfgPopoverShell.tsx';
import type { EffectiveAudioParams } from './types.ts';

const SPEED_PRESETS = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0];

export interface AudioSpeechControlsProps {
  params: EffectiveAudioParams;
  disabled?: boolean;
  onParamChange: (key: string, value: unknown) => void;
}

export function AudioSpeechControls({
  params,
  disabled = false,
  onParamChange,
}: AudioSpeechControlsProps): ReactElement | null {
  const t = useT();
  const [emoOpen, setEmoOpen] = useState(false);
  const emoBtnRef = useRef<HTMLButtonElement | null>(null);

  const showInstrumental = params.hasInstrumentalSupport;
  const showSpeed = Boolean(params.hasSpeedSupport);
  const formatOptions = params.formatOptions ?? [];
  const showFormat = formatOptions.length >= 2 && Boolean(params.formatWriteKey);
  const showEmotion = Boolean(params.hasEmotionControls);

  if (!showInstrumental && !showSpeed && !showFormat && !showEmotion) {
    return null;
  }

  const speedOptions = SPEED_PRESETS.filter((val) => {
    const min = params.speedRange?.min;
    const max = params.speedRange?.max;
    if (typeof min === 'number' && Number.isFinite(min) && val < min) return false;
    if (typeof max === 'number' && Number.isFinite(max) && val > max) return false;
    return true;
  });
  const effectiveSpeedOptions = speedOptions.length > 0 ? speedOptions : [1.0];
  const currentSpeed = typeof params.speed === 'number' && Number.isFinite(params.speed) ? params.speed : 1.0;

  const activeEmotionValues = [params.emoHappy, params.emoSad, params.emoAngry].filter(
    (v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0,
  );
  const emoSummary = activeEmotionValues.length > 0
    ? `${t('audioParam.emotion')} ${Math.max(...activeEmotionValues).toFixed(1)}`
    : t('audioParam.emotion');

  const emotionRows: Array<{
    key: 'emo_happy' | 'emo_sad' | 'emo_angry';
    label: string;
    value: number | undefined;
  }> = [
    { key: 'emo_happy', label: t('audioParam.emoHappy'), value: params.emoHappy },
    { key: 'emo_sad', label: t('audioParam.emoSad'), value: params.emoSad },
    { key: 'emo_angry', label: t('audioParam.emoAngry'), value: params.emoAngry },
  ];

  return (
    <div className="wf-audio-speech-controls" data-testid="wf-audio-speech-controls">
      {showInstrumental && (
        <button
          type="button"
          className={`wf-audio-ctl-pill${params.instrumental ? ' is-active' : ''}`}
          data-testid="wf-audio-instrumental-toggle"
          aria-pressed={params.instrumental}
          disabled={disabled}
          onClick={() => onParamChange('instrumental', !params.instrumental)}
        >
          <Music size={13} strokeWidth={1.75} aria-hidden="true" />
          <span>{t('audioParam.instrumental')}</span>
        </button>
      )}

      {showSpeed && (
        <label className="wf-audio-ctl-select-wrap" data-testid="wf-audio-speed-wrap">
          <Gauge size={13} strokeWidth={1.75} aria-hidden="true" />
          <select
            className="wf-audio-ctl-select"
            data-testid="wf-audio-speed-select"
            aria-label={t('audioParam.speed')}
            disabled={disabled}
            value={String(effectiveSpeedOptions.includes(currentSpeed) ? currentSpeed : effectiveSpeedOptions[0])}
            onChange={(e) => {
              const next = Number(e.target.value);
              if (Number.isFinite(next)) onParamChange('speed', next);
            }}
          >
            {effectiveSpeedOptions.map((val) => (
              <option key={val} value={String(val)}>
                {`${t('audioParam.speed')} ${val}x`}
              </option>
            ))}
          </select>
        </label>
      )}

      {showFormat && params.formatWriteKey && (
        <label className="wf-audio-ctl-select-wrap" data-testid="wf-audio-format-wrap">
          <select
            className="wf-audio-ctl-select"
            data-testid="wf-audio-format-select"
            aria-label={t('audioParam.format')}
            disabled={disabled}
            value={params.outputFormat ?? formatOptions[0]!.value}
            onChange={(e) => onParamChange(params.formatWriteKey!, e.target.value)}
          >
            {formatOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
      )}

      {showEmotion && (
        <>
          <button
            ref={emoBtnRef}
            type="button"
            className={`wf-audio-ctl-pill${activeEmotionValues.length > 0 ? ' is-active' : ''}`}
            data-testid="wf-audio-emotion-trigger"
            aria-expanded={emoOpen}
            disabled={disabled}
            onClick={() => setEmoOpen((prev) => !prev)}
          >
            <Sparkles size={13} strokeWidth={1.75} aria-hidden="true" />
            <span>{emoSummary}</span>
            <ChevronDown size={12} strokeWidth={1.75} aria-hidden="true" />
          </button>

          <CfgPopoverShell
            triggerRef={emoBtnRef}
            isOpen={emoOpen}
            onClose={() => setEmoOpen(false)}
            ariaLabel={t('audioParam.emotion')}
            className="wf-audio-emo-popover"
          >
            <div className="wf-audio-emo-panel" data-testid="wf-audio-emotion-popover">
              <div className="wf-audio-emo-head">
                <span className="wf-audio-emo-title">{t('audioParam.emotionTitle')}</span>
                <button
                  type="button"
                  className="wf-audio-emo-reset"
                  data-testid="wf-audio-emotion-reset"
                  onClick={() => {
                    onParamChange('emo_happy', undefined);
                    onParamChange('emo_sad', undefined);
                    onParamChange('emo_angry', undefined);
                  }}
                >
                  {t('audioParam.reset')}
                </button>
              </div>
              {emotionRows.map((row) => {
                const displayVal = typeof row.value === 'number' && Number.isFinite(row.value) ? row.value : 0;
                return (
                  <label key={row.key} className="wf-audio-emo-row">
                    <span className="wf-audio-emo-row-head">
                      <span>{row.label}</span>
                      <span className="wf-audio-emo-val">{displayVal.toFixed(1)}</span>
                    </span>
                    <input
                      type="range"
                      min="0"
                      max="1"
                      step="0.1"
                      value={displayVal}
                      aria-label={row.label}
                      data-testid={`wf-audio-${row.key}`}
                      onChange={(e) => {
                        const next = Number(e.target.value);
                        if (!Number.isFinite(next)) return;
                        onParamChange(row.key, next <= 0 ? undefined : Number(next.toFixed(1)));
                      }}
                    />
                  </label>
                );
              })}
            </div>
          </CfgPopoverShell>
        </>
      )}
    </div>
  );
}
