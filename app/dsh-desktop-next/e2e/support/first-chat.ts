import type { ChatScriptRule, RecordedChatRequest } from './scripted-gateway.ts'

export const firstChatPrompt = 'Hello from golden test: E2E_GOLDEN_PROMPT_02'

export const firstChatRule = {
  id: 'golden-02-chat',
  // The automatic title request embeds this prompt inside a JSON array.
  match: (request: RecordedChatRequest) => request.lastUserText === firstChatPrompt,
  chunks: ['Alpha-chunk-1 ', 'Beta-chunk-2 ', 'E2E_GOLDEN_REPLY_DONE'],
  chunkDelayMs: 30,
  holdAfterFirstChunk: true,
  holdKey: 'reply',
} satisfies ChatScriptRule
