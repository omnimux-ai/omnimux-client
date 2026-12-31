import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { resolveCloudflareApiBaseUrl } from './cf-purge-cache.mjs'
import { downloadRemoteChannelSnapshot } from './r2-dist-sync.mjs'
import { generateEd25519KeyPair, signManifestBytes, verifyManifestBytes } from './sign-release-manifest.mjs'

const script = fileURLToPath(new URL('./r2-dist-sync.mjs', import.meta.url))
const purgeScript = fileURLToPath(new URL('./cf-purge-cache.mjs', import.meta.url))
const good = Buffer.from('good latest bytes')
const tampered = Buffer.from('tampered latest bytes')

async function withServer(metadataSha256, body, fn, extra = {}) {
  const { v2Manifest, v2Sig, versionedBody = body } = extra
  let baseUrl = ''
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1')
    if (url.pathname === '/api/desktop/version-stable.json') {
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify({ version: '2.0.23', channel: 'stable', sha256: { macArm64: metadataSha256 } }))
      return
    }
    if (url.pathname === '/api/desktop/v2/stable.json' && v2Manifest !== undefined) {
      const payload = typeof v2Manifest === 'function' ? v2Manifest(baseUrl) : v2Manifest
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      response.end(payload)
      return
    }
    if (url.pathname === '/api/desktop/v2/stable.json.sig' && v2Sig !== undefined) {
      const payload = typeof v2Sig === 'function' ? v2Sig(baseUrl) : v2Sig
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      response.end(payload)
      return
    }
    if (url.pathname.startsWith('/releases/latest/')) {
      response.writeHead(200, { 'content-length': String(body.length), 'content-type': 'application/octet-stream' })
      if (request.method === 'HEAD') response.end()
      else response.end(body)
      return
    }
    if (url.pathname.startsWith('/releases/v2.0.23/')) {
      response.writeHead(200, { 'content-length': String(versionedBody.length), 'content-type': 'application/octet-stream' })
      if (request.method === 'HEAD') response.end()
      else response.end(versionedBody)
      return
    }
    response.writeHead(404)
    response.end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  baseUrl = `http://127.0.0.1:${port}`
  try {
    return await fn(baseUrl)
  } finally {
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
  }
}

function runVerify(baseUrl, extraArgs = []) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [
      script, 'verify', '--version', '2.0.23', '--required-platforms', 'mac-arm64', '--verify-hashes', ...extraArgs,
    ], {
      env: { ...process.env, OMNIMUX_DIST_BASE_URL: baseUrl },
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('close', status => resolve({ status, stdout, stderr }))
  })
}

test('rejects a sha256 mismatch between metadata and the downloaded latest artifact', async () => {
  await withServer(createHash('sha256').update(good).digest('hex'), tampered, async baseUrl => {
    const result = await runVerify(baseUrl)
    assert.equal(result.status, 1)
    assert.match(result.stdout, /sha256 mismatch/)
  })
})

test('accepts matching metadata and latest artifact hashes', async () => {
  await withServer(createHash('sha256').update(good).digest('hex'), good, async baseUrl => {
    const result = await runVerify(baseUrl)
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.match(result.stdout, /\[SHA256\] mac-arm64/)
  })
})

test('verifies signed Manifest v2 and immutable versioned artifact hashes', async () => {
  const sha = createHash('sha256').update(good).digest('hex')
  const pair = generateEd25519KeyPair()
  const makeManifest = baseUrl => `${JSON.stringify({
    schemaVersion: 2,
    product: 'omnimux',
    channel: 'stable',
    version: '2.0.23',
    publishedAt: '2026-11-26T00:00:00.000Z',
    urgency: 'normal',
    rollout: { percentage: 100, salt: '2.0.23-stable' },
    releaseNotesUrl: 'https://github.com/omnimux-ai/omnimux-client/releases/tag/v2.0.23',
    notes: { zh: [], en: [] },
    artifacts: {
      'darwin-arm64': {
        url: `${baseUrl}/releases/v2.0.23/OmniMux-2.0.23-arm64.dmg`,
        sha256: sha,
        size: good.length,
        minOsVersion: '13.0',
      },
    },
  }, null, 2)}\n`

  await withServer(sha, good, async baseUrl => {
    const ok = await runVerify(baseUrl, ['--require-v2', '--public-key', pair.publicKeyBase64])
    assert.equal(ok.status, 0, ok.stdout + ok.stderr)
    assert.match(ok.stdout, /\[MANIFEST v2 SIG\] verified Ed25519 signature/)
    assert.match(ok.stdout, /\[v2 SHA256\] mac-arm64/)

    const wrongPair = generateEd25519KeyPair()
    const badSig = await runVerify(baseUrl, ['--require-v2', '--public-key', wrongPair.publicKeyBase64])
    assert.equal(badSig.status, 1)
    assert.match(badSig.stdout, /signature verification failed/)

    const emptyKey = await runVerify(baseUrl, ['--require-v2', '--public-key'])
    assert.equal(emptyKey.status, 1)
    assert.match(emptyKey.stderr, /--public-key requires/)
  }, {
    v2Manifest: makeManifest,
    v2Sig: baseUrl => JSON.stringify(signManifestBytes(Buffer.from(makeManifest(baseUrl), 'utf8'), {
      privateKey: pair.privateKeyBase64,
      keyId: 'k1',
    })),
  })
})

