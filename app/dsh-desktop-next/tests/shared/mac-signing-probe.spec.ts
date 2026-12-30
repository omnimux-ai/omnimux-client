import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { probeMacRelease } from '../../scripts/mac-signing-probe.ts'

vi.mock('node:child_process', async importOriginal => ({ ...await importOriginal<typeof import('node:child_process')>(), spawnSync: vi.fn() }))
vi.mock('node:fs', async importOriginal => ({ ...await importOriginal<typeof import('node:fs')>(), copyFileSync: vi.fn(), readFileSync: vi.fn() }))
vi.mock('node:crypto', async importOriginal => ({
  ...await importOriginal<typeof import('node:crypto')>(),
  X509Certificate: class {
    readonly validFromDate = new Date(Date.now() - 60_000)
    readonly validToDate = new Date(Date.now() + 60_000)
    readonly fingerprint = Array(20).fill('AA').join(':')
    readonly fingerprint256 = Array(32).fill('BB').join(':')
  },
}))

const env = { APPLE_KEYCHAIN_PROFILE: 'fixture-profile' }
const identity = 'A'.repeat(40) + ' "Developer ID Application: Example (EXAMPLE123)"'
const valid = `Matching identities\n  1) ${identity}\n     1 identities found\n\nValid identities only\n  1) ${identity}\n     1 valid identities found\n`
const missing = 'Matching identities\n     0 identities found\n\nValid identities only\n     0 valid identities found\n'
const expired = `Matching identities\n  1) ${identity} (CSSMERR_TP_CERT_EXPIRED)\n     1 identities found\n\nValid identities only\n     0 valid identities found\n`

function result(stdout = '', stderr = '', status: number | null = 0, error?: NodeJS.ErrnoException) {
  return { stdout, stderr, status, signal: null, pid: 1, output: [null, stdout, stderr], ...(error === undefined ? {} : { error }) }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.resetAllMocks()
})

it.each([
  { output: missing, message: /no usable Developer ID Application identity/iu },
  { output: expired, message: /certificate has expired/iu },
])('diagnoses an unusable identity during discovery without invoking the signer', async ({ output, message }) => {
  vi.mocked(spawnSync).mockReturnValueOnce(result(output))
  await expect(probeMacRelease(env, 'darwin')).rejects.toThrow(message)
  expect(spawnSync).toHaveBeenCalledExactlyOnceWith('/usr/bin/security', ['find-identity', '-p', 'codesigning'], expect.objectContaining({
    killSignal: 'SIGKILL', timeout: expect.any(Number),
  }))
})

it.each([
  { response: result('', 'User interaction is not allowed.', 1), diagnostic: /Keychain is locked/iu },
  { response: result('', '', null, Object.assign(new Error('private command'), { code: 'ETIMEDOUT' })), diagnostic: /timed out.*unlock/iu },
])('stops immediately when codesign cannot use the key', async ({ response, diagnostic }) => {
  const spawn = vi.mocked(spawnSync)
  spawn.mockReturnValueOnce(result(valid)).mockReturnValueOnce(response)
  await expect(probeMacRelease(env, 'darwin')).rejects.toThrow(diagnostic)
  expect(spawn).toHaveBeenCalledTimes(2)
  const [command, args, options] = spawn.mock.calls[1]!
  expect(command).toBe('/usr/bin/codesign')
  expect(args).toEqual(expect.arrayContaining(['--sign', 'A'.repeat(40), '--timestamp=none']))
  expect(options).toMatchObject({ killSignal: 'SIGKILL', timeout: expect.any(Number), env: { LC_ALL: 'C' } })
  expect(options).toHaveProperty('timeout')
  expect((options as { timeout: number }).timeout).toBeGreaterThan(0)
  expect((options as { timeout: number }).timeout).toBeLessThanOrEqual(10_000)
})

it.each([
  { latencies: [1_100, 550, 150, 120] },
  { latencies: [2_400, 900, 300, 200] },
])('passes under realistic cold/contended subprocess latencies $latencies', async ({ latencies }) => {
  let now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  const spawn = vi.mocked(spawnSync)
  const outputs = [result(valid), result(), result(), result()]
  latencies.forEach((duration, index) => {
    spawn.mockImplementationOnce(() => {
      now += duration
      return outputs[index]!
    })
  })
  vi.mocked(readFileSync).mockReturnValueOnce(Buffer.alloc(0))

  const probed = await probeMacRelease(env, 'darwin')
  expect(probed.leafSha1).toBe('A'.repeat(40))
  expect(spawn).toHaveBeenCalledTimes(4)
  const timeouts = spawn.mock.calls.map(call => (call[2] as { timeout: number }).timeout)
  expect(timeouts[0]).toBe(10_000)
  for (let i = 0; i < timeouts.length; i += 1) {
    expect(timeouts[i]).toBeGreaterThan(0)
    expect(timeouts[i]).toBeLessThanOrEqual(10_000)
    if (i > 0) expect(timeouts[i]).toBeLessThan(timeouts[i - 1]!)
  }
})

it('fails closed with step diagnostic when discovery exhausts the full probe budget', async () => {
  let now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  const spawn = vi.mocked(spawnSync)
  spawn.mockImplementationOnce(() => {
    now += 10_001
    return result(valid)
  })

  await expect(probeMacRelease(env, 'darwin')).rejects.toThrow(/timed out during codesign.*unlock/iu)
  expect(spawn).toHaveBeenCalledTimes(1)
})

it('grants bounded >175ms cleanup budget to temporary p12 keychain teardown', async () => {
  const p12Env = {
    APPLE_KEYCHAIN_PROFILE: 'fixture-profile',
    CSC_LINK: `data:application/x-pkcs12;base64,${Buffer.from([0x30, 0x03, 0x02, 0x01, 0x00]).toString('base64')}`,
    CSC_KEY_PASSWORD: 'test',
    CSC_NAME: 'Example (EXAMPLE123)',
  }
  const spawn = vi.mocked(spawnSync)
  spawn
    .mockReturnValueOnce(result())
    .mockReturnValueOnce(result())
    .mockReturnValueOnce(result())
    .mockReturnValueOnce(result())
    .mockReturnValueOnce(result())
    .mockReturnValueOnce(result('"/fixture/keychains/login.keychain-db"\n'))
    .mockReturnValueOnce(result())
    .mockReturnValueOnce(result(valid))
    .mockReturnValueOnce(result('', 'User interaction is not allowed.', 1))
    .mockReturnValueOnce(result())
    .mockReturnValueOnce(result())

  await expect(probeMacRelease(p12Env, 'darwin')).rejects.toThrow(/Keychain is locked/iu)
  const cleanupCalls = spawn.mock.calls.filter(call => call[0] === '/usr/bin/security').slice(-2)
  expect(cleanupCalls).toHaveLength(2)
  expect((cleanupCalls[0]![1] as string[])[0]).toBe('list-keychains')
  expect((cleanupCalls[1]![1] as string[])[0]).toBe('delete-keychain')
  for (const call of cleanupCalls) {
    const timeout = (call[2] as { timeout: number }).timeout
    expect(timeout).toBeGreaterThan(175)
    expect(timeout).toBeLessThanOrEqual(2_000)
  }
})
