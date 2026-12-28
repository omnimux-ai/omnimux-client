/**
 * Message-source kind for viewer-authored context messages.
 *
 * A distinct source kind attributes deferred context to the viewer.
 *
 * @module
 */

import type {} from '@deepseek-ai/dsh-llm/types'

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'omnimux-viewer': {
      kind: 'omnimux-viewer'
      /** Producer identity, kept for transcripts that group by plugin. */
      plugin: string
    }
  }
}

export {}
