import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from 'dsh-ui-kit/button'
import {
  AVATAR_CORE_VARIANTS,
  fnv1a32,
  normalizeCoreAvatarDna,
  randomAvatarDna,
  resolveAvatarDna,
  resolveWoolVariant,
} from '../avatar.js'
import { AVATAR_SHAPES, computeAvatarViewBox } from './avatar-shapes.js'
import { WOOL_ASSET_URIS } from './wool-assets.generated.js'
import { ensureWoolFilterDefs } from './wool-filters.js'

// Sizes at or below this threshold stay as crisp bare silhouettes for legibility.
export const AVATAR_COMPACT_MAX = 20

const GLOW_STATES = new Set(['running', 'waitingApproval', 'done', 'failed'])
const VALID_STATES = new Set(['idle', 'running', 'waitingApproval', 'done', 'failed', 'stopped'])
const fix = n => Number(n.toFixed(1))

function normalizeBotState(state) {
  if (!state || state === 'waiting') return 'idle'
  return VALID_STATES.has(state) ? state : 'idle'
}

function prefersReducedMotion() {
  return typeof globalThis.matchMedia === 'function'
    && globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function pillNode(key, x, y, w, h, rot, className) {
  const rx = fix(w / 2)
  const transform = rot ? `rotate(${rot} ${fix(x)} ${fix(y)})` : undefined
  return (
    <rect
      key={key}
      className={className}
      x={fix(x - w / 2)}
      y={fix(y - h / 2)}
      width={fix(w)}
      height={fix(h)}
      rx={rx}
      transform={transform}
    />
  )
}

function arcNode(key, x, y, rot, className) {
  const transform = rot ? `rotate(${rot} ${fix(x)} ${fix(y)})` : undefined
  return (
    <path
      key={key}
      className={className}
      d={`M ${fix(x - 5.6)} ${fix(y + 1.8)} Q ${fix(x)} ${fix(y - 5.8)} ${fix(x + 5.6)} ${fix(y + 1.8)}`}
      strokeWidth="4.2"
      strokeLinecap="round"
      transform={transform}
    />
  )
}

function sleepyLineNode(key, x, y, rot, className) {
  const transform = rot ? `rotate(${rot} ${fix(x)} ${fix(y)})` : undefined
  return (
    <path
      key={key}
      className={className}
      d={`M ${fix(x - 5.0)} ${fix(y + 0.6)} L ${fix(x + 5.0)} ${fix(y + 0.6)}`}
      strokeWidth="4.0"
      strokeLinecap="round"
      transform={transform}
    />
  )
}

function renderEyesContent({ anchors, botState, compact, shadow }) {
  const spread = compact ? anchors.eyeSpread * 1.04 : anchors.eyeSpread
  const lx = 60 - spread + (shadow ? 0.9 : 0)
  const rx = 60 + spread + (shadow ? 0.9 : 0)
  const ey = anchors.eyeY + (shadow ? 2.1 : 0)
  const basePillCls = shadow ? undefined : 'av-eye-btn'
  const lineCls = 'av-eye-line'

  if (compact) {
    return (
      <>
        {pillNode('l', lx, ey, 8.8, 18.2, 0, undefined)}
        {pillNode('r', rx, ey, 8.8, 18.2, 0, undefined)}
      </>
    )
  }

  if (botState === 'done') {
    return (
      <>
        {arcNode('l', lx, ey, 7, lineCls)}
        {arcNode('r', rx, ey, -7, lineCls)}
      </>
    )
  }
  if (botState === 'failed') {
    return (
      <>
        {pillNode('l', lx, ey + 1.6, 10.0, 8.2, 16, basePillCls)}
        {pillNode('r', rx, ey + 1.6, 10.0, 8.2, -16, basePillCls)}
      </>
    )
  }
  if (botState === 'stopped') {
    return (
      <>
        {sleepyLineNode('l', lx, ey + 1.2, 4, lineCls)}
        {sleepyLineNode('r', rx, ey + 1.2, -4, lineCls)}
      </>
    )
  }
  if (botState === 'running') {
    return (
      <>
        {pillNode('l', lx, ey + 0.8, 9.8, 11.2, 7, basePillCls)}
        {pillNode('r', rx, ey + 0.8, 9.8, 11.2, 7, basePillCls)}
        {!shadow && (
          <>
            <circle className="av-eye-glint" cx={fix(lx - 1.7)} cy={fix(ey - 1.6)} r="1.4" />
            <circle className="av-eye-glint" cx={fix(rx - 1.7)} cy={fix(ey - 1.6)} r="1.4" />
          </>
        )}
      </>
    )
  }
  return (
    <>
      {pillNode('l', lx, ey, 8.4, 18.0, 7, basePillCls)}
      {pillNode('r', rx, ey, 8.4, 18.0, 7, basePillCls)}
      {!shadow && (
        <>
          <circle className="av-eye-glint" cx={fix(lx - 1.4)} cy={fix(ey - 4.4)} r="1.5" />
          <circle className="av-eye-glint" cx={fix(rx - 1.4)} cy={fix(ey - 4.4)} r="1.5" />
        </>
      )}
    </>
  )
}

export function BotAvatar({
  bot,
  dna: dnaProp,
  size = 18,
  className = '',
  label,
  state,
  watch = false,
  interactive = false,
}) {
  const dna = dnaProp ?? resolveAvatarDna(bot)
  const woolVariant = resolveWoolVariant(dna.variant)
  const shape = AVATAR_SHAPES[woolVariant] ?? AVATAR_SHAPES.classic
  const compact = size <= AVATAR_COMPACT_MAX
  const botState = normalizeBotState(state)
  const viewBox = computeAvatarViewBox(shape, 'none', 'none')
  const wrapRef = useRef(null)
  const prevStateRef = useRef(botState)
  const playTimerRef = useRef(null)
  const squishTimerRef = useRef(null)
  const [playOnce, setPlayOnce] = useState(false)
  const [squish, setSquish] = useState(false)
  const [gaze, setGaze] = useState({ x: 0, y: 0 })

  useEffect(() => {
    ensureWoolFilterDefs()
  }, [])

  useEffect(() => () => {
    if (playTimerRef.current) clearTimeout(playTimerRef.current)
    if (squishTimerRef.current) clearTimeout(squishTimerRef.current)
  }, [])

  useEffect(() => {
    const prev = prevStateRef.current
    prevStateRef.current = botState
    if (compact || prev === botState) return
    if (playTimerRef.current) {
      clearTimeout(playTimerRef.current)
      playTimerRef.current = null
    }
    if ((botState === 'done' || botState === 'failed') && !prefersReducedMotion()) {
      setPlayOnce(true)
      playTimerRef.current = setTimeout(() => {
        playTimerRef.current = null
        setPlayOnce(false)
      }, 760)
    } else {
      setPlayOnce(false)
    }
  }, [botState, compact])

  const blinkVars = useMemo(() => {
    const hash = fnv1a32(String(bot?.id ?? woolVariant))
    return {
      '--omnimux-bots-blink-dur': `${(6.0 + (hash % 40) / 10).toFixed(1)}s`,
      '--omnimux-bots-blink-delay': `${(-((hash >>> 8) % 60) / 10).toFixed(1)}s`,
    }
  }, [bot?.id, woolVariant])

  function handlePointerMove(event) {
    if (!interactive || compact || prefersReducedMotion()) return
    const rect = wrapRef.current?.getBoundingClientRect?.()
    if (!rect || rect.width <= 0 || rect.height <= 0) return
    const dx = (event.clientX - (rect.left + rect.width / 2)) / (rect.width / 2)
    const dy = (event.clientY - (rect.top + rect.height / 2)) / (rect.height / 2)
    const clampedX = Math.max(-1, Math.min(1, dx)) * 3.2
    const clampedY = Math.max(-1, Math.min(1, dy)) * 2.4
    setGaze({ x: fix(clampedX), y: fix(clampedY) })
  }

  function handlePointerLeave() {
    if (!interactive) return
    if (gaze.x !== 0 || gaze.y !== 0) setGaze({ x: 0, y: 0 })
  }

  function handleClick() {
    if (!interactive || compact || prefersReducedMotion()) return
    setSquish(false)
    if (squishTimerRef.current) clearTimeout(squishTimerRef.current)
    squishTimerRef.current = setTimeout(() => {
      setSquish(true)
      squishTimerRef.current = setTimeout(() => {
        squishTimerRef.current = null
        setSquish(false)
      }, 440)
    }, 0)
  }

  const wrapperClass = [
    'omx-avatar',
    className,
    playOnce ? 'is-play-once' : '',
    squish ? 'is-squish' : '',
  ].filter(Boolean).join(' ')

  const showGlow = !compact && GLOW_STATES.has(botState)
  const glowCx = shape.anchors.crownX - 2
  const glowCy = shape.anchors.crownY - 6
  const glowR = botState === 'waitingApproval' ? 24 : 20
  const gazeStyle = interactive && (gaze.x !== 0 || gaze.y !== 0)
    ? { transform: `translate(${gaze.x}px, ${gaze.y}px)` }
    : undefined

  return (
    <span
      ref={wrapRef}
      className={wrapperClass}
      style={{ '--omnimux-bots-avatar-size': `${size}px`, ...blinkVars }}
      data-color={bot?.color || 'green'}
      data-shape={dna.variant}
      data-wool-variant={woolVariant}
      data-compact={compact || undefined}
      data-state={botState}
      data-watch={watch && !compact ? 'true' : undefined}
      onPointerMove={interactive ? handlePointerMove : undefined}
      onPointerLeave={interactive ? handlePointerLeave : undefined}
      onClick={interactive ? handleClick : undefined}
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': 'true' })}
    >
      <svg viewBox={viewBox} preserveAspectRatio="xMidYMid meet" width={size} height={size} focusable="false">
        {compact ? (
          <>
            <path className="av-body" d={shape.path} />
            <g className="av-eye">
              {renderEyesContent({ anchors: shape.anchors, botState, compact: true, shadow: false })}
            </g>
          </>
        ) : (
          <>
            {showGlow && (
              <circle
                className="av-tuft-glow"
                cx={glowCx}
                cy={glowCy}
                r={glowR}
                fill={`url(#omx-wool-glow-${botState})`}
                style={{ transformOrigin: `${glowCx}px ${glowCy}px` }}
              />
            )}
            <g className="av-rig">
              <path className="av-body av-wool-hit" d={shape.path} />
              <g className="av-wool-layer">
                <image
                  className="av-wool-img"
                  href={WOOL_ASSET_URIS[woolVariant]}
                  x="10"
                  y="2"
                  width="100"
                  height="100"
                  preserveAspectRatio="none"
                />
              </g>
              <g className="av-eye-gaze" style={gazeStyle}>
                <g className="av-eye-scan">
                  <g className="av-eye-blink">
                    <g className="av-eye-shadow" aria-hidden="true">
                      {renderEyesContent({ anchors: shape.anchors, botState, compact: false, shadow: true })}
                    </g>
                    <g className="av-eye">
                      {renderEyesContent({ anchors: shape.anchors, botState, compact: false, shadow: false })}
                    </g>
                  </g>
                </g>
              </g>
            </g>
          </>
        )}
      </svg>
    </span>
  )
}

// Create/edit picker: interactive preview, one-click shuffle, and the 4 core silhouettes.
export function AvatarPicker({ value, color, onChange, disabled = false, t }) {
  const coreValue = useMemo(() => normalizeCoreAvatarDna(value), [value])
  const previewBot = useMemo(() => ({ id: 'picker-preview', color }), [color])
  return (
    <div className="omx-avatar-picker">
      <div className="omx-avatar-picker-head">
        <BotAvatar
          bot={previewBot}
          dna={coreValue}
          size={56}
          className="omx-avatar-preview"
          label={t('avatar')}
          interactive
        />
        <Button size="sm" variant="outline" disabled={disabled} onClick={() => onChange(randomAvatarDna())}>
          {t('avatarRandom')}
        </Button>
      </div>
      <div className="omx-avatar-grid" role="group" aria-label={t('avatarTabVariant')}>
        {AVATAR_CORE_VARIANTS.map(id => {
          const next = { variant: id, accessory: 'none', outfit: 'none', eye: 'pill' }
          const name = t(`avatarOpt_variant_${id}`)
          return (
            <Button
              key={id}
              size="xs"
              variant="ghost"
              shape="squircle"
              className="omx-avatar-tile"
              aria-label={name}
              title={name}
              aria-pressed={coreValue.variant === id}
              disabled={disabled}
              onClick={() => onChange(next)}
            >
              <span className="omx-avatar-tile-inner">
                <BotAvatar bot={{ id: `picker-${id}`, color }} dna={next} size={32} />
                <span className="omx-avatar-tile-label">{name}</span>
              </span>
            </Button>
          )
        })}
      </div>
    </div>
  )
}