test('fails --require-v2 when Manifest v2 is missing', async () => {
  await withServer(createHash('sha256').update(good).digest('hex'), good, async baseUrl => {
    const result = await runVerify(baseUrl, ['--require-v2'])
    assert.equal(result.status, 1)
    assert.match(result.stdout, /\[MANIFEST v2\].*404/)
  })
})

function runR2(baseUrl, cliArgs, env = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [script, ...cliArgs], {
      env: { ...process.env, OMNIMUX_DIST_BASE_URL: baseUrl, ...env },
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('close', status => resolve({ status, stdout, stderr }))
  })
}

test('verify --channel beta validates plain x.y.z promotion without requiring releases/latest/*', async () => {
  const sha = createHash('sha256').update(good).digest('hex')
  const pair = generateEd25519KeyPair()
  let baseUrl = ''
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname.startsWith('/releases/latest/')) {
      res.writeHead(404)
      res.end()
      return
    }
    if (url.pathname === '/api/desktop/version-beta.json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ version: '2.0.45', channel: 'beta', sha256: { macArm64: sha } }))
      return
    }
    const v2 = `${JSON.stringify({
      schemaVersion: 2,
      product: 'omnimux',
      channel: 'beta',
      version: '2.0.45',
      publishedAt: '2026-12-30T00:00:00.000Z',
      urgency: 'normal',
      rollout: { percentage: 100, salt: '2.0.45-beta' },
      releaseNotesUrl: 'https://github.com/omnimux-ai/omnimux-client/releases/tag/v2.0.45',
      notes: { zh: [], en: [] },
      artifacts: {
        'darwin-arm64': {
          url: `${baseUrl}/releases/v2.0.45/OmniMux-2.0.45-arm64.dmg`,
          sha256: sha,
          size: good.length,
          minOsVersion: '13.0',
        },
      },
    }, null, 2)}\n`
    if (url.pathname === '/api/desktop/v2/beta.json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(v2)
      return
    }
    if (url.pathname === '/api/desktop/v2/beta.json.sig') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(signManifestBytes(Buffer.from(v2, 'utf8'), { privateKey: pair.privateKeyBase64, keyId: 'k1' })))
      return
    }
    if (url.pathname === '/releases/v2.0.45/OmniMux-2.0.45-arm64.dmg'
      || url.pathname === '/releases/v2.0.45/OmniMux-2.0.45-x64-Setup.exe') {
      res.writeHead(200, { 'content-length': String(good.length) })
      res.end(req.method === 'HEAD' ? undefined : good)
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${server.address().port}`
  try {
    const res = await runR2(baseUrl, [
      'verify', '--version', '2.0.45', '--channel', 'beta',
      '--required-platforms', 'mac-arm64', '--verify-hashes', '--require-v2',
      '--public-key', pair.publicKeyBase64,
    ])
    assert.equal(res.status, 0, res.stdout + res.stderr)
    assert.match(res.stdout, /\[MANIFEST v2 SIG\] verified Ed25519 signature/)
    assert.match(res.stdout, /\[v2 SHA256\] mac-arm64/)
  } finally {
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
  }
})

test('rollout --dry-run enforces monotonic percentage and signs updated Manifest v2', async () => {
  const sha = createHash('sha256').update(good).digest('hex')
  const pair = generateEd25519KeyPair()
  let baseUrl = ''
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname === '/api/desktop/v2/stable.json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        schemaVersion: 2,
        product: 'omnimux',
        channel: 'stable',
        version: '2.0.45',
        publishedAt: '2026-12-30T00:00:00.000Z',
        urgency: 'normal',
        rollout: { percentage: 30, salt: '2.0.45-stable' },
        releaseNotesUrl: 'https://github.com/omnimux-ai/omnimux-client/releases/tag/v2.0.45',
        notes: { zh: [], en: [] },
        artifacts: {
          'darwin-arm64': { url: `${baseUrl}/releases/v2.0.45/OmniMux-2.0.45-arm64.dmg`, sha256: sha, size: good.length },
        },
      }))
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${server.address().port}`
  try {
    const up = await runR2(baseUrl, [
      'rollout', '--version', '2.0.45', '--channel', 'stable',
      '--rollout-percentage', '100', '--require-signature', '--dry-run', '--json',
    ], { OMNIMUX_UPDATE_SIGNING_PRIVATE_KEY: pair.privateKeyBase64 })
    assert.equal(up.status, 0, up.stderr)
    const upJson = JSON.parse(up.stdout)
    assert.equal(upJson.ok, true)
    assert.equal(upJson.beforePercentage, 30)
    assert.equal(upJson.afterPercentage, 100)
    assert.equal(upJson.changed, true)
    assert.equal(upJson.signed, true)

    const same = await runR2(baseUrl, [
      'rollout', '--version', '2.0.45', '--channel', 'stable',
      '--rollout-percentage', '30', '--dry-run', '--json',
    ])
    assert.equal(same.status, 0, same.stderr)
    assert.equal(JSON.parse(same.stdout).changed, false)

    const down = await runR2(baseUrl, [
      'rollout', '--version', '2.0.45', '--channel', 'stable',
      '--rollout-percentage', '10', '--dry-run', '--json',
    ])
    assert.equal(down.status, 1)
    assert.match(down.stderr, /cannot decrease/)

    const mismatch = await runR2(baseUrl, [
      'rollout', '--version', '2.0.46', '--channel', 'stable',
      '--rollout-percentage', '100', '--dry-run', '--json',
    ])
    assert.equal(mismatch.status, 1)
    assert.match(mismatch.stderr, /version mismatch/)
  } finally {
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
  }
})

