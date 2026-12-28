/**
 * Message-source kind for browser-context snapshot messages.
 *
 * Snapshot supersession uses the source kind and `form: 'snapshot'`.
 * A browser snapshot only supersedes context from the same source.
 *
 * @module
 */

// Alpha.2 exports ContextFormed only from the package root. Both hosts share the /types map.
import type { ContextFormed } from '@deepseek-ai/dsh-llm'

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
