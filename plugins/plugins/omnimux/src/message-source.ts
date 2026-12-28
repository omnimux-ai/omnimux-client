/**
 * Message-source kinds declared for omnimux context injection messages.
 *
 * The session model pin and the workbench viewport have separate kinds so
 * their sources stay distinguishable in transcripts.
 *
 * - `omnimux-session-model` — `session/context-injector.js`
 * - `omnimux-workbench` — `workbench/context-injector.js`
 *
 * Runtime values live in `./message-source.js` (this package is plain JS).
 *
 * @module
 */

// Alpha.2 exports ContextFormed only from the package root. Both hosts share the /types map.
import type { ContextFormed } from '@deepseek-ai/dsh-llm'

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'omnimux-session-model': {
      kind: 'omnimux-session-model'
      /** Producer identity, kept for transcript grouping. */
      plugin: string
    } & ContextFormed
    'omnimux-workbench': {
      kind: 'omnimux-workbench'
      /** Producer identity, kept for transcript grouping. */
      plugin: string
    } & ContextFormed
  }
}

export {}
