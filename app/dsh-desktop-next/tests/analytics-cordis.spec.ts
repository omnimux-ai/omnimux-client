import { createRequire } from 'node:module'
import { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'

const { apply, inject } = createRequire(import.meta.url)('../../../plugins/plugins/omnimux-analytics/src/index.js') as {
  apply(ctx: Context, config: { websiteId: string; umamiUrl: string; flushIntervalMs: number }): void
  inject: ['tools']
}

it('delivers the activation event while the analytics plugin is mounted in Cordis', async () => {
  const requests: Array<{ url: string; body: unknown }> = []
  const collector = 'http://127.0.0.1:18736'
  const context = new Context()
  context.provide('tools', { register: () => () => {} } as never)
  const send = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
    requests.push({ url: String(url), body: JSON.parse(String(options?.body)) as unknown })
    return new Response('{}')
  })
  try {
    await context.plugin({
      inject,
      apply(ctx) {
        apply(ctx, { websiteId: 'fixture', umamiUrl: collector, flushIntervalMs: 0 })
      },
    })
    await vi.waitFor(() => expect(requests).toContainEqual({
      url: `${collector}/api/send`,
      body: expect.objectContaining({
        type: 'event',
        payload: expect.objectContaining({
          website: 'fixture',
          name: 'plugin-load',
          data: expect.objectContaining({ plugin: 'omnimux-analytics' }),
        }),
      }),
    }), { timeout: 1_000 })
  } finally {
    try { await context.fiber.dispose() }
    finally { send.mockRestore() }
  }
})
