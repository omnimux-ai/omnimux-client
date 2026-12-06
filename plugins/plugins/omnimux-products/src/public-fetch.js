import { lookup } from 'node:dns/promises'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { isIP } from 'node:net'
import { Readable, Transform, pipeline } from 'node:stream'
import { createUnzip, createBrotliDecompress } from 'node:zlib'
import { isAllowedPublicPort, isPrivateHost, isSyntheticProxyIpv4, normalizeHostname } from './public-host.js'

// Product images are the largest body expected by this transport.
export const PRODUCT_IMAGE_MAX_BYTES = 8 * 1024 * 1024

/** Resolve once inside the socket lookup: the checked answer is the connected address. */
export function publicLookup(resolver = lookup, options = {}) {
  const allowCheck = typeof options?.allowSyntheticProxyForHostname === 'function'
    ? options.allowSyntheticProxyForHostname
    : null
  return (hostname, lookupOptions, callback) => {
    const normalizedHost = normalizeHostname(hostname)
    Promise.resolve().then(async () => {
      const allowSyntheticProxy = Boolean(
        allowCheck
        && normalizedHost
        && !isIP(normalizedHost)
        && !isPrivateHost(normalizedHost)
        && allowCheck(normalizedHost) === true,
      )
      const addresses = await resolver(hostname, { all: true, verbatim: true })
      const isAllowedAddress = ({ address, family }) => {
        if (!isIP(address) || isIP(address) !== family) return false
        if (!isPrivateHost(address)) return true
        return allowSyntheticProxy && family === 4 && isSyntheticProxyIpv4(address)
      }
      if (!addresses.length || !addresses.every(isAllowedAddress)) {
        throw new Error('remote host resolved to a non-public address')
      }
      if (lookupOptions?.all) callback(null, addresses)
      else callback(null, addresses[0].address, addresses[0].family)
    }).catch((error) => callback(error))
  }
}

/** Single-hop HTTP transport; no redirects or additional DNS lookup are delegated. */
export function publicFetch(input, init = {}, deps = {}) {
  const url = new URL(input)
  if (
    !['http:', 'https:'].includes(url.protocol)
    || url.username
    || url.password
    || !isAllowedPublicPort(url.protocol, url.port)
    || isPrivateHost(url.hostname)
  ) {
    return Promise.reject(new Error('remote URL must use a public HTTP(S) host on a standard port'))
  }
  const request = deps.request ?? (url.protocol === 'https:' ? httpsRequest : httpRequest)
  return new Promise((resolve, reject) => {
    const req = request(url, {
      method: init.method ?? 'GET',
      headers: { ...Object.fromEntries(new Headers(init.headers).entries()), 'accept-encoding': 'identity' },
      signal: init.signal,
      agent: false,
      lookup: publicLookup(deps.lookup, { allowSyntheticProxyForHostname: deps.allowSyntheticProxyForHostname }),
      // Keep the URL hostname for Host and certificate verification; lookup only selects the address.
      ...(url.protocol === 'https:' && !isIP(normalizeHostname(url.hostname)) ? { servername: normalizeHostname(url.hostname) } : {}),
    }, (incoming) => {
      let body = incoming
      try {
        const status = incoming.statusCode ?? 500
        if (!Number.isInteger(status) || status < 200 || status > 599) {
          throw new Error('remote response has an unsupported HTTP status')
        }
        const headers = new Headers()
        for (const [key, value] of Object.entries(incoming.headers)) {
          if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(', ') : String(value))
        }
        if (init.method === 'HEAD' || [204, 205, 304].includes(status)) {
          incoming.on('error', reject)
          incoming.resume()
          resolve(new Response(null, { status, headers }))
          return
        }
        const encoding = headers.get('content-encoding')?.toLowerCase()
        if (encoding === 'gzip' || encoding === 'deflate' || encoding === 'br') {
          const maxDecodedBytes = deps.maxDecodedBytes ?? PRODUCT_IMAGE_MAX_BYTES
          const options = { maxOutputLength: maxDecodedBytes }
          const decoder = encoding === 'br' ? createBrotliDecompress(options) : createUnzip(options)
          let decodedBytes = 0
          // maxOutputLength is not enforced by zlib when decoding a stream.
          body = new Transform({
            transform(chunk, _encoding, callback) {
              decodedBytes += chunk.length
              if (decodedBytes > maxDecodedBytes) {
                callback(new Error('decoded response exceeds byte limit'))
                return
              }
              callback(null, chunk)
            },
          })
          pipeline(incoming, decoder, body, () => {
            if (!req.destroyed) req.destroy()
          })
          headers.delete('content-length')
          headers.delete('content-encoding')
        } else {
          incoming.on('close', () => {
            if (!incoming.readableEnded && !incoming.complete && !req.destroyed) req.destroy()
          })
        }
        const stream = body === incoming ? Readable.toWeb(incoming) : Readable.toWeb(body, {
          strategy: { highWaterMark: body.readableHighWaterMark, size: chunk => chunk.byteLength },
        })
        resolve(new Response(stream, { status, headers }))
      } catch (error) {
        body.destroy()
        if (body !== incoming) incoming.destroy()
        req.destroy()
        reject(error)
      }
    })
    req.on('error', reject)
    req.end()
  })
}
