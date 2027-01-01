import { randomUUID } from 'node:crypto'
import { ProductsError } from './errors.js'
import { presentedInOrder } from './topic-confirmation.js'

// DSH emits the tool result before the assistant has finished its reply. A cancelled
// or abandoned response must not create history, even if inference succeeded.
export function createTopicPresentation(ctx, store) {
  const drafts = new WeakMap()
  const writes = new WeakMap()
  const failed = new WeakMap()

  ctx?.on?.('session/event', (session, event) => {
    const draft = drafts.get(session)
    if (!draft || event.data?.turn !== draft.turn) return
    if (event.type === 'assistant/message' && !event.data.interrupted) {
      draft.shown = presentedInOrder(event.data.message, draft.topics)
      return
    }
    if (event.type !== 'turn/end') return
    drafts.delete(session)
    if (event.data.reason?.kind !== 'completed' || !draft.shown) return
    const { productId, batchId, topics, topicIds, fence } = draft
    const write = store.saveBatch(productId, { batchId, topics, topicIds, fence }).catch(error => {
      failed.set(session, draft)
      console.warn('[omnimux-products] unable to save presented topics', error instanceof ProductsError ? error.code : 'topic-storage-failed')
    })
    writes.set(session, write)
  })
  ctx?.on?.('session/flush', session => writes.get(session))

  function stage(session, productId, batchId, topics, fence) {
    const agents = ctx?.agents ?? ctx?.get?.('agents')
    const boundary = agents?.turnBoundaryOf?.(session)
    if (typeof ctx?.on !== 'function' || !Number.isSafeInteger(boundary?.openTurnStartSeq)) {
      throw new ProductsError('topic-unavailable', '无法核实对话，请从产品页生成选题。')
    }
    const prior = drafts.get(session)
    if (prior?.turn === boundary.lastTurn) {
      if (prior.batchId !== batchId) throw new ProductsError('topic-conflict', '请在下一轮对话中提出另一批选题。')
      return prior.receipt
    }
    const topicIds = topics.map(() => 'top_' + randomUUID())
    const receipt = {
      batchId,
      topics: topics.map(({ keywords, ...fields }, index) => ({
        ...fields, id: topicIds[index], position: index + 1, revision: 1, keywords: keywords.map(word => word.term),
      })),
    }
    drafts.set(session, { turn: boundary.lastTurn, productId, batchId, topics, topicIds, fence, receipt })
    return receipt
  }

  async function retry(session, productId) {
    const draft = failed.get(session)
    if (!draft || draft.productId !== productId) throw new ProductsError('topic-not-found', '没有找到本次对话中未保存的选题。')
    const topics = await store.saveBatch(productId, draft)
    failed.delete(session)
    return { batchId: draft.batchId, topics }
  }

  return { stage, retry, needsRetry: (session, productId) => failed.get(session)?.productId === productId }
}
