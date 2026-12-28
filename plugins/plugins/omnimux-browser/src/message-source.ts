/**
 * Message-source kind for browser-context snapshot messages.
 *
 * Snapshot supersession uses the source kind and `form: 'snapshot'`.
 * A browser snapshot only supersedes context from the same source.
 *
 * @module
 */

import type { ContextFormed } from '@deepseek-ai/dsh-llm/types'

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'omnimux-browser-context': {
      kind: 'omnimux-browser-context'
      /** Producer identity, kept for transcript grouping. */
      plugin: string
    } & ContextFormed
  }
}

export {}
