import { useId, useMemo } from 'react'
import { Button } from 'dsh-ui-kit'
import {
  AVATAR_ACCESSORIES,
  AVATAR_EYES,
  AVATAR_OUTFITS,
  AVATAR_VARIANTS,
  COMPACT_ACCESSORIES,
  randomAvatarDna,
  resolveAvatarDna,
} from '../avatar.js'
import { AVATAR_SHAPES, AVATAR_VIEWBOX } from './avatar-shapes.js'

// Sizes at or below this render the compact level of detail: silhouette, round
// eyes, and only the accessories that change the outline.
export const AVATAR_COMPACT_MAX = 24

const fix = n => Number(n.toFixed(1))

// A tinted stroke with a thin ink underlay so it stays readable over the body.
function Line({ d, width = 3.2, cap = 'round', transform }) {
  return <g transform={transform}>
    <path className="av-ink-line" d={d} strokeWidth={width + 2.4} strokeLinecap={cap} />
    <path className="av-tint-line" d={d} strokeWidth={width} strokeLinecap={cap} />
  </g>
}

function Eyes({ eye, anchors, compact, visor }) {
  const spread = compact ? anchors.eyeSpread * 1.04 : anchors.eyeSpread
  const w = compact ? 8.8 : 7.4
  const h = compact ? 18.2 : 16.2
  const gaze = !compact && eye === 'curious' ? { x: 2.6, y: -1.2 } : { x: 0, y: 0 }
  const lx = 60 - spread + gaze.x
  const rx = 60 + spread + gaze.x
  const ey = anchors.eyeY + gaze.y
  const pill = (x, y, pw = w, ph = h) => (
    <rect x={fix(x - pw / 2)} y={fix(y - ph / 2)} width={fix(pw)} height={fix(ph)} rx={fix(pw / 2)} />
  )
  const arc = (x, y) => (
    <path d={`M ${fix(x - 5.2)} ${fix(y + 1.6)} Q ${fix(x)} ${fix(y - 5)} ${fix(x + 5.2)} ${fix(y + 1.6)}`}
      className="av-eye-line" strokeWidth="3.2" strokeLinecap="round" />
  )
  const star = (x, y) => (
    <path className="av-star" d={`M ${x} ${y - 3.6} L ${x + 1.1} ${y - 1.1} L ${x + 3.6} ${y} L ${x + 1.1} ${y + 1.1} L ${x} ${y + 3.6} L ${x - 1.1} ${y + 1.1} L ${x - 3.6} ${y} L ${x - 1.1} ${y - 1.1} Z`} />
  )
  let body
  if (compact || eye === 'pill' || eye === 'curious') {
    body = <>{pill(lx, ey)}{pill(rx, ey, w, eye === 'curious' && !compact ? h * 0.88 : h)}</>
  } else if (eye === 'happy') {
    body = <>{arc(lx, ey)}{arc(rx, ey)}</>
  } else if (eye === 'focus') {
    body = <>{pill(lx, ey + 1, w + 1.2, 9.6)}{pill(rx, ey + 1, w + 1.2, 9.6)}</>
  } else if (eye === 'wink') {
    body = <>{pill(lx, ey)}{arc(rx, ey + 1)}</>
  } else {
    body = <>{pill(lx, ey, w + 1.2, h)}{pill(rx, ey, w + 1.2, h)}{star(lx, ey - 1)}{star(rx, ey - 1)}</>
  }
  return <g className={visor ? 'av-eye av-eye-on-ink' : 'av-eye'}>{body}</g>
}

