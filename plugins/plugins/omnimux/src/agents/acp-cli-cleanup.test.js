import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import { probeAcpCliSession } from './acp-cli.js'

const FIXTURE_SCRIPT = `import { createInterface } from 'node:readline'
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'

const pidFile = process.argv[2]
let currentMode = 'agent'

function buildConfigOptions() {
  return [
    {
      id: 'mode',
      category: 'mode',
      type: 'select',
      currentValue: currentMode,
      options: [
        { value: 'agent', name: 'Agent' },
        { value: 'plan', name: 'Plan' },
      ],
    },
    {
      id: 'model',
      category: 'model',
      type: 'select',
      currentValue: 'fixture/default',
      options: [
        { value: 'fixture/default', name: 'Fixture Default' },
        { value: 'fixture/model-1', name: 'Fixture Model' },
      ],
    },
  ]
}

function reply(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n')
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  if (!line.trim()) return
  const msg = JSON.parse(line)
  if (msg.id === undefined) return
  if (msg.method === 'initialize') {
    reply(msg.id, { protocolVersion: 1 })
    return
  }
  if (msg.method === 'session/new') {
    const holder = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60_000)'], {
      stdio: ['ignore', 'inherit', 'ignore'],
    })
    holder.unref()
    writeFileSync(pidFile, String(holder.pid), 'utf8')
    reply(msg.id, {
      sessionId: 'fixture-session',
      configOptions: buildConfigOptions(),
    })
    return
  }
  if (msg.method === 'session/set_config_option') {
    if (msg.params?.configId === 'mode' && typeof msg.params?.value === 'string') {
      currentMode = msg.params.value
    }
    reply(msg.id, { configOptions: buildConfigOptions() })
    return
  }
  reply(msg.id, {})
})
rl.on('close', () => {
  process.exit(0)
})
`

function isPidAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (error?.code === 'ESRCH') {
      return false
    }
    if (error?.code === 'EPERM') {
      return true
    }
    throw error
  }
}

test('ACP discovery returns models and cleans up when the CLI leaves a stdout-inheriting grandchild alive', async (t) => {
  const tempDir = await mkdtemp(join(tmpdir(), 'omnimux-acp-cleanup-'))
  const fixturePath = join(tempDir, 'acp-fixture.mjs')
  const pidFile = join(tempDir, 'holder.pid')
  let holderPid = 0

  t.after(async () => {
    if (holderPid > 0 && process.platform !== 'win32') {
      try {
        process.kill(holderPid, 'SIGKILL')
      } catch (error) {
        if (error?.code !== 'ESRCH') {
          throw error
        }
      }
    }
    await rm(tempDir, { recursive: true, force: true })
  })

  await writeFile(fixturePath, FIXTURE_SCRIPT, 'utf8')

  const result = await probeAcpCliSession(
    { bin: process.execPath, env: { ...process.env } },
    {
      name: 'Fixture Agent',
      args: [fixturePath, pidFile],
      safeModes: ['plan'],
      requireSafeMode: true,
    },
  )

  const pidText = await readFile(pidFile, 'utf8')
  holderPid = Number.parseInt(pidText.trim(), 10)
  assert.equal(Number.isInteger(holderPid) && holderPid > 0, true)

  assert.deepEqual(result, {
    authState: 'signed-in',
    models: [
      { id: 'fixture/default', name: 'Fixture Default' },
      { id: 'fixture/model-1', name: 'Fixture Model' },
    ],
  })

  if (process.platform !== 'win32') {
    let alive = isPidAlive(holderPid)
    for (let attempt = 0; attempt < 20 && alive; attempt += 1) {
      await delay(25)
      alive = isPidAlive(holderPid)
    }
    assert.equal(alive, false, 'stdout-inheriting grandchild process should be terminated')
  }
})
