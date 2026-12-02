import { Badge } from 'dsh-ui-kit'
import { fmt } from './view.js'

/**
 * Compact seat billing summary bar rendered only when `billing_mode !== 'off'`.
 * Shows occupied/purchased/cap counts, vacant seats, credit rate, and cap-reached warning.
 * @param {{
 *   t: (key: string) => string,
 *   seats: import('dsh-ui-kit/social-seat').SeatsSummaryView | null,
 * }} props
 */
export function SeatSummaryBar({ t, seats }) {
  if (!seats || seats.billing_mode === 'off') return null

  const occupied = Number.isFinite(seats.seats_occupied) ? seats.seats_occupied : 0
  const purchased = Number.isFinite(seats.seats_purchased) ? seats.seats_purchased : 0
  const cap = Number.isFinite(seats.seats_cap) ? seats.seats_cap : 0
  const vacant = Number.isFinite(seats.seats_vacant) ? seats.seats_vacant : 0
  const credits = Number.isFinite(seats.seat_price_credits) ? seats.seat_price_credits : 0
  const capFull = cap > 0 && purchased >= cap && vacant === 0

  return (
    <div className="omnimux-accounts-seatbar" role="status" aria-label={t('inspector.seatSection')}>
      <Badge variant="neutral" shape="capsule" size="sm">
        {fmt(t('seat.summary'), { occupied, purchased, cap })}
      </Badge>
      <Badge variant={vacant > 0 ? 'success' : 'neutral'} shape="capsule" size="sm">
        {fmt(t('seat.vacant'), { count: vacant })}
      </Badge>
      {credits > 0 ? (
        <span className="omnimux-accounts-seatbar-rate">
          {fmt(t('seat.rate'), { credits })}
        </span>
      ) : null}
      {capFull ? (
        <Badge variant="warning" shape="capsule" size="sm">
          {t('seat.capFull')}
        </Badge>
      ) : null}
    </div>
  )
}
