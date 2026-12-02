import { assertCapabilityEnabled } from '../gate/guard.js'
import { runTweetWriterJob } from './client.js'

export const TWEET_WRITER_CAPABILITY = 'omnimux_tweet_writer'

/**
 * Mount the `tweetWriter` neutral service seam on the OmniMux Hub.
 * Intentionally does NOT register a chat Agent tool in `ctx.tools`.
 *
 * @param {{
 *   provide?: (name: string, value: unknown) => void,
 *   get?: (name: string) => unknown,
 * }} ctx
 * @param {{
 *   hub?: { gate?: object },
 *   gate?: object,
 *   siteBaseUrl?: string,
 *   env?: Record<string, string | undefined>,
 *   fetcher?: typeof fetch,
 *   resolveApiKey: () => Promise<string | undefined> | string | undefined,
 * }} deps
 */
export function mountTweetWriter(ctx, deps) {
  const gate = deps?.gate ?? deps?.hub?.gate ?? ctx?.get?.('gate')

  const api = {
    /**
     * @param {unknown} request
     * @param {{ signal?: AbortSignal }} [options]
     */
    generate(request, options) {
      assertCapabilityEnabled(gate, TWEET_WRITER_CAPABILITY, 'tool')
      return runTweetWriterJob(
        {
          fetcher: deps?.fetcher,
          siteBaseUrl: deps?.siteBaseUrl,
          env: deps?.env,
          resolveApiKey: deps.resolveApiKey,
        },
        request,
        options,
      )
    },
  }

  if (typeof ctx?.provide === 'function') {
    ctx.provide('tweetWriter', api)
  }

  return api
}
