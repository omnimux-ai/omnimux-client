import { lookup } from 'node:dns/promises'
import { request as httpRequest } from 'node:http'
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https'
import { isIP } from 'node:net'
import { Readable, Transform, pipeline } from 'node:stream'
import { connect as tlsConnect } from 'node:tls'
import { createBrotliDecompress, createUnzip } from 'node:zlib'
import { isHttpsSyntheticProxyAllowed, resolveEnvProxyForUrl } from './proxy-policy.js'
import { isAllowedPublicPort, isPrivateHost, isSyntheticProxyIpv4, normalizeHostname } from './public-host.js'

// Product images are the largest body expected by this transport.
export const PRODUCT_IMAGE_MAX_BYTES = 8 * 1024 * 1024

function taggedError(code, message, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra })
}

/** Resolve once inside the socket lookup: the checked answer is the connected address. */
export function publicLookup(resolver = lookup, options = {}) {
  const allowCheck = typeof options?.allowSyntheticProxyForHostname === 'function'
    ? options.allowSyntheticProxyForHostname
    : null
  const allowHttpsSynthetic = options?.allowHttpsSyntheticProxy === true && typeof options?.protocol === 'string'
    ? options.protocol
    : null
  return (hostname, lookupOptions, callback) => {
    const normalizedHost = normalizeHostname(hostname)
    Promise.resolve().then(async () => {
      const allowSyntheticByList = Boolean(
        allowCheck
        && normalizedHost
        && !isIP(normalizedHost)
        && !isPrivateHost(normalizedHost)
        && allowCheck(normalizedHost) === true,
      )
      const allowSyntheticByHttps = Boolean(
        options?.allowHttpsSyntheticProxy === true
        && allowHttpsSynthetic
        && isHttpsSyntheticProxyAllowed(allowHttpsSynthetic, normalizedHost),
      )
      const allowSyntheticProxy = allowSyntheticByList || allowSyntheticByHttps
      const addresses = await resolver(hostname, { all: true, verbatim: true })
      if (!Array.isArray(addresses) || addresses.length === 0) {
        throw taggedError('non-public-ip', 'remote host resolved to a non-public address')
      }
      const rejected = []
      for (const entry of addresses) {
        const address = entry?.address
        const family = entry?.family
        if (!isIP(address) || isIP(address) !== family) {
          rejected.push({ address, family, fakeIp: false })
          continue
        }
        if (!isPrivateHost(address)) continue
        if (allowSyntheticProxy && family === 4 && isSyntheticProxyIpv4(address)) continue
        rejected.push({ address, family, fakeIp: family === 4 && isSyntheticProxyIpv4(address) })
      }
      if (rejected.length > 0) {
        const onlyFakeIp = rejected.every((item) => item.fakeIp)
        throw taggedError(
          onlyFakeIp ? 'proxy-fake-ip-blocked' : 'non-public-ip',
          'remote host resolved to a non-public address',
        )
      }
      if (lookupOptions?.all) callback(null, addresses)
      else callback(null, addresses[0].address, addresses[0].family)
    }).catch((error) => callback(error))
  }
}

function handleIncomingResponse(incoming, req, init, deps, resolve, reject) {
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
      strategy: { highWaterMark: body.readableHighWaterMark, size: (chunk) => chunk.byteLength },
    })
    resolve(new Response(stream, { status, headers }))
  } catch (error) {
    body.destroy()
    if (body !== incoming) incoming.destroy()
    req.destroy()
    reject(error)
  }
}

function buildOriginHeaders(rawHeaders) {
  const headers = Object.fromEntries(new Headers(rawHeaders).entries())
  delete headers['proxy-authorization']
  headers['accept-encoding'] = 'identity'
  return headers
}

function wrapProxyTransportError(error) {
  if (!error || typeof error !== 'object') return taggedError('proxy-connect-failed', 'upstream proxy connection failed')
  const name = error.name
  const code = error.code
  if (name === 'AbortError' || name === 'TimeoutError' || code === 'ABORT_ERR' || code === 'ETIMEDOUT') {
    return error
  }
  if (typeof code === 'string' && code === 'proxy-connect-failed') return error
  return taggedError('proxy-connect-failed', error.message || 'upstream proxy connection failed', { cause: error })
}

