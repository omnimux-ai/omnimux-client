// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { SessionObservations } from '../src/panel/session-observations.ts'

describe('SessionObservations', () => {
  it('ignores out-of-order session/state frames with an older cursor', () => {
    const obs = new SessionObservations()
    expect(obs.setState('s1', { cursor: 10, active: true, running: true, queue: [], pendingInput: [] })).toBe(true)
    expect(obs.setState('s1', { cursor: 8, active: false, running: false, queue: [], pendingInput: [] })).toBe(false)
    expect(obs.state('s1')).toMatchObject({ cursor: 10, running: true })
  })

  it('keeps newer live projection changes ahead of older history baselines', () => {
    const obs = new SessionObservations()
    obs.change('s1', 12, [{ key: 'conversationContinuation', val: 12 }])
    obs.baseline('s1', { asOfSeq: 9, values: { conversationContinuation: null } })
    expect(obs.value('s1', 'conversationContinuation')).toBe(12)

    obs.baseline('s1', { asOfSeq: 15, values: { conversationContinuation: null } })
    expect(obs.value('s1', 'conversationContinuation')).toBeNull()
  })

  it('computes canContinue only when idle, empty pendingInput, no queued/steering items, and cursor caught up', () => {
    const obs = new SessionObservations()
    obs.baseline('s1', { asOfSeq: 5, values: { conversationContinuation: 5 } })

    // Cursor behind projection seq -> false
    obs.setState('s1', { cursor: 4, active: true, running: false, queue: [], pendingInput: [] })
    expect(obs.canContinue('s1')).toBe(false)

    // Still running -> false
    obs.setState('s1', { cursor: 5, active: true, running: true, queue: [], pendingInput: [] })
    expect(obs.canContinue('s1')).toBe(false)

    // Pending input present -> false
    obs.setState('s1', { cursor: 5, active: true, running: false, queue: [], pendingInput: ['q1'] })
    expect(obs.canContinue('s1')).toBe(false)

    // Non-context queue entry -> false
    obs.setState('s1', {
      cursor: 5,
      active: true,
      running: false,
      queue: [{ id: 'm1', placement: 'queued', content: [] }],
      pendingInput: [],
    })
    expect(obs.canContinue('s1')).toBe(false)

    // Context-only queue + idle + cursor >= ending -> true
    obs.setState('s1', {
      cursor: 5,
      active: true,
      running: false,
      queue: [{ id: 'm1', placement: 'context', content: [] }],
      pendingInput: [],
    })
    expect(obs.canContinue('s1')).toBe(true)

    obs.clear()
    expect(obs.state('s1')).toBeUndefined()
    expect(obs.canContinue('s1')).toBe(false)
  })
})
