import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { generateEd25519KeyPair, signManifestBytes } from './sign-release-manifest.mjs'

const script = fileURLToPath(new URL('./r2-dist-sync.mjs', import.meta.url))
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
