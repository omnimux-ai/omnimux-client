import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { afterEach, describe, it } from 'node:test'
import {
  consumeSessionPrefill,
  getPendingSessionPrefill,
  queueSessionPrefill,
  resetSessionPrefill,
  subscribeSessionPrefill,
} from './session-prefill.js'

afterEach(() => resetSessionPrefill())

function queue(request) {
  return queueSessionPrefill({
    ...request,
    attach: request.attach || (() => ({ ok: true })),
  })
}

describe('session-scoped replication prefill', () => {
  it('registers in the official input dock, which remains mounted for a blank-session Hero', () => {
    const source = readFileSync(new URL('./mount.js', import.meta.url), 'utf8')
    assert.match(source, /SESSION_PREFILL_SLOT = 'conversation\.input\.dock'/)
    assert.match(source, /ctx\.slots\.inject\(SESSION_PREFILL_SLOT,/)
    assert.doesNotMatch(source, /SESSION_PREFILL_SLOT = 'conversation\.composer\.dock'/)
  })

  it('wires queued intents into the mounted official composer consumer', () => {
    const source = readFileSync(new URL('./mount.js', import.meta.url), 'utf8')
    assert.match(
      source,
      /const intent = useSyncExternalStore\(\s*prefill.subscribeSessionPrefill,\s*prefill.getPendingSessionPrefill,/s,
    )
  })

  it('writes one exact prompt through target inputActions only', async () => {
    const prompt = '/video-deconstruct\n\n完整正文'
    const completion = queue({ targetSessionId: 'new-session', prompt })
    const writes = []

    assert.equal(consumeSessionPrefill(getPendingSessionPrefill(), {
      sessionId: 'old-session',
      draft: '',
      inputActions: { setDraft(next) { writes.push(next) } },
    }), 'waiting')
    assert.deepEqual(writes, [])

    assert.equal(consumeSessionPrefill(getPendingSessionPrefill(), {
      sessionId: 'new-session',
      draft: '',
      inputActions: { setDraft(next) { writes.push(next) } },
    }), 'consumed')
    assert.deepEqual(await completion, { ok: true, via: 'input-actions' })
    assert.deepEqual(writes, [prompt])
    assert.equal(consumeSessionPrefill(getPendingSessionPrefill(), {
      sessionId: 'new-session', draft: '', inputActions: { setDraft() { writes.push('again') } },
    }), 'waiting')
    assert.deepEqual(writes, [prompt])
  })

  it('protects an existing target draft without attaching replacement text', async () => {
    let attachmentWrites = 0
    const completion = queue({
      targetSessionId: 'blank-reused',
      prompt: '/video-deconstruct\n\n正文',
      attach() { attachmentWrites += 1; return { ok: true } },
    })
    const writes = []
    assert.equal(consumeSessionPrefill(getPendingSessionPrefill(), {
      sessionId: 'blank-reused',
      draft: '用户尚未发送的草稿',
      inputActions: { setDraft(next) { writes.push(next) } },
    }), 'protected')
    assert.deepEqual(await completion, { ok: false, error: 'draft-protected' })
    assert.deepEqual(writes, [])
    assert.equal(attachmentWrites, 0)
  })

  it('keeps the draft empty after an attachment-full failure so a retry can complete', async () => {
    let attachmentCount = 8
    let draft = ''
    const slot = {
      sessionId: 'new-session',
      get draft() { return draft },
      inputActions: { setDraft(next) { draft = next } },
    }
    const attach = () => {
      if (attachmentCount >= 8) return { ok: false, reason: 'quota-exceeded' }
      attachmentCount += 1
      return { ok: true }
    }

    const full = queue({ targetSessionId: 'new-session', prompt: '复刻提示词', attach })
    assert.equal(consumeSessionPrefill(getPendingSessionPrefill(), slot), 'attach-full')
    assert.deepEqual(await full, { ok: false, error: 'attach-full' })
    assert.equal(draft, '')

    attachmentCount = 7
    const retry = queue({ targetSessionId: 'new-session', prompt: '复刻提示词', attach })
    assert.equal(consumeSessionPrefill(getPendingSessionPrefill(), slot), 'consumed')
    assert.deepEqual(await retry, { ok: true, via: 'input-actions' })
    assert.equal(draft, '复刻提示词')
  })

  it('does not let a delayed old composer consume a newer target intent', async () => {
    const completion = queue({ targetSessionId: 'new-session', prompt: '正文' })
    const writes = []
    assert.equal(consumeSessionPrefill(getPendingSessionPrefill(), {
      sessionId: 'old-session', draft: '', inputActions: { setDraft(next) { writes.push(next) } },
    }), 'waiting')
    assert.equal(consumeSessionPrefill(getPendingSessionPrefill(), {
      sessionId: 'new-session', draft: '', inputActions: { setDraft(next) { writes.push(next) } },
    }), 'consumed')
    assert.deepEqual(await completion, { ok: true, via: 'input-actions' })
    assert.deepEqual(writes, ['正文'])
  })

  it('notifies an already-mounted consumer when an intent is queued', async () => {
    const writes = []
    const unsubscribe = subscribeSessionPrefill(() => {
      const intent = getPendingSessionPrefill()
      if (!intent) return
      consumeSessionPrefill(intent, {
        sessionId: 'mounted-target',
        draft: '',
        inputActions: { setDraft(next) { writes.push(next) } },
      })
    })

    const completion = queue({ targetSessionId: 'mounted-target', prompt: '挂载后排队' })
    assert.deepEqual(await completion, { ok: true, via: 'input-actions' })
    assert.deepEqual(writes, ['挂载后排队'])
    unsubscribe()
  })

  it('expires an unconsumed intent and ignores its stale target afterward', async () => {
    const completion = queue({
      targetSessionId: 'expired-target',
      prompt: '超时不应再写入',
      timeoutMs: 0,
    })
    const staleIntent = getPendingSessionPrefill()
    assert.deepEqual(await completion, { ok: false, error: 'composer-missing' })
    assert.equal(getPendingSessionPrefill(), null)

    const writes = []
    assert.equal(consumeSessionPrefill(staleIntent, {
      sessionId: 'expired-target',
      draft: '',
      inputActions: { setDraft(next) { writes.push(next) } },
    }), 'waiting')
    assert.deepEqual(writes, [])
  })

  it('fails safely when target inputActions are unavailable', async () => {
    const completion = queue({ targetSessionId: 'new-session', prompt: '正文' })
    assert.equal(consumeSessionPrefill(getPendingSessionPrefill(), {
      sessionId: 'new-session', draft: '', inputActions: undefined,
    }), 'rejected')
    assert.deepEqual(await completion, { ok: false, error: 'composer-rejected' })
  })

  it('rejects a competing CTA without replacing the admitted intent', async () => {
    const first = queue({ targetSessionId: 'first', prompt: '一' })
    const second = queue({ targetSessionId: 'second', prompt: '二' })
    assert.deepEqual(await second, { ok: false, error: 'composer-busy' })
    assert.equal(consumeSessionPrefill(getPendingSessionPrefill(), {
      sessionId: 'first', draft: '', inputActions: { setDraft() {} },
    }), 'consumed')
    assert.deepEqual(await first, { ok: true, via: 'input-actions' })
  })
})

describe('append mode for add-to-session', () => {
  it('appends after a blank line and keeps the existing draft and attachment flow', async () => {
    let attached = 0
    const completion = queue({ targetSessionId: 's', prompt: 'COLLECTION', mode: 'append', attach() { attached += 1; return { ok: true } } })
    let draft = '我的问题：先看这个'
    const slot = {
      sessionId: 's',
      get draft() { return draft },
      // mount consumer marks inline images as protected; append must ignore it.
      protected: true,
      phase: 'plain',
      inputActions: { setDraft(next) { draft = next } },
    }
    assert.equal(consumeSessionPrefill(getPendingSessionPrefill(), slot), 'consumed')
    assert.deepEqual(await completion, { ok: true, via: 'input-actions', appended: true })
    assert.equal(draft, '我的问题：先看这个\n\nCOLLECTION')
    assert.equal(attached, 1)
  })

  it('appends to an empty draft without a leading blank line', async () => {
    const completion = queue({ targetSessionId: 's', prompt: 'COLLECTION', mode: 'append' })
    const writes = []
    assert.equal(consumeSessionPrefill(getPendingSessionPrefill(), {
      sessionId: 's', draft: '', inputActions: { setDraft(next) { writes.push(next) } },
    }), 'consumed')
    assert.deepEqual(await completion, { ok: true, via: 'input-actions', appended: true })
    assert.deepEqual(writes, ['COLLECTION'])
  })

  it('refuses only a non-plain composer phase and never writes or attaches', async () => {
    let attached = 0
    const completion = queue({ targetSessionId: 's', prompt: 'COLLECTION', mode: 'append', attach() { attached += 1; return { ok: true } } })
    const writes = []
    assert.equal(consumeSessionPrefill(getPendingSessionPrefill(), {
      sessionId: 's', draft: '已有草稿', phase: 'command', inputActions: { setDraft(next) { writes.push(next) } },
    }), 'protected')
    assert.deepEqual(await completion, { ok: false, error: 'draft-protected' })
    assert.deepEqual(writes, [])
    assert.equal(attached, 0)
  })

  it('readback waits for the exact appended draft', async () => {
    let draft = 'keep'
    const completion = queue({ targetSessionId: 's', prompt: 'COLLECTION', mode: 'append', requireReadback: true, attach: () => ({ ok: true }) })
    const slot = { sessionId: 's', get draft() { return draft }, inputActions: { setDraft(next) { draft = next } } }
    assert.equal(consumeSessionPrefill(getPendingSessionPrefill(), slot), 'waiting')
    assert.equal(draft, 'keep\n\nCOLLECTION')
    assert.equal(consumeSessionPrefill(getPendingSessionPrefill(), { sessionId: 's', draft: 'keep\n\nCOLLECTION' }), 'consumed')
    assert.deepEqual(await completion, { ok: true, via: 'input-actions', appended: true })
  })
})

it('readback handoff does not claim success from a void setDraft call', async () => {
  let rollbacks = 0
  const completion = queueSessionPrefill({ targetSessionId: 's', prompt: 'expected', requireReadback: true, timeoutMs: 5,
    attach: () => ({ ok: true, rollback: () => { rollbacks++ } }) })
  const intent = getPendingSessionPrefill()
  assert.equal(consumeSessionPrefill(intent, { sessionId: 's', draft: '', inputActions: { setDraft() {} } }), 'waiting')
  assert.equal(getPendingSessionPrefill(), intent)
  assert.deepEqual(await completion, { ok: false, error: 'composer-missing' })
  assert.equal(rollbacks, 1)
  assert.equal(consumeSessionPrefill(intent, { sessionId: 's', draft: 'expected' }), 'waiting')
})
it('readback requires the exact prompt from the intended session and protects native images', async () => {
  const done = queueSessionPrefill({ targetSessionId: 's', prompt: 'expected', requireReadback: true, attach: () => ({ ok: true }) })
  const intent = getPendingSessionPrefill()
  consumeSessionPrefill(intent, { sessionId: 's', draft: '', inputActions: { setDraft() {} } })
  assert.equal(consumeSessionPrefill(intent, { sessionId: 'other', draft: 'expected' }), 'waiting')
  assert.equal(consumeSessionPrefill(intent, { sessionId: 's', draft: 'different' }), 'waiting')
  assert.equal(consumeSessionPrefill(intent, { sessionId: 's', draft: 'expected' }), 'consumed')
  assert.equal((await done).ok, true)
  let added = false
  const blocked = queueSessionPrefill({ targetSessionId: 's', prompt: 'expected', attach: () => { added = true; return { ok: true } } })
  consumeSessionPrefill(getPendingSessionPrefill(), { sessionId: 's', draft: '', protected: true })
  assert.deepEqual(await blocked, { ok: false, error: 'draft-protected' })
  assert.equal(added, false)
})

it('recovers own projected prompt after timeout without overwriting it or duplicating attachments', async () => {
  let draft = '', attached = false, ownWrite = false, writes = 0
  const attach = () => { assert.equal(attached, false); attached = true; return { ok: true, rollback: () => { attached = false } } }
  const first = queueSessionPrefill({ targetSessionId: 's', prompt: 'own prompt', requireReadback: true, timeoutMs: 5, attach,
    onDraftWritten: () => { ownWrite = true } })
  consumeSessionPrefill(getPendingSessionPrefill(), { sessionId: 's', draft, inputActions: { setDraft(text) { draft = text; writes++ } } })
  assert.deepEqual(await first, { ok: false, error: 'composer-missing' })
  assert.equal(attached, false); assert.equal(draft, 'own prompt'); assert.equal(ownWrite, true)
  const retry = queueSessionPrefill({ targetSessionId: 's', prompt: 'own prompt', requireReadback: true, resumeOwnPrompt: ownWrite, attach })
  consumeSessionPrefill(getPendingSessionPrefill(), { sessionId: 's', draft, inputActions: { setDraft() { throw new Error('must preserve projected draft') } } })
  assert.equal((await retry).ok, true); assert.equal(attached, true); assert.equal(writes, 1)
})
it('a recovery attempt preserves edits made after its original prompt write', async () => {
  let attached = false
  const retry = queueSessionPrefill({ targetSessionId: 's', prompt: 'own prompt', requireReadback: true, resumeOwnPrompt: true,
    attach: () => { attached = true; return { ok: true } } })
  consumeSessionPrefill(getPendingSessionPrefill(), { sessionId: 's', draft: 'own prompt plus my edits', inputActions: { setDraft() { throw new Error('must not overwrite') } } })
  assert.deepEqual(await retry, { ok: false, error: 'draft-protected' }); assert.equal(attached, false)
})

describe('overwrite mode and phase guard', () => {
  it('clears existing attachments before attaching and replaces the draft when overwrite is true', async () => {
    const order = []
    let draft = '旧草稿'
    const completion = queueSessionPrefill({
      targetSessionId: 's-overwrite',
      prompt: '新草稿',
      overwrite: true,
      attach() {
        order.push('attach')
        return { ok: true }
      },
    })
    assert.equal(consumeSessionPrefill(getPendingSessionPrefill(), {
      sessionId: 's-overwrite',
      draft,
      phase: 'plain',
      protected: true,
      attachmentIds: ['old-1'],
      clearAttachments() { order.push('clear') },
      inputActions: {
        setDraft(next) {
          order.push(`setDraft:${next}`)
          draft = next
        },
      },
    }), 'consumed')
    assert.deepEqual(await completion, { ok: true, via: 'input-actions' })
    assert.deepEqual(order, ['clear', 'attach', 'setDraft:新草稿'])
    assert.equal(draft, '新草稿')
  })

  it('falls back to inputActions.removeAttachment when clearAttachments is absent', async () => {
    const removed = []
    const completion = queueSessionPrefill({
      targetSessionId: 's-fallback',
      prompt: '新草稿',
      overwrite: true,
      attach: () => ({ ok: true }),
    })
    assert.equal(consumeSessionPrefill(getPendingSessionPrefill(), {
      sessionId: 's-fallback',
      draft: '旧草稿',
      phase: 'plain',
      protected: true,
      attachmentIds: ['att-a', 'att-b'],
      inputActions: {
        removeAttachment(id) { removed.push(id) },
        setDraft() {},
      },
    }), 'consumed')
    assert.deepEqual(await completion, { ok: true, via: 'input-actions' })
    assert.deepEqual(removed, ['att-a', 'att-b'])
  })

  it('completes immediately when overwrite targets an identical plain draft under requireReadback', async () => {
    let cleared = 0
    let wroteDraft = 0
    let draftWrittenHook = 0
    const completion = queueSessionPrefill({
      targetSessionId: 's-same',
      prompt: '相同文本',
      overwrite: true,
      requireReadback: true,
      timeoutMs: 20,
      onDraftWritten() { draftWrittenHook += 1 },
      attach: () => ({ ok: true }),
    })
    assert.equal(consumeSessionPrefill(getPendingSessionPrefill(), {
      sessionId: 's-same',
      draft: '相同文本',
      phase: 'plain',
      protected: true,
      hasOccurrences: false,
      clearAttachments() { cleared += 1 },
      inputActions: { setDraft() { wroteDraft += 1 } },
    }), 'consumed')
    assert.deepEqual(await completion, { ok: true, via: 'input-actions' })
    assert.equal(cleared, 1)
    assert.equal(wroteDraft, 1)
    assert.equal(draftWrittenHook, 1)
  })

  it('refuses non-plain composer phases with composer-busy and never clears or overwrites', async () => {
    for (const phase of ['adjudicating', 'claimed', 'submitting', 'sending']) {
      let cleared = 0
      let attached = 0
      let writes = 0
      const completion = queueSessionPrefill({
        targetSessionId: `s-${phase}`,
        prompt: '新草稿',
        overwrite: true,
        attach() { attached += 1; return { ok: true } },
      })
      assert.equal(consumeSessionPrefill(getPendingSessionPrefill(), {
        sessionId: `s-${phase}`,
        draft: '旧草稿',
        phase,
        protected: true,
        clearAttachments() { cleared += 1 },
        inputActions: { setDraft() { writes += 1 } },
      }), 'rejected')
      assert.deepEqual(await completion, { ok: false, error: 'composer-busy' })
      assert.equal(cleared, 0)
      assert.equal(attached, 0)
      assert.equal(writes, 0)
    }
  })

  it('aborts cleanly before attach and setDraft when clearAttachments throws', async () => {
    let attached = 0
    let writes = 0
    const completion = queueSessionPrefill({
      targetSessionId: 's-clear-fail',
      prompt: '新草稿',
      overwrite: true,
      attach() { attached += 1; return { ok: true } },
    })
    assert.equal(consumeSessionPrefill(getPendingSessionPrefill(), {
      sessionId: 's-clear-fail',
      draft: '旧草稿',
      phase: 'plain',
      protected: true,
      clearAttachments() { throw new Error('clear boom') },
      inputActions: { setDraft() { writes += 1 } },
    }), 'rejected')
    assert.deepEqual(await completion, { ok: false, error: 'composer-rejected' })
    assert.equal(attached, 0)
    assert.equal(writes, 0)
  })
})