function isTlsVerificationError(error) {
  const code = String(error?.code ?? '')
  return /^CERT_/.test(code)
    || code === 'DEPTH_ZERO_SELF_SIGNED_CERT'
    || code === 'ERR_TLS_CERT_ALTNAME_INVALID'
    || code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'
    || code === 'SELF_SIGNED_CERT_IN_CHAIN'
}

function fetchViaHttpProxy(url, init, deps, proxyRoute) {
  const proxyUrl = proxyRoute.url
  const proxyReqImpl = deps.proxyRequest ?? (proxyUrl.protocol === 'https:' ? httpsRequest : httpRequest)
  const originHeaders = buildOriginHeaders(init.headers)
  const proxyPort = proxyUrl.port ? Number(proxyUrl.port) : (proxyUrl.protocol === 'https:' ? 443 : 80)
  const proxyHost = normalizeHostname(proxyUrl.hostname)
  const proxyServername = proxyUrl.protocol === 'https:' && !isIP(proxyHost) ? { servername: proxyHost } : {}

  if (url.protocol === 'http:') {
    return new Promise((resolve, reject) => {
      const headers = {
        ...originHeaders,
        host: url.host,
        ...(proxyRoute.proxyAuthorization ? { 'proxy-authorization': proxyRoute.proxyAuthorization } : {}),
      }
      const req = proxyReqImpl({
        host: proxyHost,
        port: proxyPort,
        method: init.method ?? 'GET',
        path: url.href,
        headers,
        signal: init.signal,
        agent: false,
        ...proxyServername,
      }, (incoming) => handleIncomingResponse(incoming, req, init, deps, resolve, reject))
      req.on('error', (error) => reject(wrapProxyTransportError(error)))
      req.end()
    })
  }

  const targetHost = normalizeHostname(url.hostname)
  const targetIsIp = isIP(targetHost) !== 0
  const targetSni = targetIsIp ? {} : { servername: targetHost }
  const connectAuthority = `${isIP(targetHost) === 6 ? `[${targetHost}]` : targetHost}:443`
  const tlsDial = deps.tlsConnect ?? tlsConnect
  const originReqImpl = deps.request ?? httpsRequest

  return new Promise((resolve, reject) => {
    let settled = false
    let connectReq = null
    let tlsSocket = null
    let originReq = null
    let rawSocket = null
    let tunnelAgent = null
    const cleanupAgent = () => {
      tunnelAgent?.destroy?.()
      tunnelAgent = null
    }
    const onAbort = () => {
      const abortErr = init.signal?.reason instanceof Error
        ? init.signal.reason
        : Object.assign(new Error('request aborted'), { name: 'AbortError', code: 'ABORT_ERR' })
      fail(abortErr)
    }
    const cleanupAbort = () => {
      init.signal?.removeEventListener?.('abort', onAbort)
    }
    const fail = (error) => {
      if (settled) return
      settled = true
      cleanupAbort()
      connectReq?.destroy?.()
      originReq?.destroy?.()
      tlsSocket?.destroy?.()
      rawSocket?.destroy?.()
      cleanupAgent()
      reject(error)
    }
    if (init.signal) {
      if (init.signal.aborted) {
        onAbort()
        return
      }
      init.signal.addEventListener?.('abort', onAbort, { once: true })
    }

    const connectHeaders = {
      host: connectAuthority,
      ...(proxyRoute.proxyAuthorization ? { 'proxy-authorization': proxyRoute.proxyAuthorization } : {}),
    }
    connectReq = proxyReqImpl({
      host: proxyHost,
      port: proxyPort,
      method: 'CONNECT',
      path: connectAuthority,
      headers: connectHeaders,
      agent: false,
      ...proxyServername,
    })

    connectReq.on('error', (error) => {
      fail(wrapProxyTransportError(error))
    })

    connectReq.on('connect', (connectRes, socket, head) => {
      rawSocket = socket
      if (settled || init.signal?.aborted) {
        socket?.destroy?.()
        return
      }
      if (connectRes.statusCode !== 200) {
        socket?.destroy?.()
        fail(taggedError('proxy-connect-failed', 'upstream proxy rejected CONNECT tunnel', { status: connectRes.statusCode }))
        return
      }
      socket.on('error', (error) => {
        fail(wrapProxyTransportError(error))
      })
      if (head && head.length > 0) socket.unshift(head)
      try {
        tlsSocket = tlsDial({
          socket,
          ...targetSni,
          rejectUnauthorized: true,
        })
      } catch (error) {
        fail(error)
        return
      }
      tlsSocket.on('error', (error) => {
        if (isTlsVerificationError(error)) {
          fail(taggedError('tls-cert-invalid', error.message || 'TLS certificate verification failed', { cause: error }))
          return
        }
        fail(error)
      })
      // Node's http(s).request only adopts a pre-connected socket via Agent.createConnection,
      // not `agent: false` with a top-level `createConnection` option.
      tunnelAgent = new HttpsAgent({ keepAlive: false })
      tunnelAgent.createConnection = () => tlsSocket
      originReq = originReqImpl({
        host: targetHost,
        port: 443,
        method: init.method ?? 'GET',
        path: `${url.pathname}${url.search}`,
        headers: { ...originHeaders, host: url.host },
        agent: tunnelAgent,
        signal: init.signal,
        ...targetSni,
        rejectUnauthorized: true,
      }, (incoming) => {
        if (settled) {
          incoming.destroy()
          return
        }
        settled = true
        const cleanupDone = () => {
          cleanupAbort()
          cleanupAgent()
        }
        incoming.once('close', cleanupDone)
        originReq.once('close', cleanupDone)
        handleIncomingResponse(incoming, originReq, init, deps, resolve, reject)
      })
      originReq.once('close', () => {
        if (!settled) cleanupAbort()
        cleanupAgent()
      })
      originReq.on('error', (error) => {
        fail(error)
      })
      originReq.end()
    })

    connectReq.on('response', (res) => {
      res.resume()
      fail(taggedError('proxy-connect-failed', 'upstream proxy rejected CONNECT tunnel', { status: res.statusCode }))
    })

    connectReq.end()
  })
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
  const hasExplicitEnv = deps.proxyEnv !== undefined
  const shouldCheckEnvProxy = deps.allowEnvProxy === true && (hasExplicitEnv || !deps.request)
  const env = hasExplicitEnv ? deps.proxyEnv : (shouldCheckEnvProxy ? process.env : null)
  const proxyRoute = shouldCheckEnvProxy && env
    ? resolveEnvProxyForUrl(url, env)
    : { kind: 'direct' }
  if (proxyRoute.kind === 'unsupported') {
    return Promise.reject(
      taggedError('proxy-connect-failed', `unsupported proxy configuration (${proxyRoute.reason})`),
    )
  }
  if (proxyRoute.kind === 'proxy') {
    return fetchViaHttpProxy(url, init, deps, proxyRoute)
  }

  const request = deps.request ?? (url.protocol === 'https:' ? httpsRequest : httpRequest)
  const normalizedHost = normalizeHostname(url.hostname)
  return new Promise((resolve, reject) => {
    const req = request(url, {
      method: init.method ?? 'GET',
      headers: buildOriginHeaders(init.headers),
      signal: init.signal,
      agent: false,
      lookup: publicLookup(deps.lookup, {
        protocol: url.protocol,
        allowSyntheticProxyForHostname: deps.allowSyntheticProxyForHostname,
        allowHttpsSyntheticProxy: deps.allowHttpsSyntheticProxy === true,
      }),
      // Keep the URL hostname for Host and certificate verification; lookup only selects the address.
      ...(url.protocol === 'https:' && !isIP(normalizedHost)
        ? { servername: normalizedHost, rejectUnauthorized: true }
        : {}),
    }, (incoming) => handleIncomingResponse(incoming, req, init, deps, resolve, reject))
    req.on('error', reject)
    req.end()
  })
}