test('stop-bleed --dry-run checks live version, reason, signature, and HEAD reachability', async () => {
  const sha = createHash('sha256').update(good).digest('hex')
  const pair = generateEd25519KeyPair()
  const wrongPair = generateEd25519KeyPair()
  let serveArtifact = true
  let baseUrl = ''
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname === '/api/desktop/v2/stable.json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ schemaVersion: 2, product: 'omnimux', channel: 'stable', version: '2.0.46', rollout: { percentage: 100, salt: '2.0.46-stable' }, artifacts: {} }))
      return
    }
    if (url.pathname === '/releases/v2.0.45/OmniMux-2.0.45-arm64.dmg' && serveArtifact) {
      res.writeHead(200, { 'content-length': String(good.length) })
      res.end()
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${server.address().port}`
  const snapDir = mkdtempSync(join(tmpdir(), 'omnimux-stop-bleed-snap-'))
  try {
    const v2Dir = join(snapDir, 'api', 'desktop', 'v2')
    mkdirSync(v2Dir, { recursive: true })
    const rawV2 = `${JSON.stringify({
      schemaVersion: 2,
      product: 'omnimux',
      channel: 'stable',
      version: '2.0.45',
      publishedAt: '2026-12-29T00:00:00.000Z',
      urgency: 'normal',
      rollout: { percentage: 100, salt: '2.0.45-stable' },
      releaseNotesUrl: 'https://github.com/omnimux-ai/omnimux-client/releases/tag/v2.0.45',
      notes: { zh: [], en: [] },
      artifacts: {
        'darwin-arm64': { url: `${baseUrl}/releases/v2.0.45/OmniMux-2.0.45-arm64.dmg`, sha256: sha, size: good.length },
      },
    }, null, 2)}\n`
    writeFileSync(join(v2Dir, 'stable.json'), rawV2)
    writeFileSync(join(v2Dir, 'stable.json.sig'), JSON.stringify(signManifestBytes(Buffer.from(rawV2, 'utf8'), { privateKey: pair.privateKeyBase64, keyId: 'k1' })))
    writeFileSync(join(snapDir, 'api', 'desktop', 'version-stable.json'), JSON.stringify({ version: '2.0.45', channel: 'stable', sha256: { macArm64: sha } }))

    const ok = await runR2(baseUrl, [
      'stop-bleed', '--channel', 'stable', '--expected-live-version', '2.0.46',
      '--target-version', '2.0.45', '--snapshot-dir', snapDir,
      '--reason', 'critical startup crash regression in 2.0.46',
      '--public-key', pair.publicKeyBase64, '--require-signature', '--dry-run', '--json',
    ])
    assert.equal(ok.status, 0, ok.stderr)
    const plan = JSON.parse(ok.stdout)
    assert.equal(plan.ok, true)
    assert.equal(plan.signatureVerified, true)
    assert.equal(plan.reachableArtifacts.length, 1)
    assert.match(plan.warning, /releases\/latest\/*/)
    assert.ok(plan.uploadKeys.indexOf('api/desktop/v2/stable.json.sig') < plan.uploadKeys.indexOf('api/desktop/v2/stable.json'))

    const badSig = await runR2(baseUrl, [
      'stop-bleed', '--channel', 'stable', '--expected-live-version', '2.0.46',
      '--target-version', '2.0.45', '--snapshot-dir', snapDir,
      '--reason', 'critical startup crash regression in 2.0.46',
      '--public-key', wrongPair.publicKeyBase64, '--require-signature', '--dry-run', '--json',
    ])
    assert.equal(badSig.status, 1)
    assert.match(badSig.stderr, /signature verification failed/)

    const badExpected = await runR2(baseUrl, [
      'stop-bleed', '--channel', 'stable', '--expected-live-version', '2.0.47',
      '--target-version', '2.0.45', '--snapshot-dir', snapDir,
      '--reason', 'critical startup crash regression in 2.0.46',
      '--dry-run', '--json',
    ])
    assert.equal(badExpected.status, 1)
    assert.match(badExpected.stderr, /live version mismatch/)

    serveArtifact = false
    const missingArtifact = await runR2(baseUrl, [
      'stop-bleed', '--channel', 'stable', '--expected-live-version', '2.0.46',
      '--target-version', '2.0.45', '--snapshot-dir', snapDir,
      '--reason', 'critical startup crash regression in 2.0.46',
      '--dry-run', '--json',
    ])
    assert.equal(missingArtifact.status, 1)
    assert.match(missingArtifact.stderr, /unreachable/)
  } finally {
    rmSync(snapDir, { recursive: true, force: true })
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
  }
})

function runNodeScript(scriptPath, cliArgs, env = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [scriptPath].concat(cliArgs), {
      env: Object.assign({}, process.env, env),
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('close', status => resolve({ status, stdout, stderr }))
  })
}

async function createMockCloudflareServer({
  accountId = 'test-account-id',
  bucketName = 'omnimux-dist-test',
  zoneId = 'test-zone-id',
  initialObjects = [],
} = {}) {
  const objects = new Map()
  for (const item of initialObjects) {
    objects.set(item.key, { body: item.body, contentType: item.contentType || 'application/octet-stream' })
  }
  const uploadLog = []
  const purgeLog = []
  const listPrefix = `/client/v4/accounts/${accountId}/r2/buckets/${bucketName}/objects`
  const purgePath = `/client/v4/zones/${zoneId}/purge_cache`

  const readBody = req => new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', chunk => { chunks.push(chunk) })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1')
      const auth = String(req.headers.authorization || '')

      if (req.method === 'GET' && url.pathname === listPrefix) {
        const result = []
        for (const [key, entry] of objects.entries()) {
          result.push({ key, size: entry.body.length, uploaded: '2026-12-30T00:00:00.000Z' })
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ success: true, result }))
        return
      }

      if (req.method === 'PUT' && url.pathname.startsWith(`${listPrefix}/`)) {
        const key = decodeURIComponent(url.pathname.slice(listPrefix.length + 1))
        const body = await readBody(req)
        const contentType = String(req.headers['content-type'] || 'application/octet-stream')
        objects.set(key, { body, contentType })
        uploadLog.push({ key, size: body.length, contentType, auth })
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ success: true, result: { etag: 'mock-etag' } }))
        return
      }

      if (req.method === 'POST' && url.pathname === purgePath) {
        const raw = await readBody(req)
        const parsed = JSON.parse(raw.toString('utf8'))
        const files = Array.isArray(parsed.files) ? parsed.files : []
        purgeLog.push({ files, auth })
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ success: true, result: { id: 'purge-ok' } }))
        return
      }

      const cdnKey = url.pathname.slice(1)
      if ((req.method === 'GET' || req.method === 'HEAD') && objects.has(cdnKey)) {
        const entry = objects.get(cdnKey)
        res.writeHead(200, {
          'content-type': entry.contentType,
          'content-length': String(entry.body.length),
        })
        res.end(req.method === 'HEAD' ? undefined : entry.body)
        return
      }

      res.writeHead(404)
      res.end('not found')
    } catch (error) {
      res.writeHead(500, { 'content-type': 'text/plain' })
      res.end(error instanceof Error ? error.message : String(error))
    }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const baseUrl = `http://127.0.0.1:${String(port)}`
  const apiBaseUrl = `${baseUrl}/client/v4`
  return {
    baseUrl,
    apiBaseUrl,
    objects,
    uploadLog,
    purgeLog,
    close: async () => {
      server.closeAllConnections?.()
      await new Promise(resolve => server.close(resolve))
    },
  }
}

function makeInstallerBytes(tag, isExe = false) {
  if (isExe) {
    const header = Buffer.alloc(128, 0)
    header.write('MZ', 0, 'ascii')
    header.writeUInt32LE(0x40, 0x3c)
    Buffer.from([0x50, 0x45, 0x00, 0x00]).copy(header, 0x40)
    return Buffer.concat([header, Buffer.from(`exe-${tag}`, 'utf8')])
  }
  const payload = Buffer.alloc(1024, 0x41)
  payload.write(`dmg-${tag}`, 0, 'utf8')
  const trailer = Buffer.alloc(512, 0)
  trailer.write('koly', 0, 'ascii')
  return Buffer.concat([payload, trailer])
}

test('live subprocess upload beta, rollout, stop-bleed, and cf-purge-cache work against loopback mock Cloudflare', async () => {
  const pair = generateEd25519KeyPair()
  const mock = await createMockCloudflareServer()
  const workDir = mkdtempSync(join(tmpdir(), 'omnimux-mock-cf-'))
  try {
    const artifactsDir = join(workDir, 'artifacts')
    const metadataDir = join(workDir, 'metadata')
    const v2Dir = join(metadataDir, 'v2')
    mkdirSync(artifactsDir, { recursive: true })
    mkdirSync(v2Dir, { recursive: true })

    const arm64 = makeInstallerBytes('2.0.45-arm64', false)
    const x64 = makeInstallerBytes('2.0.45-x64', false)
    const win = makeInstallerBytes('2.0.45-win', true)
    writeFileSync(join(artifactsDir, 'OmniMux-2.0.45-arm64.dmg'), arm64)
    writeFileSync(join(artifactsDir, 'OmniMux-2.0.45-x64.dmg'), x64)
    writeFileSync(join(artifactsDir, 'OmniMux-2.0.45-x64-Setup.exe'), win)

    const shaArm64 = createHash('sha256').update(arm64).digest('hex')
    const shaX64 = createHash('sha256').update(x64).digest('hex')
    const shaWin = createHash('sha256').update(win).digest('hex')

    const v1BetaRaw = `${JSON.stringify({
      version: '2.0.45',
      channel: 'beta',
      sha256: { macArm64: shaArm64, macX64: shaX64, windows: shaWin },
    }, null, 2)}\n`
    const v2BetaRaw = `${JSON.stringify({
      schemaVersion: 2,
      product: 'omnimux',
      channel: 'beta',
      version: '2.0.45',
      publishedAt: '2026-12-30T00:00:00.000Z',
      urgency: 'normal',
      rollout: { percentage: 100, salt: '2.0.45-beta' },
      releaseNotesUrl: 'https://github.com/omnimux-ai/omnimux-client/releases/tag/v2.0.45',
      notes: { zh: [], en: [] },
      artifacts: {
        'darwin-arm64': { url: `${mock.baseUrl}/releases/v2.0.45/OmniMux-2.0.45-arm64.dmg`, sha256: shaArm64, size: arm64.length },
        'darwin-x64': { url: `${mock.baseUrl}/releases/v2.0.45/OmniMux-2.0.45-x64.dmg`, sha256: shaX64, size: x64.length },
        'win32-x64': { url: `${mock.baseUrl}/releases/v2.0.45/OmniMux-2.0.45-x64-Setup.exe`, sha256: shaWin, size: win.length },
      },
    }, null, 2)}\n`
    const v2BetaSigRaw = `${JSON.stringify(signManifestBytes(Buffer.from(v2BetaRaw, 'utf8'), { privateKey: pair.privateKeyBase64, keyId: 'k1' }), null, 2)}\n`

    writeFileSync(join(metadataDir, 'version-beta.json'), v1BetaRaw)
    writeFileSync(join(v2Dir, 'beta.json'), v2BetaRaw)
    writeFileSync(join(v2Dir, 'beta.json.sig'), v2BetaSigRaw)

    // Pre-populate valid older metadata padded to identical byte lengths so we prove
    // JSON/sig objects are never size-skipped while still passing version-advance checks.
    const padToLength = (text, targetLen) => {
      assert.ok(text.length <= targetLen, `seed payload (${String(text.length)}) must fit within target (${String(targetLen)})`)
      return Buffer.from(text.padEnd(targetLen, ' '), 'utf8')
    }
    const seedV1Beta = JSON.stringify({ version: '2.0.44', channel: 'beta', sha256: {} })
    const seedV2Beta = JSON.stringify({
      schemaVersion: 2,
      product: 'omnimux',
      channel: 'beta',
      version: '2.0.44',
      rollout: { percentage: 100, salt: '2.0.44-beta' },
      artifacts: {},
    })
    mock.objects.set('api/desktop/version-beta.json', { body: padToLength(seedV1Beta, v1BetaRaw.length), contentType: 'application/json' })
    mock.objects.set('api/desktop/v2/beta.json', { body: padToLength(seedV2Beta, v2BetaRaw.length), contentType: 'application/json' })
    mock.objects.set('api/desktop/v2/beta.json.sig', { body: Buffer.alloc(v2BetaSigRaw.length, 0x20), contentType: 'application/json' })

    const baseEnv = {
      OMNIMUX_DIST_BASE_URL: mock.baseUrl,
      CLOUDFLARE_API_BASE_URL: mock.apiBaseUrl,
      CLOUDFLARE_ACCOUNT_ID: 'test-account-id',
      CLOUDFLARE_R2_BUCKET: 'omnimux-dist-test',
      CLOUDFLARE_API_TOKEN: 'test-r2-token',
      CLOUDFLARE_PURGE_TOKEN: 'test-purge-token',
      CLOUDFLARE_ZONE_ID: 'test-zone-id',
      OMNIMUX_UPDATE_SIGNING_PRIVATE_KEY: pair.privateKeyBase64,
      OMNIMUX_UPDATE_PUBLIC_KEY: pair.publicKeyBase64,
    }

    // 1. Live upload --channel beta (including CDN HEAD verification, no --skip-verify).
    const upRes = await runNodeScript(script, [
      'upload', '--version', '2.0.45', '--channel', 'beta',
      '--dir', artifactsDir, '--metadata-dir', metadataDir,
    ], baseEnv)
    assert.equal(upRes.status, 0, upRes.stdout + upRes.stderr)
    const betaKeys = mock.uploadLog.map(item => item.key)
    assert.ok(betaKeys.includes('releases/v2.0.45/OmniMux-2.0.45-arm64.dmg'))
    assert.ok(betaKeys.includes('api/desktop/version-beta.json'))
    assert.ok(betaKeys.includes('api/desktop/v2/beta.json.sig'))
    assert.ok(betaKeys.includes('api/desktop/v2/beta.json'))
    assert.ok(betaKeys.indexOf('api/desktop/v2/beta.json.sig') < betaKeys.indexOf('api/desktop/v2/beta.json'))
    assert.ok(betaKeys.indexOf('api/desktop/snapshots/beta/v2.0.45/beta.json.sig') < betaKeys.indexOf('api/desktop/snapshots/beta/v2.0.45/beta.json'))
    assert.ok(betaKeys.indexOf('api/desktop/snapshots/beta/v2.0.45/beta.json') < betaKeys.indexOf('api/desktop/v2/beta.json'))
    assert.ok(betaKeys.includes('api/desktop/snapshots/beta/v2.0.45/version-beta.json'))
    assert.equal(betaKeys.some(key => key.startsWith('releases/latest/')), false)
    assert.equal(betaKeys.includes('plugins/dsh-index.json'), false)
    assert.equal(mock.objects.get('api/desktop/v2/beta.json').body.toString('utf8'), v2BetaRaw)
    assert.equal(mock.uploadLog.at(0).auth, 'Bearer test-r2-token')

    // 1b. Verify checks --expected-rollout-percentage (matches 100, rejects 10).
    const verifyOk = await runNodeScript(script, [
      'verify', '--version', '2.0.45', '--channel', 'beta',
      '--required-platforms', 'mac-arm64,mac-x64,windows',
      '--expected-rollout-percentage', '100', '--require-v2',
      '--public-key', pair.publicKeyBase64,
    ], baseEnv)
    assert.equal(verifyOk.status, 0, verifyOk.stdout + verifyOk.stderr)
    const verifyBadPct = await runNodeScript(script, [
      'verify', '--version', '2.0.45', '--channel', 'beta',
      '--required-platforms', 'mac-arm64,mac-x64,windows',
      '--expected-rollout-percentage', '10', '--require-v2',
      '--public-key', pair.publicKeyBase64,
    ], baseEnv)
    assert.equal(verifyBadPct.status, 1)
    assert.match(verifyBadPct.stdout, /rollout percentage \(100\) does not match expected 10/)

    // 1c. snapshot-archive skips missing channels cleanly and archives live beta feed.
    const snapSkip = await runNodeScript(script, ['snapshot-archive', '--channel', 'next', '--json'], baseEnv)
    assert.equal(snapSkip.status, 0, snapSkip.stderr)
    assert.equal(JSON.parse(snapSkip.stdout).skipped, true)

    mock.uploadLog.length = 0
    const snapBeta = await runNodeScript(script, ['snapshot-archive', '--channel', 'beta', '--json'], baseEnv)
    assert.equal(snapBeta.status, 0, snapBeta.stderr)
    const snapBetaJson = JSON.parse(snapBeta.stdout)
    assert.equal(snapBetaJson.skipped, false)
    assert.deepEqual(mock.uploadLog.map(item => item.key), [
      'api/desktop/snapshots/beta/v2.0.45/beta.json.sig',
      'api/desktop/snapshots/beta/v2.0.45/beta.json',
      'api/desktop/snapshots/beta/v2.0.45/version-beta.json',
    ])

    // 2. Live rollout (10 -> 30) on stable, verifying uploaded signature against uploaded bytes.
    mock.uploadLog.length = 0
    const v2Stable10Raw = `${JSON.stringify({
      schemaVersion: 2,
      product: 'omnimux',
      channel: 'stable',
      version: '2.0.45',
      publishedAt: '2026-12-30T00:00:00.000Z',
      urgency: 'normal',
      rollout: { percentage: 10, salt: '2.0.45-stable' },
      releaseNotesUrl: 'https://github.com/omnimux-ai/omnimux-client/releases/tag/v2.0.45',
      notes: { zh: [], en: [] },
      artifacts: {
        'darwin-arm64': { url: `${mock.baseUrl}/releases/v2.0.45/OmniMux-2.0.45-arm64.dmg`, sha256: shaArm64, size: arm64.length },
      },
    }, null, 2)}\n`
    mock.objects.set('api/desktop/v2/stable.json', { body: Buffer.from(v2Stable10Raw, 'utf8'), contentType: 'application/json' })

    const rollRes = await runNodeScript(script, [
      'rollout', '--version', '2.0.45', '--channel', 'stable',
      '--rollout-percentage', '30', '--min-supported-version', '2.0.40',
      '--urgency', 'critical', '--key-id', 'k2', '--require-signature', '--json',
    ], baseEnv)
    assert.equal(rollRes.status, 0, rollRes.stdout + rollRes.stderr)
    assert.deepEqual(mock.uploadLog.map(item => item.key), [
      'api/desktop/snapshots/stable/v2.0.45/stable.json.sig',
      'api/desktop/snapshots/stable/v2.0.45/stable.json',
      'api/desktop/v2/stable.json.sig',
      'api/desktop/v2/stable.json',
    ])
    const uploadedStableRaw = mock.objects.get('api/desktop/v2/stable.json').body
    const uploadedStableSig = JSON.parse(mock.objects.get('api/desktop/v2/stable.json.sig').body.toString('utf8'))
    const uploadedStableObj = JSON.parse(uploadedStableRaw.toString('utf8'))
    assert.equal(uploadedStableObj.rollout.percentage, 30)
    assert.ok(typeof uploadedStableObj.rollout.stageUpdatedAt === 'string' && !Number.isNaN(Date.parse(uploadedStableObj.rollout.stageUpdatedAt)))
    assert.equal(uploadedStableObj.publishedAt, '2026-12-30T00:00:00.000Z')
    assert.equal(uploadedStableObj.minSupportedVersion, '2.0.40')
    assert.equal(uploadedStableObj.urgency, 'critical')
    assert.equal(uploadedStableSig.keyId, 'k2')
    assert.equal(verifyManifestBytes(uploadedStableRaw, uploadedStableSig, { k2: pair.publicKeyBase64 }).ok, true)

    // 2b. Idempotent same-percentage rollout leaves stageUpdatedAt unchanged.
    const beforeStageUpdatedAt = uploadedStableObj.rollout.stageUpdatedAt
    const sameRollRes = await runNodeScript(script, [
      'rollout', '--version', '2.0.45', '--channel', 'stable',
      '--rollout-percentage', '30', '--dry-run', '--json',
    ], baseEnv)
    assert.equal(sameRollRes.status, 0, sameRollRes.stdout + sameRollRes.stderr)
    assert.equal(JSON.parse(sameRollRes.stdout).changed, false)
    assert.equal(JSON.parse(mock.objects.get('api/desktop/v2/stable.json').body.toString('utf8')).rollout.stageUpdatedAt, beforeStageUpdatedAt)

    // 3. Live stop-bleed (2.0.45 -> 2.0.44) with byte-exact snapshot restoration.
    mock.uploadLog.length = 0
    const snapDir = join(workDir, 'snap-2.0.44')
    const snapV2Dir = join(snapDir, 'api', 'desktop', 'v2')
    mkdirSync(snapV2Dir, { recursive: true })
    const oldArm64 = makeInstallerBytes('2.0.44-arm64', false)
    const oldSha = createHash('sha256').update(oldArm64).digest('hex')
    mock.objects.set('releases/v2.0.44/OmniMux-2.0.44-arm64.dmg', { body: oldArm64, contentType: 'application/x-apple-diskimage' })
    const oldV2Raw = `${JSON.stringify({
      schemaVersion: 2,
      product: 'omnimux',
      channel: 'stable',
      version: '2.0.44',
      publishedAt: '2026-12-29T00:00:00.000Z',
      urgency: 'normal',
      rollout: { percentage: 100, salt: '2.0.44-stable' },
      releaseNotesUrl: 'https://github.com/omnimux-ai/omnimux-client/releases/tag/v2.0.44',
      notes: { zh: [], en: [] },
      artifacts: {
        'darwin-arm64': { url: `${mock.baseUrl}/releases/v2.0.44/OmniMux-2.0.44-arm64.dmg`, sha256: oldSha, size: oldArm64.length },
      },
    }, null, 2)}\n`
    const oldSigRaw = `${JSON.stringify(signManifestBytes(Buffer.from(oldV2Raw, 'utf8'), { privateKey: pair.privateKeyBase64, keyId: 'k1' }), null, 2)}\n`
    const oldV1Raw = `${JSON.stringify({ version: '2.0.44', channel: 'stable', sha256: { macArm64: oldSha } }, null, 2)}\n`
    writeFileSync(join(snapV2Dir, 'stable.json'), oldV2Raw)
    writeFileSync(join(snapV2Dir, 'stable.json.sig'), oldSigRaw)
    writeFileSync(join(snapDir, 'api', 'desktop', 'version-stable.json'), oldV1Raw)

    const stopRes = await runNodeScript(script, [
      'stop-bleed', '--channel', 'stable', '--expected-live-version', '2.0.45',
      '--target-version', '2.0.44', '--snapshot-dir', snapDir,
      '--reason', 'critical startup crash regression in 2.0.45',
      '--require-signature', '--json',
    ], baseEnv)
    assert.equal(stopRes.status, 0, stopRes.stdout + stopRes.stderr)
    assert.deepEqual(mock.uploadLog.map(item => item.key), [
      'api/desktop/rollout-state/stable.json',
      'api/desktop/v2/stable.json.sig',
      'api/desktop/v2/stable.json',
      'api/desktop/version-stable.json',
    ])
    const haltedState = JSON.parse(mock.objects.get('api/desktop/rollout-state/stable.json').body.toString('utf8'))
    assert.equal(haltedState.halted, true)
    assert.equal(haltedState.channel, 'stable')
    assert.equal(haltedState.rolledBackFrom, '2.0.45')
    assert.equal(haltedState.rolledBackTo, '2.0.44')
    assert.equal(mock.objects.get('api/desktop/v2/stable.json').body.toString('utf8'), oldV2Raw)
    assert.equal(mock.objects.get('api/desktop/v2/stable.json.sig').body.toString('utf8'), oldSigRaw)
    assert.equal(mock.objects.get('api/desktop/version-stable.json').body.toString('utf8'), oldV1Raw)
    assert.equal(mock.uploadLog.some(item => item.key.startsWith('releases/latest/')), false)

    // 3b. Cloud stop-bleed without --snapshot-dir downloads archived snapshot directly from R2.
    mock.uploadLog.length = 0
    mock.objects.set('api/desktop/snapshots/stable/v2.0.44/stable.json', { body: Buffer.from(oldV2Raw, 'utf8'), contentType: 'application/json' })
    mock.objects.set('api/desktop/snapshots/stable/v2.0.44/stable.json.sig', { body: Buffer.from(oldSigRaw, 'utf8'), contentType: 'application/json' })
    mock.objects.set('api/desktop/snapshots/stable/v2.0.44/version-stable.json', { body: Buffer.from(oldV1Raw, 'utf8'), contentType: 'application/json' })
    const liveStable45 = Buffer.from(JSON.stringify({
      schemaVersion: 2,
      product: 'omnimux',
      channel: 'stable',
      version: '2.0.45',
      rollout: { percentage: 100, salt: '2.0.45-stable' },
      artifacts: {},
    }), 'utf8')
    mock.objects.set('api/desktop/v2/stable.json', { body: liveStable45, contentType: 'application/json' })
    const remoteStopRes = await runNodeScript(script, [
      'stop-bleed', '--channel', 'stable', '--expected-live-version', '2.0.45',
      '--target-version', '2.0.44',
      '--reason', 'critical startup crash regression in 2.0.45',
      '--require-signature', '--json',
    ], baseEnv)
    assert.equal(remoteStopRes.status, 0, remoteStopRes.stdout + remoteStopRes.stderr)
    assert.equal(JSON.parse(remoteStopRes.stdout).snapshotSource, 'remote')
    assert.equal(mock.objects.get('api/desktop/v2/stable.json').body.toString('utf8'), oldV2Raw)

    // 4. Live cf-purge-cache prefers CLOUDFLARE_PURGE_TOKEN, stays within 30 URLs/batch, and scopes --channel beta.
    mock.purgeLog.length = 0
    const betaPurgeRes = await runNodeScript(purgeScript, ['--version', '2.0.45', '--channel', 'beta'], baseEnv)
    assert.equal(betaPurgeRes.status, 0, betaPurgeRes.stdout + betaPurgeRes.stderr)
    const betaPurged = []
    for (const batch of mock.purgeLog) {
      assert.equal(batch.auth, 'Bearer test-purge-token')
      assert.ok(batch.files.length <= 30)
      for (const fileUrl of batch.files) betaPurged.push(fileUrl)
    }
    assert.ok(betaPurged.includes(`${mock.baseUrl}/api/desktop/v2/beta.json`))
    assert.ok(betaPurged.includes(`${mock.baseUrl}/api/desktop/rollout-state/beta.json`))
    assert.ok(betaPurged.includes(`${mock.baseUrl}/api/desktop/snapshots/beta/v2.0.45/beta.json`))
    assert.equal(betaPurged.some(item => item.includes('/releases/latest/')), false)
    assert.equal(betaPurged.includes(`${mock.baseUrl}/plugins/dsh-index.json`), false)
    assert.equal(betaPurged.some(item => item.includes('/stable.json')), false)

    mock.purgeLog.length = 0
    const purgeRes = await runNodeScript(purgeScript, ['--version', '2.0.45'], baseEnv)
    assert.equal(purgeRes.status, 0, purgeRes.stdout + purgeRes.stderr)
    assert.ok(mock.purgeLog.length >= 1)
    const purgedUrls = []
    for (const batch of mock.purgeLog) {
      assert.equal(batch.auth, 'Bearer test-purge-token')
      assert.ok(batch.files.length <= 30)
      for (const fileUrl of batch.files) purgedUrls.push(fileUrl)
    }
    assert.ok(purgedUrls.includes(`${mock.baseUrl}/releases/latest/OmniMux-arm64.dmg`))
    assert.ok(purgedUrls.includes(`${mock.baseUrl}/api/desktop/v2/stable.json`))
    assert.ok(purgedUrls.includes(`${mock.baseUrl}/api/desktop/v2/stable.json.sig`))
    assert.ok(purgedUrls.includes(`${mock.baseUrl}/api/desktop/rollout-state/stable.json`))
    assert.ok(purgedUrls.includes(`${mock.baseUrl}/api/desktop/rollout-state/beta.json`))
    assert.ok(purgedUrls.includes(`${mock.baseUrl}/api/desktop/rollout-state/next.json`))
    assert.ok(purgedUrls.includes(`${mock.baseUrl}/api/desktop/v2/beta.json`))
    assert.ok(purgedUrls.includes(`${mock.baseUrl}/api/desktop/v2/beta.json.sig`))
    assert.ok(purgedUrls.includes(`${mock.baseUrl}/api/desktop/v2/next.json`))
    assert.ok(purgedUrls.includes(`${mock.baseUrl}/api/desktop/v2/next.json.sig`))
    assert.ok(purgedUrls.includes(`${mock.baseUrl}/api/desktop/version-stable.json`))
    assert.ok(purgedUrls.includes(`${mock.baseUrl}/api/desktop/version-beta.json`))
    assert.ok(purgedUrls.includes(`${mock.baseUrl}/api/desktop/version-next.json`))
    assert.ok(purgedUrls.includes(`${mock.baseUrl}/plugins/dsh-index.json`))
    assert.ok(purgedUrls.includes(`${mock.baseUrl}/releases/v2.0.45/OmniMux-2.0.45-arm64.dmg`))
  } finally {
    rmSync(workDir, { recursive: true, force: true })
    await mock.close()
  }
})

test('rejects non-official non-loopback CLOUDFLARE_API_BASE_URL in r2-dist-sync and cf-purge-cache', async () => {
  const evilEnv = {
    CLOUDFLARE_API_BASE_URL: 'https://evil.example.com/client/v4',
    CLOUDFLARE_ACCOUNT_ID: 'test-account-id',
    CLOUDFLARE_API_TOKEN: 'test-r2-token',
    CLOUDFLARE_PURGE_TOKEN: 'test-purge-token',
    CLOUDFLARE_ZONE_ID: 'test-zone-id',
  }
  const r2Bad = await runNodeScript(script, ['list'], evilEnv)
  assert.equal(r2Bad.status, 1)
  assert.match(r2Bad.stderr, /CLOUDFLARE_API_BASE_URL must target/)

  const purgeBad = await runNodeScript(purgeScript, ['--version', '2.0.45'], evilEnv)
  assert.equal(purgeBad.status, 1)
  assert.match(purgeBad.stderr, /CLOUDFLARE_API_BASE_URL must target/)

  assert.equal(resolveCloudflareApiBaseUrl('http://127.0.0.1:8080/client/v4/'), 'http://127.0.0.1:8080/client/v4')
  assert.throws(
    () => resolveCloudflareApiBaseUrl('http://user:pass@127.0.0.1:8080/client/v4'),
    /credentials, query parameters, or fragments/,
  )
  assert.throws(
    () => resolveCloudflareApiBaseUrl('http://127.0.0.1:8080/client/v4?x=1'),
    /credentials, query parameters, or fragments/,
  )
  assert.throws(
    () => resolveCloudflareApiBaseUrl('http://127.0.0.1:8080/client/v4#frag'),
    /credentials, query parameters, or fragments/,
  )
  assert.throws(
    () => resolveCloudflareApiBaseUrl('http://127.0.0.1:8080/v1'),
    /pathname must be \/client\/v4/,
  )
})

test('downloadRemoteChannelSnapshot rejects invalid channel or targetVersion before issuing HTTP requests', async () => {
  let called = 0
  const spyFetch = async () => {
    called += 1
    return new Response('should not run', { status: 500 })
  }
  await assert.rejects(
    () => downloadRemoteChannelSnapshot({
      channel: '../evil',
      targetVersion: '2.0.44',
      baseUrl: 'http://127.0.0.1:8080',
      fetchImpl: spyFetch,
    }),
    /invalid channel/,
  )
  await assert.rejects(
    () => downloadRemoteChannelSnapshot({
      channel: 'stable',
      targetVersion: '../2.0.44',
      baseUrl: 'http://127.0.0.1:8080',
      fetchImpl: spyFetch,
    }),
    /not a canonical SemVer version/,
  )
  assert.equal(called, 0)
})