function Accessory({ id, anchors }) {
  const { eyeY, eyeSpread, crownX, crownY, earLeftX, earRightX, earY } = anchors
  if (id === 'headphones') {
    const peak = Math.min(crownY - 12, 10)
    return <g>
      <Line d={`M ${earLeftX} ${earY - 4} C ${earLeftX} ${peak}, ${earRightX} ${peak}, ${earRightX} ${earY - 4}`} width={3.6} />
      <rect className="av-tint" x={fix(earLeftX - 4.2)} y={earY - 7.5} width="4.5" height="15" rx="2.2" />
      <rect className="av-tint" x={fix(earRightX - 0.3)} y={earY - 7.5} width="4.5" height="15" rx="2.2" />
    </g>
  }
  if (id === 'halo') {
    const hy = Math.max(8.5, crownY - 9)
    return <g transform={`rotate(-5 ${crownX} ${hy})`}>
      <ellipse className="av-ink-line" cx={crownX} cy={hy} rx="15" ry="4.2" strokeWidth="5.6" />
      <ellipse className="av-tint-line" cx={crownX} cy={hy} rx="15" ry="4.2" strokeWidth="3.2" />
    </g>
  }
  if (id === 'antenna') {
    const baseY = crownY + 2
    const tipY = Math.max(9, crownY - 12)
    return <g>
      <Line d={`M ${crownX} ${baseY} Q ${crownX + 5} ${fix((baseY + tipY) / 2)} ${crownX + 3} ${tipY}`} width={3} />
      <circle className="av-tint av-outlined" cx={crownX + 3} cy={tipY} r="4.4" />
    </g>
  }
  if (id === 'glasses') {
    const fw = 17.5
    const fh = 21.5
    const l = 60 - eyeSpread
    const r = 60 + eyeSpread
    return <g className="av-ink-line" strokeWidth="2.6" strokeLinecap="round">
      <rect x={fix(l - fw / 2)} y={fix(eyeY - fh / 2)} width={fw} height={fh} rx="6.5" />
      <rect x={fix(r - fw / 2)} y={fix(eyeY - fh / 2)} width={fw} height={fh} rx="6.5" />
      <path d={`M ${fix(l + fw / 2)} ${eyeY - 1} Q 60 ${eyeY - 3.5} ${fix(r - fw / 2)} ${eyeY - 1}`} />
    </g>
  }
  if (id === 'crown') {
    return <g transform={`translate(${crownX} ${crownY - 2}) rotate(-4)`}>
      <path className="av-tint av-outlined" d="M -11 2 L -13 -9 L -5.5 -3 L 0 -12 L 5.5 -3 L 13 -9 L 11 2 Z" strokeLinejoin="round" />
      <rect className="av-tint av-outlined" x="-11" y="1" width="22" height="3.8" rx="1.6" />
    </g>
  }
  if (id === 'sprout') {
    const sy = crownY + 2
    return <g>
      <Line d={`M ${crownX} ${sy} Q ${crownX - 1} ${sy - 9} ${crownX + 1.5} ${sy - 13.5}`} width={2.8} />
      <path className="av-tint av-outlined" d={`M ${crownX + 1} ${sy - 12} C ${crownX - 10} ${sy - 18}, ${crownX - 14} ${sy - 10}, ${crownX + 0.5} ${sy - 9.5} Z`} />
      <path className="av-tint av-outlined" d={`M ${crownX + 1.5} ${sy - 13} C ${crownX + 12} ${sy - 20}, ${crownX + 16} ${sy - 11}, ${crownX + 1.5} ${sy - 10.5} Z`} />
    </g>
  }
  if (id === 'visor') {
    const vx = 60 - eyeSpread - 13
    return <rect className="av-ink" x={fix(vx)} y={eyeY - 10.5} width={fix((eyeSpread + 13) * 2)} height="21" rx="10.5" />
  }
  return null
}

function Outfit({ id, anchors, clipId }) {
  const y = anchors.neckY
  if (id === 'scarf') {
    return <g clipPath={`url(#${clipId})`}>
      <rect className="av-ink" x="20" y={y - 4} width="80" height="9" rx="4" />
      <rect className="av-ink" x="66" y={y + 2} width="8" height="17" rx="3" />
    </g>
  }
  if (id === 'bowtie') {
    const by = y + 4
    return <g clipPath={`url(#${clipId})`}>
      <path className="av-ink" d={`M 60 ${by} L 47 ${by - 6.5} L 47 ${by + 6.5} Z M 60 ${by} L 73 ${by - 6.5} L 73 ${by + 6.5} Z`} />
      <circle className="av-ink" cx="60" cy={by} r="2.8" />
    </g>
  }
  if (id === 'stripe') {
    return <g clipPath={`url(#${clipId})`} className="av-soft">
      {[2, 10, 18].map(dy => <rect key={dy} className="av-ink" x="20" y={y + dy} width="80" height="4.5" />)}
    </g>
  }
  return null
}

