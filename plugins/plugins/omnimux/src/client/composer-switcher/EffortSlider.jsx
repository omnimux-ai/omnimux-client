import { useCallback, useRef } from 'react'

/**
 * Horizontal discrete dot slider for reasoning effort selection.
 * Supports pointer click/drag, keyboard arrows/Home/End, and ARIA slider semantics.
 * Renders a calm disabled "默认" track when the selected model exposes no efforts.
 */
export function EffortSlider({
  choices = [],
  activeEffort,
  disabled = false,
  labelDefault = '默认',
  ariaLabel = '推理强度',
  onChange,
}) {
  const trackRef = useRef(null)
  const count = Array.isArray(choices) ? choices.length : 0
  const hasChoices = count > 1
  const currentIndex = Math.max(
    0,
    choices.findIndex((choice) => choice.effort === activeEffort),
  )
  const currentChoice = count > 0 ? choices[currentIndex] : null
  const label = currentChoice?.label || labelDefault

  const pickIndex = useCallback(
    (nextIndex) => {
      if (disabled || !hasChoices || typeof onChange !== 'function') return
      const clamped = Math.max(0, Math.min(count - 1, nextIndex))
      const choice = choices[clamped]
      if (!choice) return
      onChange(choice.effort)
    },
    [choices, count, disabled, hasChoices, onChange],
  )

  const indexFromClientX = useCallback(
    (clientX) => {
      const el = trackRef.current
      if (!el || count <= 1) return 0
      const rect = el.getBoundingClientRect()
      const usable = Math.max(1, rect.width - 24)
      const rel = Math.max(0, Math.min(1, (clientX - rect.left - 12) / usable))
      return Math.round(rel * (count - 1))
    },
    [count],
  )

  const onPointerDown = (event) => {
    if (disabled || !hasChoices) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    event.preventDefault()
    const el = trackRef.current
    try {
      el?.setPointerCapture?.(event.pointerId)
    } catch (error) {
      if (error?.name !== 'NotFoundError' && error?.name !== 'InvalidStateError') {
        console.debug('[omnimux:effort-slider] setPointerCapture skipped:', error?.name || String(error))
      }
    }
    pickIndex(indexFromClientX(event.clientX))
  }

  const onPointerMove = (event) => {
    if (disabled || !hasChoices || !(event.buttons & 1)) return
    pickIndex(indexFromClientX(event.clientX))
  }

  const onKeyDown = (event) => {
    if (disabled || !hasChoices) return
    if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
      event.preventDefault()
      pickIndex(currentIndex - 1)
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
      event.preventDefault()
      pickIndex(currentIndex + 1)
    } else if (event.key === 'Home') {
      event.preventDefault()
      pickIndex(0)
    } else if (event.key === 'End') {
      event.preventDefault()
      pickIndex(count - 1)
    }
  }

  const ratio = count > 1 ? currentIndex / (count - 1) : 0
  const fillPercent = count > 1 ? `calc(12px + (100% - 24px) * ${ratio})` : '0px'
  const thumbLeft = count > 1 ? `calc(12px + (100% - 24px) * ${ratio})` : '12px'
  const dotCount = count > 0 ? count : 6

  return (
    <div
      className={hasChoices && !disabled ? 'omx-cs-effort' : 'omx-cs-effort is-disabled'}
      data-omx-cs-effort="true"
    >
      <span className="omx-cs-effort-label">{label}</span>
      <div
        ref={trackRef}
        className="omx-cs-effort-track"
        role="slider"
        tabIndex={hasChoices && !disabled ? 0 : -1}
        aria-label={ariaLabel}
        aria-valuemin={0}
        aria-valuemax={Math.max(0, count - 1)}
        aria-valuenow={hasChoices ? currentIndex : 0}
        aria-valuetext={label}
        aria-disabled={disabled || !hasChoices ? 'true' : undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onKeyDown={onKeyDown}
      >
        {hasChoices ? (
          <span className="omx-cs-effort-fill" style={{ '--omnimux-cs-effort-fill': fillPercent }} aria-hidden="true" />
        ) : null}
        <span className="omx-cs-effort-dots" aria-hidden="true">
          {Array.from({ length: dotCount }).map((_, idx) => {
            const on = hasChoices && idx < currentIndex
            return <span key={idx} className={on ? 'omx-cs-effort-dot is-on' : 'omx-cs-effort-dot'} />
          })}
        </span>
        {hasChoices ? (
          <span className="omx-cs-effort-thumb" style={{ '--omnimux-cs-effort-thumb': thumbLeft }} aria-hidden="true" />
        ) : null}
      </div>
    </div>
  )
}
