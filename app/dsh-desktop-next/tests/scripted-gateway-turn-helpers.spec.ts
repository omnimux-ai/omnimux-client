import { describe, expect, it } from 'vitest'
import {
  countToolsAfterLastUser,
  getMessagesAfterLastUser,
  getToolResultsAfterLastUser,
  getTurnPromptText,
  type RecordedChatRequest,
} from '../e2e/support/scripted-gateway.ts'

function makeRequest(messages: RecordedChatRequest['messages'], lastUserText = ''): RecordedChatRequest {
  return {
    time: 1,
    model: 'gpt-test',
    stream: true,
    messages,
    lastUserText,
  }
}

describe('scripted-gateway reminder-aware turn helpers', () => {
  it('skips trailing system-reminder, ui_context, and injected memory user messages', () => {
    const req = makeRequest([
      { role: 'user', content: 'M2_DELEGATE_TEAM' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'c1' }] },
      { role: 'tool', tool_call_id: 'c1', content: 'DISPATCHED' },
      {
        role: 'user',
        content: '<system-reminder>\n[OmniMux task anchor]\nLast tool: omnimux_bot_delegate\n</system-reminder>',
      },
      { role: 'user', content: '<ui_context view="chat">active</ui_context>' },
      { role: 'user', content: '## Possibly relevant memory\n- unrelated snippet' },
    ], '## Possibly relevant memory\n- unrelated snippet')

    expect(getTurnPromptText(req)).toBe('M2_DELEGATE_TEAM')
    expect(countToolsAfterLastUser(req)).toBe(1)
    expect(getToolResultsAfterLastUser(req)).toBe('DISPATCHED')
    expect(getMessagesAfterLastUser(req).some(m => m.role === 'tool')).toBe(true)
  })

  it('stops at a real waking user message so the next turn resets tool count to zero', () => {
    const req = makeRequest([
      { role: 'user', content: 'TURN_ONE' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'c1' }] },
      { role: 'tool', tool_call_id: 'c1', content: 'RESULT_ONE' },
      { role: 'user', content: 'TURN_TWO' },
      { role: 'user', content: '<system-reminder>clock</system-reminder>' },
    ], 'TURN_TWO')

    expect(getTurnPromptText(req)).toBe('TURN_TWO')
    expect(countToolsAfterLastUser(req)).toBe(0)
    expect(getToolResultsAfterLastUser(req)).toBe('')
  })

  it('falls back to req.lastUserText when every user message is context-only', () => {
    const req = makeRequest([
      { role: 'user', content: '<system-reminder>only reminder</system-reminder>' },
    ], 'FALLBACK_PROMPT')

    expect(getTurnPromptText(req)).toBe('FALLBACK_PROMPT')
    expect(countToolsAfterLastUser(req)).toBe(0)
  })
})
