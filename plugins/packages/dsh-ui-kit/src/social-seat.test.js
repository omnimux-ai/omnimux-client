import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  SOCIAL_SEAT_CODES,
  computeSeatRenewPreview,
  extractSocialSeatError,
  formatSeatDate,
  isSeatFrozen,
  isSocialSeatCode,
  isSocialSeatConflictCode,
  parseSocialSeatTag,
  pickAccountSeat,
  pickSeatsSummary,
  seatGraceDaysRemaining,
  seatUnusableReason,
} from './social-seat.js'

describe('dsh-ui-kit social-seat', () => {
  const NOW = Date.parse('2026-11-28T00:00:00Z')

  it('validates seat codes, statuses, and summaries', () => {
    assert.equal(isSocialSeatCode(SOCIAL_SEAT_CODES.QUOTA), true)
    assert.equal(isSocialSeatConflictCode(SOCIAL_SEAT_CODES.EXPIRED), true)
    assert.equal(isSocialSeatConflictCode(SOCIAL_SEAT_CODES.QUOTA), false)

    assert.deepEqual(
      pickAccountSeat({ status: 'FROZEN', id: 12, price_credits: 20, expires_at: '2026-11-20T00:00:00Z' }),
      { status: 'frozen', id: 12, price_credits: 20, expires_at: '2026-11-20T00:00:00Z' },
    )
    assert.equal(isSeatFrozen({ status: 'frozen' }), true)
    assert.equal(isSeatFrozen({ status: 'unactivated' }), true)
    assert.equal(isSeatFrozen({ status: 'active' }), false)
    assert.equal(seatUnusableReason({ status: 'frozen' }), 'seatExpired')
    assert.equal(seatUnusableReason({ status: 'unactivated' }), 'seatUnactivated')
    assert.equal(seatUnusableReason({ status: 'active' }), '')

    const summary = pickSeatsSummary({
      data: {
        billing_mode: 'seat',
        seats_purchased: 3,
        seats_occupied: 2,
        seats_vacant: 1,
        seats_cap: 20,
        vacant_seats: [{ id: 14, swaps_remaining: 2, same_account_only: false }],
      },
    })
    assert.equal(summary?.billing_mode, 'seat')
    assert.equal(summary?.seats_vacant, 1)
    assert.equal(summary?.vacant_seats.length, 1)
  })

  it('computes dates, renewal previews, grace days, and structured errors', () => {
    assert.equal(formatSeatDate('2026-12-27T08:00:00Z'), '2026-12-27')
    assert.equal(formatSeatDate('bad'), '')
    assert.deepEqual(
      computeSeatRenewPreview({ status: 'active', expires_at: '2026-12-27T00:00:00Z' }, NOW, 30),
      { fromDate: '2026-12-27', toDate: '2027-01-26' },
    )
    assert.deepEqual(
      computeSeatRenewPreview({ status: 'frozen', expires_at: '2026-11-20T00:00:00Z' }, NOW, 30),
      { fromDate: '2026-11-28', toDate: '2026-12-28' },
    )
    assert.equal(seatGraceDaysRemaining({ status: 'frozen', grace_until: '2026-12-03T00:00:00Z' }, NOW), 5)

    const tagged = parseSocialSeatTag('Need credits [code=SOCIAL_SEAT_QUOTA need_credits=20]')
    assert.deepEqual(tagged, { message: 'Need credits', code: 'SOCIAL_SEAT_QUOTA', need_credits: 20 })
    assert.deepEqual(
      extractSocialSeatError({ error: 'conflict', code: 'SOCIAL_SEAT_RENEW_LIMIT', max_validity_days: 90, message: 'limit' }),
      { code: 'SOCIAL_SEAT_RENEW_LIMIT', max_validity_days: 90, message: 'limit' },
    )
  })
})
