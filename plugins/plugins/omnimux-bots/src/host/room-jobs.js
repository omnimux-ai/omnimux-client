import { createTurnToolTracker, textOf } from './delivery.js'

// tool-jobs puts the job ID in the first line, not the source metadata.
// A user quoting that line or a truncated notice without an ID cannot bind.
function noticeJob(message) {
  if (message?.source?.kind !== 'tool-jobs' || message.source.form !== 'notice') return
  return /^background job (\S+)(?=\s|$)/.exec(textOf(message.content))?.[1]
}

// Use the same ownership and completion rules for the live event stream and
// for a replay of the member's own journal. Do not read/consume job output.
export function createRoomJobTracker(owner, key) {
  const jobs = new Map()
  const calls = new Set()
  const replies = []
  let tools
  let original = false
  let following = false
  let unrelated = false
  let waiting = false
  let terminal
  let chunks = []

  function observe(event) {
    if (terminal || !event?.type && !event?.kind) return
    const { data } = event
    const type = event.type ?? event.kind
    if (following) tools.observe(event)
    if (type === 'turn/start') {
      original = following = unrelated = false
      calls.clear()
      chunks = []
    } else if (type === 'user/message') {
      const src = data?.source
      if (!waiting && (src?.idempotencyKey === key || src?.rpcId === key)) {
        original = true
        return
      }
      const id = noticeJob(data)
      if (jobs.get(id)?.settled) {
        jobs.delete(id)
        if (waiting && !following) {
          following = true
          tools = createTurnToolTracker()
        }
      } else if (waiting && src?.kind !== 'runtime-context') {
        unrelated = true
      }
    } else if (type === 'tool/call' && (original || following) && data?.callId) {
      calls.add(data.callId)
    } else if (type === 'job/registered' && (original || following) && data?.owner === owner &&
        data.jobId && calls.has(data.toolCall?.rootCallId ?? data.toolCall?.callId)) {
      jobs.set(data.jobId, {})
    } else if (type === 'job/settled' && data?.owner === owner && jobs.has(data.jobId)) {
      jobs.get(data.jobId).settled = true
    } else if (type === 'agent/inbox/spliced' && jobs.size) {
      for (const msg of data?.inserted ?? []) {
        const job = jobs.get(noticeJob(msg))
        if (job) job.queued = true
      }
    } else if (following && (type === 'assistant/message' || type === 'text')) {
      const chunk = textOf(data?.message?.content ?? data?.message ?? event.text ?? event.content)
      if (chunk) chunks.push(chunk)
    } else if ((original || following) && ['turn/end', 'turn/error', 'turn/cancelled'].includes(type)) {
      const ok = type === 'turn/end' && ['completed', 'done', 'max-tokens'].includes(data?.reason?.kind)
      // Foreground tools register jobs too. Only jobs that outlive their
      // starting turn or have an outstanding notice need another answer.
      for (const [id, job] of jobs) {
        if (job.settled && !job.queued && !job.pending) jobs.delete(id)
        else job.pending = true
      }
      if (following) {
        if (!ok || unrelated || tools.interrupted().length) terminal = { status: 'stopped', stoppedByJob: true }
        else {
          const text = chunks.join('').trim() || (typeof event.text === 'string' ? event.text.trim() : '')
          if (text) replies.push(text)
          if (!jobs.size) terminal = text ? { status: 'done', text: replies.join('\n\n') } : { status: 'stopped', stoppedByJob: true }
        }
      } else if (!ok || !jobs.size) {
        // The normal turn listener owns the original response.
        terminal = { normal: true }
      } else waiting = true
      original = following = false
    }
  }

  function result() {
    if (!waiting) return
    if (terminal) return terminal
    if (following) return { status: 'running', phase: 'answer' }
    return { status: 'running', phase: [...jobs.values()].every(job => job.settled) ? 'notice' : 'job' }
  }

  return { observe, result, jobIds: () => [...jobs.keys()] }
}