function Cape({ anchors }) {
  const y = anchors.neckY
  return <path className="av-tint av-soft" d={`M 30 ${y - 2} L 15 97 Q 60 106 105 97 L 90 ${y - 2} Z`} />
}

export function BotAvatar({ bot, dna: dnaProp, size = 20, className = '', label }) {
  const clipId = `omx-av-${useId().replace(/[^a-zA-Z0-9]/g, '')}`
  const dna = dnaProp ?? resolveAvatarDna(bot)
  const shape = AVATAR_SHAPES[dna.variant] ?? AVATAR_SHAPES.classic
  const compact = size <= AVATAR_COMPACT_MAX
  const accessory = compact && !COMPACT_ACCESSORIES.includes(dna.accessory) ? 'none' : dna.accessory
  const outfit = compact ? 'none' : dna.outfit
  return <span
    className={`omx-bot-avatar omx-avatar ${className}`.trim()}
    data-color={bot?.color || 'green'}
    data-shape={dna.variant}
    data-compact={compact || undefined}
    {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': 'true' })}
  >
    <svg viewBox={AVATAR_VIEWBOX} width={size} height={size} focusable="false">
      <defs><clipPath id={clipId}><path d={shape.path} /></clipPath></defs>
      {outfit === 'cape' && <Cape anchors={shape.anchors} />}
      <path className="av-body" d={shape.path} />
      <Outfit id={outfit} anchors={shape.anchors} clipId={clipId} />
      {accessory === 'visor' && <Accessory id={accessory} anchors={shape.anchors} />}
      <Eyes eye={dna.eye} anchors={shape.anchors} compact={compact} visor={accessory === 'visor'} />
      {accessory !== 'visor' && <Accessory id={accessory} anchors={shape.anchors} />}
    </svg>
  </span>
}

const GROUPS = [
  { key: 'variant', list: AVATAR_VARIANTS, tab: 'avatarTabVariant' },
  { key: 'accessory', list: AVATAR_ACCESSORIES, tab: 'avatarTabAccessory' },
  { key: 'outfit', list: AVATAR_OUTFITS, tab: 'avatarTabOutfit' },
  { key: 'eye', list: AVATAR_EYES, tab: 'avatarTabEye' },
]

// Create/edit picker: live preview, one-click shuffle, and one grid per trait.
// `value` is always a complete DNA, so the parent can encode it without checks.
export function AvatarPicker({ value, color, onChange, disabled = false, t, tab = 'variant', onTabChange }) {
  const group = GROUPS.find(item => item.key === tab) ?? GROUPS[0]
  const previewBot = useMemo(() => ({ color }), [color])
  return <div className="omx-avatar-picker">
    <div className="omx-avatar-picker-head">
      <BotAvatar bot={previewBot} dna={value} size={72} className="omx-avatar-preview" label={t('avatar')} />
      <Button size="sm" variant="outline" disabled={disabled} onClick={() => onChange(randomAvatarDna())}>
        {t('avatarRandom')}
      </Button>
    </div>
    <div className="omx-avatar-tabs" role="group" aria-label={t('avatar')}>
      {GROUPS.map(item => <Button
        key={item.key}
        size="xs"
        variant="ghost"
        className="omx-avatar-tab"
        aria-pressed={item.key === group.key}
        disabled={disabled}
        onClick={() => onTabChange?.(item.key)}
      >{t(item.tab)}</Button>)}
    </div>
    <div className="omx-avatar-grid" role="group" aria-label={t(group.tab)}>
      {group.list.map(id => {
        const next = { ...value, [group.key]: id }
        const name = t(`avatarOpt_${group.key}_${id}`)
        return <Button
          key={id}
          size="xs"
          variant="ghost"
          className="omx-avatar-tile"
          aria-label={name}
          title={name}
          aria-pressed={value[group.key] === id}
          disabled={disabled}
          onClick={() => onChange(next)}
        >
          <BotAvatar bot={previewBot} dna={next} size={34} />
        </Button>
      })}
    </div>
  </div>
}
