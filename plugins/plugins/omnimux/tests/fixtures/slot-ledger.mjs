import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/** Use the shipped slot ledger with the browser registration seam. */
export async function loadSlotLedgerFixture() {
  const repo = new URL('../../../../../', import.meta.url)
  const { dsh: { runtimePackageVersion: version } } = JSON.parse(readFileSync(new URL('dsh-version.json', repo), 'utf8'))
  assert.match(version, /^\d+\.\d+\.\d+(?:-[a-z\d.-]+)?$/i)
  const archive = fileURLToPath(new URL(`app/vendor/dsh-runtime/${version}/deepseek-ai-dsh-client-ui-slots-${version}.tgz`, repo))
  const directory = mkdtempSync(join(tmpdir(), 'omnimux-slot-ledger-'))
  const client = join(directory, 'slots-client.mjs')
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  let slotsClient
  try {
    writeFileSync(client, execFileSync('tar', ['-xOf', archive, 'package/lib/client.js']))
    globalThis.window = {
      __ModuleLoader__: {
        load({ id, factory }) {
          assert.equal(id, '@deepseek-ai/dsh-client-ui-slots')
          slotsClient = factory(specifier => { throw new Error(`Unexpected slot-ledger dependency: ${specifier}`) })
        },
      },
    }
    await import(pathToFileURL(client))
    assert.equal(typeof slotsClient?.SlotCore, 'function', 'the shipped slot client must register SlotCore')
    return slotsClient
  } finally {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow)
    else delete globalThis.window
    rmSync(directory, { recursive: true, force: true })
  }
}
